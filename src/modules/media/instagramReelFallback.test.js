const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const { saveVerifiedReel, exactReelCode } = require("./instagramReelFallback");
const owned = { code: "EXACT", video: "https://scontent-a.cdninstagram.com/owned.mp4?secret=SIGNED" };
const audioVideo = { stdout: JSON.stringify({ streams: [{ codec_type: "video" }, { codec_type: "audio" }] }) };

test("browser diagnostics strip private and nonboolean fields", () => {
  const { sanitizedBrowserDiagnostics } = require("./instagramReelFallback");
  const report = sanitizedBrowserDiagnostics('PRIVATE STDERR\nHARMONY_INSTAGRAM_DIAGNOSTICS:' + JSON.stringify({ helperStarted: true, responseJsonFailed: false, cookiesLoaded: "SECRET", url: "SIGNED", cookie: "SECRET", exactRecordSeen: 1 }));
  assert.deepEqual(report, { helperStarted: true, responseJsonFailed: false });
});

test("malformed diagnostics never expose raw stderr", () => {
  const { sanitizedBrowserDiagnostics } = require("./instagramReelFallback");
  for (const value of [undefined, "SECRET", "HARMONY_INSTAGRAM_DIAGNOSTICS:SIGNED", "HARMONY_INSTAGRAM_DIAGNOSTICS:null", "HARMONY_INSTAGRAM_DIAGNOSTICS:[]"]) assert.equal(sanitizedBrowserDiagnostics(value), null);
});

test("Instagram reel browser tests pass", () => {
  const result = spawnSync(process.env.PYTHON_PATH || "python3", ["instagramReelBrowser.test.py"], {
    cwd: __dirname,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test("browser diagnostics keep redacted session fields and drop secrets", () => {
  const { sanitizedBrowserDiagnostics } = require("./instagramReelFallback");
  const payload = {
    helperStarted: true,
    cookieCount: 9,
    sessionCookiePresent: false,
    userIdCookiePresent: true,
    sessionCookieFileExpiry: "past",
    sessionCookieLoader: "dropped",
    title: "This content is unavailable • Instagram",
    finalPath: "/reel/EXACT/",
    cookie: "SECRET",
    url: "SIGNED",
    sessionid: "SECRET",
  };
  const report = sanitizedBrowserDiagnostics("PRIVATE STDERR\nHARMONY_INSTAGRAM_DIAGNOSTICS:" + JSON.stringify(payload));
  assert.deepEqual(report, {
    helperStarted: true,
    cookieCount: 9,
    sessionCookiePresent: false,
    userIdCookiePresent: true,
    sessionCookieFileExpiry: "past",
    sessionCookieLoader: "dropped",
    title: "This content is unavailable • Instagram",
    finalPath: "/reel/EXACT/",
  });
  const rejected = sanitizedBrowserDiagnostics("HARMONY_INSTAGRAM_DIAGNOSTICS:" + JSON.stringify({
    helperStarted: true,
    cookieCount: -1,
    sessionCookieFileExpiry: "expired",
    sessionCookieLoader: "ok",
    title: "See https://www.instagram.com/reel/EXACT/",
    finalPath: "https://www.instagram.com/reel/EXACT/?signed=TOKEN",
  }));
  assert.deepEqual(rejected, { helperStarted: true });
});

test("failed browser execution logs only sanitized stage booleans", async () => {
  const source = await fs.readFile(path.join(__dirname, "instagramReelFallback.js"), "utf8");
  const warnings = [];
  const module = { exports: {} };
  const controller = new AbortController();
  let lockSignal;
  const error = new Error("PRIVATE SIGNED URL");
  error.stderr = 'PRIVATE COOKIE\nHARMONY_INSTAGRAM_DIAGNOSTICS:{"helperStarted":true,"browserLaunched":false,"url":"SIGNED"}';
  const sandboxRequire = name => {
    if (name === "node:util") return { promisify: () => async () => { throw error; } };
    if (name === "./browserLock") return { withBrowserLock: (work, options) => { lockSignal = options.signal; return work(); } };
    return require(name);
  };
  vm.runInNewContext(source, { require: sandboxRequire, module, __dirname, process, console: { warn: value => warnings.push(value) }, URL });
  await assert.rejects(module.exports.downloadInstagramReel("https://www.instagram.com/reel/EXACT/", "/unused", { signal: controller.signal }), error => error.message === "Instagram browser could not verify the requested reel");
  assert.equal(lockSignal, controller.signal);
  assert.deepEqual(warnings, ['HARMONY_INSTAGRAM_DIAGNOSTICS:{"helperStarted":true,"browserLaunched":false}']);
});

async function runSave(result = owned, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "harmony-reel-test-"));
  const calls = [];
  const deps = {
    fetch: async (url, config) => {
      calls.push(config);
      return { ok: true, headers: new Headers({ "content-type": "video/mp4" }), body: [Buffer.alloc(2048)], ...options.response };
    },
    exec: async () => options.probe || audioVideo,
    ...options.deps,
  };
  try {
    if (options.reject) {
      await assert.rejects(saveVerifiedReel(result, "EXACT", dir, deps), options.reject);
      assert.deepEqual(await fs.readdir(dir), []);
    } else {
      const saved = await saveVerifiedReel(result, "EXACT", dir, deps);
      assert.equal(saved.files.length, 1);
      assert.equal((await fs.stat(saved.files[0])).size, 2048);
      assert.equal(saved.hasAudio, options.expectedAudio !== false);
      assert.equal(calls[0].redirect, "error");
    }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

test("exact reel URL validation", () => {
  assert.equal(exactReelCode("https://www.instagram.com/reel/EXACT/"), "EXACT");
  for (const url of ["https://evil.test/reel/EXACT/", "https://www.instagram.com/p/EXACT/", "https://user:pass@www.instagram.com/reel/EXACT/", "https://www.instagram.com:8080/reel/EXACT/"]) assert.throws(() => exactReelCode(url));
});
test("owned video with audio saved, redirects forbidden", () => runSave());
test("identity mismatch rejected before fetch", () => runSave({ ...owned, code: "OTHER" }, { reject: /identity mismatch/ }));
test("foreign host rejected before fetch", () => runSave({ ...owned, video: "https://cdninstagram.com.evil.test/v.mp4" }, { reject: /URL rejected/ }));
test("HTML/login response rejected", () => runSave(owned, { response: { headers: new Headers({ "content-type": "text/html" }) }, reject: /could not verify/ }));
test("HTTP failure rejected", () => runSave(owned, { response: { ok: false }, reject: /could not verify/ }));
test("empty response rejected", () => runSave(owned, { response: { body: [Buffer.alloc(10)] }, reject: /could not verify/ }));
test("oversized response rejected", () => runSave(owned, { response: { headers: new Headers({ "content-type": "video/mp4", "content-length": String(101 * 1024 * 1024) }) }, reject: /could not verify/ }));
test("exact verified video is kept when Instagram exposes no audio stream", () => runSave(owned, {
  probe: { stdout: '{"streams":[{"codec_type":"video"}]}' },
  expectedAudio: false,
}));
test("audio-only file rejected and deleted", () => runSave(owned, { probe: { stdout: '{"streams":[{"codec_type":"audio"}]}' }, reject: /could not verify/ }));
test("signed URLs in request failure never propagated", () => runSave(owned, { deps: { fetch: async () => { throw new Error(owned.video); } }, reject: error => !error.message.includes("SIGNED") && /could not verify/.test(error.message) }));

async function routedDownload(url, expected) {
  const source = await fs.readFile(path.join(__dirname, "downloader.js"), "utf8");
  const routes = [];
  const controller = new AbortController();
  let receivedSignal = null;
  const commandOptions = [];
  const module = { exports: {} };
  const sandboxRequire = name => {
    if (name === "node:util") return { promisify: () => async (...args) => { commandOptions.push({ args: args[1], options: args[2] }); throw new Error("simulated downloader failure"); } };
    if (name === "./instagramReelFallback") return { downloadInstagramReel: async (_url, _jobDir, options) => { routes.push("reel"); receivedSignal = options.signal; return { files: ["owned.mp4"] }; } };
    if (name === "./instagramPhotoFallback") return { downloadInstagramPhotos: async (_url, _jobDir, options) => { routes.push("photo"); receivedSignal = options.signal; return { files: ["owned.jpg"] }; } };
    return require(name);
  };
  vm.runInNewContext(source, { require: sandboxRequire, module, __dirname, process, console: { warn() {}, log() {} }, setTimeout, URL });
  const result = await module.exports.downloadMedia(url, { signal: controller.signal });
  try {
    assert.deepEqual(routes, [expected]);
    assert.equal(result.files.length, 1);
    assert.equal(receivedSignal, controller.signal);
    // gallery-dl runs after the browser now, so a browser success ends the job
    // before gallery-dl (45 s timeout) is reached.
    assert.deepEqual(commandOptions.map(item => item.options.timeout), [120000]);
    assert.ok(commandOptions.every(item => item.options.signal === controller.signal));
    assert.ok(commandOptions[0].args.includes("--no-playlist"));
    assert.ok(!commandOptions[0].args.includes("--cookies"));
  }
  finally { await fs.rm(result.rawDir, { recursive: true, force: true }); }
}
test("exhausted incident reel methods reach reel recovery", () => routedDownload("https://www.instagram.com/reel/DdXwaqyN-RA/", "reel"));
test("photo recovery routing remains unchanged", () => routedDownload("https://www.instagram.com/p/EXACT/", "photo"));

test("Instagram timeout aborts yt-dlp before starting later fallback methods", async () => {
  const source = await fs.readFile(path.join(__dirname, "downloader.js"), "utf8");
  const module = { exports: {} };
  const controller = new AbortController();
  const timeout = new Error("retrieval deadline");
  let commands = 0;
  const sandboxRequire = name => {
    if (name === "node:util") return {
      promisify: () => async () => {
        commands += 1;
        controller.abort(timeout);
        throw timeout;
      },
    };
    if (name === "./instagramReelFallback" || name === "./instagramPhotoFallback") {
      return { downloadInstagramReel: async () => assert.fail("browser fallback should not start"), downloadInstagramPhotos: async () => assert.fail("photo fallback should not start") };
    }
    return require(name);
  };
  vm.runInNewContext(source, { require: sandboxRequire, module, __dirname, process, console: { warn() {}, log() {} }, setTimeout, URL });
  await assert.rejects(module.exports.downloadMedia("https://www.instagram.com/reel/EXACT/", { signal: controller.signal }), error => error === timeout);
  assert.equal(commands, 1);
});

test("audio-bearing rendition is preferred over an earlier silent video", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "harmony-reel-candidates-"));
  const urls = ["https://scontent-a.fbcdn.net/large.mp4", "https://scontent-a.fbcdn.net/small.mp4"];
  const fetched = [];
  try {
    const saved = await saveVerifiedReel({ code: "EXACT", videos: urls }, "EXACT", dir, {
      fetch: async (url, config) => {
        if (fetched.length === 0) assert.deepEqual(await fs.readdir(dir), []);
        else assert.deepEqual(await fs.readdir(dir), ["instagram-verified-reel-0.mp4"]);
        assert.equal(config.redirect, "error");
        fetched.push(url);
        return { ok: true, headers: new Headers({ "content-type": "video/mp4" }), body: [Buffer.alloc(2048, fetched.length)] };
      },
      exec: async () => fetched.length === 1 ? { stdout: '{"streams":[{"codec_type":"video"}]}' } : audioVideo,
    });
    assert.deepEqual(fetched, urls);
    assert.equal((await fs.readFile(saved.files[0]))[0], 2);
    assert.equal(saved.hasAudio, true);
    assert.equal((await fs.readdir(dir)).length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("first exact verified silent video is retained when no audio rendition exists", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "harmony-reel-silent-test-"));
  try {
    const saved = await saveVerifiedReel({ code: "EXACT", videos: [owned.video, "https://scontent-a.fbcdn.net/second.mp4"] }, "EXACT", dir, {
      fetch: async () => ({ ok: true, headers: new Headers({ "content-type": "video/mp4" }), body: [Buffer.alloc(2048)] }),
      exec: async () => ({ stdout: '{"streams":[{"codec_type":"video"}]}' }),
    });
    assert.equal(saved.files.length, 1);
    assert.equal((await fs.stat(saved.files[0])).size, 2048);
    assert.equal(saved.hasAudio, false);
    assert.deepEqual(await fs.readdir(dir), ["instagram-verified-reel-0.mp4"]);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

async function runReelPasses({ cookies, outcomes }) {
  const { downloadInstagramReel } = require("./instagramReelFallback");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "harmony-reel-pass-"));
  const helperArgs = [];
  const exec = async (_python, args) => {
    helperArgs.push(args);
    const outcome = outcomes[helperArgs.length - 1];
    if (outcome === "fail") {
      const error = new Error("helper failed");
      error.stderr = 'HARMONY_INSTAGRAM_DIAGNOSTICS:{"helperStarted":true,"cookiesLoaded":' + (args.includes("--session") ? "true" : "false") + ',"loginRoute":true}';
      throw error;
    }
    return { stdout: "HARMONY_INSTAGRAM_REEL:" + JSON.stringify({ code: "EXACT", videos: [`https://scontent-a.cdninstagram.com/${outcome}.mp4`], creator: "someone" }), stderr: "" };
  };
  const fetch = async (url) => ({ ok: true, headers: new Headers({ "content-type": "video/mp4" }), body: [Buffer.alloc(2048, url.includes("silent") ? 1 : 2)] });
  const probeExec = async (_ffprobe, args) => ({ stdout: JSON.stringify({ streams: [{ codec_type: "video" }, ...(String(args.at(-1)).length ? [{ codec_type: "audio" }] : [])] }) });
  // Silent clips are recognised by the fixed byte value written above.
  const silentAwareProbe = async (ffprobe, args) => {
    const bytes = await fs.readFile(args.at(-1));
    return bytes[0] === 1 ? { stdout: JSON.stringify({ streams: [{ codec_type: "video" }] }) } : probeExec(ffprobe, args);
  };
  const env = cookies ? { INSTAGRAM_COOKIES: "/cookies.txt" } : {};
  const logs = [];
  const originalLog = console.log;
  console.log = (value) => logs.push(value);
  try {
    const result = await downloadInstagramReel("https://www.instagram.com/reel/EXACT/", dir, { exec, fetch, probeExec: silentAwareProbe, env }).then((value) => ({ value }), (error) => ({ error }));
    return { ...result, helperArgs, logs, dir };
  } finally {
    console.log = originalLog;
  }
}

test("reel browser: a public pass that verifies the reel never loads the session", async () => {
  const { value, helperArgs, dir } = await runReelPasses({ cookies: true, outcomes: ["audio"] });
  try {
    assert.equal(helperArgs.length, 1);
    assert.ok(!helperArgs[0].includes("--session"));
    assert.equal(value.hasAudio, true);
    assert.match(value.files[0], /\/public\//);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("reel browser: the session pass only runs after the public pass fails", async () => {
  const { value, helperArgs, logs, dir } = await runReelPasses({ cookies: true, outcomes: ["fail", "audio"] });
  try {
    assert.equal(helperArgs.length, 2);
    assert.ok(!helperArgs[0].includes("--session"));
    assert.ok(helperArgs[1].includes("--session"));
    assert.equal(value.hasAudio, true);
    assert.match(value.files[0], /\/session\//);
    assert.ok(logs.some((line) => /retrying with Harmony's Instagram session/.test(line)));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("reel browser: without a configured session only the public pass runs", async () => {
  const { error, helperArgs, dir } = await runReelPasses({ cookies: false, outcomes: ["fail", "audio"] });
  try {
    assert.equal(helperArgs.length, 1);
    assert.equal(error.message, "Instagram browser could not verify the requested reel");
    // A login wall seen while logged out says nothing about the session.
    assert.equal(error.socialAuthFailureKind, undefined);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("reel browser: only a failure of the session pass is blamed on the session", async () => {
  const { error, helperArgs, dir } = await runReelPasses({ cookies: true, outcomes: ["fail", "fail"] });
  try {
    assert.equal(helperArgs.length, 2);
    assert.equal(error.socialAuthFailureKind, "session");
    assert.equal(error.socialAuthFailureCategory, "login_required");
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("reel browser: a silent public copy gets one session attempt at audio and is kept if that fails", async () => {
  const upgraded = await runReelPasses({ cookies: true, outcomes: ["silent", "audio"] });
  try {
    assert.equal(upgraded.helperArgs.length, 2);
    assert.equal(upgraded.value.hasAudio, true);
  } finally { await fs.rm(upgraded.dir, { recursive: true, force: true }); }
  const kept = await runReelPasses({ cookies: true, outcomes: ["silent", "fail"] });
  try {
    assert.equal(kept.helperArgs.length, 2);
    assert.equal(kept.value.hasAudio, false);
    assert.equal((await fs.stat(kept.value.files[0])).size, 2048);
  } finally { await fs.rm(kept.dir, { recursive: true, force: true }); }
  const noSession = await runReelPasses({ cookies: false, outcomes: ["silent"] });
  try {
    assert.equal(noSession.helperArgs.length, 1);
    assert.equal(noSession.value.hasAudio, false);
  } finally { await fs.rm(noSession.dir, { recursive: true, force: true }); }
});
