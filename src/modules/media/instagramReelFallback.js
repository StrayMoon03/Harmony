const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { withBrowserLock } = require("./browserLock");
const { createInstagramLinkSessionBudget } = require("./instagramSessionCap");
const exec = promisify(execFile);
const MAX_BYTES = 100 * 1024 * 1024;
const DIAGNOSTIC_KEYS = new Set([
  "helperStarted", "playwrightImported", "browserLaunched", "pageCreated",
  "cookiesLoaded", "cookieLoadFailed", "navigationCompleted",
  "requestedPageConfirmed", "loginRoute", "checkpointRoute",
  "inspectResponseSeen", "responseJsonParsed", "responseJsonFailed",
  "exactRecordSeen", "exactVideoDeclared", "allowedVideoCandidateSeen",
  "scriptJsonParsed", "scriptJsonFailed", "helperCompleted", "sessionPass",
]);
const SESSION_DIAGNOSTIC_ALLOW = {
  cookieCount: (value) => Number.isInteger(value) && value >= 0 && value < 10000,
  sessionCookiePresent: (value) => typeof value === "boolean",
  userIdCookiePresent: (value) => typeof value === "boolean",
  sessionCookieFileExpiry: (value) => ["future", "past", "zero", "session", "absent"].includes(value),
  sessionCookieLoader: (value) => ["survived", "dropped", "absent"].includes(value),
  title: (value) => typeof value === "string" && value.length <= 100 && !/https?:/i.test(value),
  finalPath: (value) => typeof value === "string" && value.startsWith("/") && value.length <= 100 && !value.includes("://"),
};

function isSafeDiagnosticEntry(key, value) {
  if (DIAGNOSTIC_KEYS.has(key)) return typeof value === "boolean";
  return Boolean(SESSION_DIAGNOSTIC_ALLOW[key] && SESSION_DIAGNOSTIC_ALLOW[key](value));
}

function sanitizedBrowserDiagnostics(stderr) {
  if (typeof stderr !== "string") return null;
  const prefix = "HARMONY_INSTAGRAM_DIAGNOSTICS:";
  const line = stderr.split(/\r?\n/).find(value => value.startsWith(prefix));
  if (!line) return null;
  try {
    const value = JSON.parse(line.slice(prefix.length));
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return Object.fromEntries(Object.entries(value).filter(([key, flag]) => isSafeDiagnosticEntry(key, flag)));
  } catch { return null; }
}

function logBrowserDiagnostics(stderr) {
  const safe = sanitizedBrowserDiagnostics(stderr);
  if (safe && Object.keys(safe).length) console.warn("HARMONY_INSTAGRAM_DIAGNOSTICS:" + JSON.stringify(safe));
}

function exactReelCode(value) {
  const url = new URL(value);
  const match = url.pathname.match(/^\/(?:[A-Za-z0-9._]+\/)?reels?\/([A-Za-z0-9_-]+)\/?$/);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || !["instagram.com", "www.instagram.com"].includes(url.hostname) || !match) {
    throw new Error("Instagram reel fallback requires an exact reel URL");
  }
  return match[1];
}

async function saveOneVerifiedReel(result, expectedCode, jobDir, deps = {}, candidateIndex = 0) {
  if (!result || result.code !== expectedCode || typeof result.video !== "string") throw new Error("Instagram reel identity mismatch");
  const url = new URL(result.video);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || !/\.(cdninstagram\.com|fbcdn\.net)$/.test(url.hostname)) throw new Error("Instagram reel URL rejected");
  const request = deps.fetch || fetch;
  const run = deps.exec || exec;
  const file = path.join(jobDir, `instagram-verified-reel-${candidateIndex}.mp4`);
  let response;
  try {
    const requestSignal = deps.signal
      ? AbortSignal.any([deps.signal, AbortSignal.timeout(30000)])
      : AbortSignal.timeout(30000);
    response = await request(result.video, { redirect: "error", signal: requestSignal });
    if (!response.ok || !/^video\//i.test(response.headers.get("content-type") || "")) throw new Error("Instagram reel response was not a video");
    if (Number(response.headers.get("content-length")) > MAX_BYTES) throw new Error("Instagram reel exceeds recovery size limit");
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) throw new Error("Instagram reel exceeds recovery size limit");
      chunks.push(Buffer.from(chunk));
    }
    if (size < 1024) throw new Error("Instagram reel file was incomplete");
    await fs.writeFile(file, Buffer.concat(chunks));
    const { stdout } = await run(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "json", file], { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true, ...(deps.signal ? { signal: deps.signal } : {}) });
    const streams = JSON.parse(stdout).streams || [];
    if (!streams.some(s => s.codec_type === "video")) throw new Error("Instagram reel recovery needs verified video");
    return { file, hasAudio: streams.some(s => s.codec_type === "audio") };
  } catch {
    await fs.rm(file, { force: true });
    if (deps.signal?.aborted) throw deps.signal.reason || new Error("Instagram retrieval cancelled");
    // Network/probe exceptions may contain signed URLs; never propagate them.
    throw new Error("Instagram exact reel recovery could not verify a playable video");
  }
}

async function saveVerifiedReel(result, expectedCode, jobDir, deps = {}) {
  if (!result || result.code !== expectedCode) throw new Error("Instagram reel identity mismatch");
  const videos = Array.isArray(result.videos) ? result.videos : [result.video];
  if (!videos.length || videos.length > 32) throw new Error("Instagram reel URL rejected");
  // Validate every candidate before fetching; malformed metadata must fail closed.
  for (const value of videos) {
    let url;
    try { url = new URL(value); } catch { throw new Error("Instagram reel URL rejected"); }
    if (typeof value !== "string" || url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || !/\.(cdninstagram\.com|fbcdn\.net)$/.test(url.hostname)) throw new Error("Instagram reel URL rejected");
  }
  let silentFallback = null;
  for (const [index, video] of [...new Set(videos)].entries()) {
    deps.signal?.throwIfAborted();
    try {
      const saved = await saveOneVerifiedReel({ ...result, video }, expectedCode, jobDir, deps, index);
      if (saved.hasAudio) {
        if (silentFallback) await fs.rm(silentFallback, { force: true });
        return { files: [saved.file], hasAudio: true };
      }
      // Keep the exact-post video as a fallback, but check any other official
      // renditions for audio before settling for a silent copy.
      if (!silentFallback) silentFallback = saved.file;
      else await fs.rm(saved.file, { force: true });
    }
    catch (error) {
      if (deps.signal?.aborted) throw deps.signal.reason || error;
      /* Failed candidates are removed before trying the next owned URL. */
    }
  }
  if (silentFallback) return { files: [silentFallback], hasAudio: false };
  throw new Error("Instagram exact reel recovery could not verify a playable video");
}

async function runReelBrowser(url, code, jobDir, options, useSession) {
  const run = options.exec || exec;
  const env = options.env || process.env;
  const args = [path.join(__dirname, "instagramReelBrowser.py"), url, ...(useSession ? ["--session"] : [])];
  // Each pass saves into its own folder so a failed session pass cannot delete
  // or overwrite the video the public pass already verified.
  const passDir = path.join(jobDir, useSession ? "session" : "public");
  let stdout;
  try {
    const output = await withBrowserLock(() => run(env.PYTHON_PATH || "python3", args, { timeout: 45000, maxBuffer: 1024 * 1024, ...(options.signal ? { signal: options.signal } : {}) }), { signal: options.signal });
    stdout = output.stdout;
    logBrowserDiagnostics(output.stderr);
  } catch (error) {
    const diagnostics = sanitizedBrowserDiagnostics(error.stderr);
    logBrowserDiagnostics(error.stderr);
    const failure = new Error("Instagram browser could not verify the requested reel");
    // A login or checkpoint wall only says something about the session when
    // the session was actually loaded.
    if (diagnostics?.cookiesLoaded && diagnostics.checkpointRoute) {
      failure.socialAuthFailureKind = "owner";
      failure.socialAuthFailureCategory = "checkpoint";
    } else if (diagnostics?.cookiesLoaded && diagnostics.loginRoute) {
      failure.socialAuthFailureKind = "session";
      failure.socialAuthFailureCategory = "login_required";
    }
    throw failure;
  }
  const line = stdout.split(/\r?\n/).find(x => x.startsWith("HARMONY_INSTAGRAM_REEL:"));
  if (!line) throw new Error("Instagram browser returned no verified reel");
  let result;
  try { result = JSON.parse(line.slice("HARMONY_INSTAGRAM_REEL:".length)); }
  catch { throw new Error("Instagram browser returned invalid reel metadata"); }
  options.signal?.throwIfAborted();
  await fs.mkdir(passDir, { recursive: true });
  const saved = await saveVerifiedReel(result, code, passDir, { signal: options.signal, fetch: options.fetch, exec: options.probeExec });
  return { ...saved, creator: result.creator };
}

async function downloadInstagramReel(url, jobDir, options = {}) {
  const code = exactReelCode(url);
  const env = options.env || process.env;
  const cookiesConfigured = Boolean(env.INSTAGRAM_COOKIES);
  // Logged-out pass first. Harmony's Instagram session is only loaded in a
  // second pass if the first one cannot verify the exact reel.
  let publicResult = null;
  let publicFailure = null;
  try {
    publicResult = await runReelBrowser(url, code, jobDir, options, false);
  } catch (error) {
    if (options.signal?.aborted || !cookiesConfigured) throw error;
    publicFailure = error;
  }
  // A public pass that only produced a silent copy may still have a version
  // with sound when signed in, so give the session one chance at audio.
  if (publicResult && (publicResult.hasAudio !== false || !cookiesConfigured || options.signal?.aborted)) return publicResult;
  const sessionBudget = options.sessionBudget || createInstagramLinkSessionBudget({ env });
  if (!(await sessionBudget.allow("reel-browser"))) {
    if (publicResult) return publicResult;
    throw publicFailure;
  }
  console.log("Instagram reel browser retrying with Harmony's Instagram session.");
  try {
    const sessionResult = await runReelBrowser(url, code, jobDir, options, true);
    if (publicResult && sessionResult.hasAudio !== true) return publicResult;
    return sessionResult;
  } catch (sessionError) {
    if (options.signal?.aborted) throw sessionError;
    if (publicResult) return publicResult;
    throw sessionError;
  }
}

module.exports = { downloadInstagramReel, saveVerifiedReel, exactReelCode, sanitizedBrowserDiagnostics };
