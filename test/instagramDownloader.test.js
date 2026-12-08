const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { runInstagramYtDlpAttempts } = require("../src/modules/media/downloader");

test("a publicly retrievable reel makes no logged-in request even when a cookie file exists", async () => {
  const originalCookiePath = process.env.INSTAGRAM_COOKIES;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-public-first-"));
  const cookiePath = path.join(root, "cookies.txt");
  await fs.writeFile(cookiePath, "test-only cookie fixture");
  process.env.INSTAGRAM_COOKIES = cookiePath;
  const jobDir = path.join(root, "job");
  await fs.mkdir(jobDir);
  const calls = [];

  try {
    const outcome = await runInstagramYtDlpAttempts("https://www.instagram.com/reel/abc123/", jobDir, {
      download: async (_url, _dir, options) => {
        calls.push(options.useCookies);
        return { files: [options.useCookies ? "authenticated.mp4" : "public.mp4"], platform: "instagram" };
      },
    });
    assert.deepEqual(calls, [false]);
    assert.equal(outcome.result.files[0], "public.mp4");
    assert.equal(outcome.cookieAttempted, false);
    assert.deepEqual(outcome.failures, []);
  } finally {
    if (originalCookiePath === undefined) delete process.env.INSTAGRAM_COOKIES;
    else process.env.INSTAGRAM_COOKIES = originalCookiePath;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("non-Reel Instagram media is also public-first", async () => {
  const originalCookiePath = process.env.INSTAGRAM_COOKIES;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-photo-public-first-"));
  const cookiePath = path.join(root, "cookies.txt");
  await fs.writeFile(cookiePath, "test-only cookie fixture");
  process.env.INSTAGRAM_COOKIES = cookiePath;
  const jobDir = path.join(root, "job");
  await fs.mkdir(jobDir);
  const calls = [];
  try {
    const outcome = await runInstagramYtDlpAttempts("https://www.instagram.com/p/abc123/", jobDir, {
      download: async (_url, _dir, options) => {
        calls.push(options.useCookies);
        return { files: ["public-photo.jpg"], platform: "instagram" };
      },
    });
    assert.deepEqual(calls, [false]);
    assert.equal(outcome.result.files[0], "public-photo.jpg");
  } finally {
    if (originalCookiePath === undefined) delete process.env.INSTAGRAM_COOKIES;
    else process.env.INSTAGRAM_COOKIES = originalCookiePath;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a reel falls back to the session only when public retrieval fails", async () => {
  const originalCookiePath = process.env.INSTAGRAM_COOKIES;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-cookie-fallback-"));
  const cookiePath = path.join(root, "cookies.txt");
  const jobDir = path.join(root, "job");
  await fs.writeFile(cookiePath, "test-only cookie fixture");
  await fs.mkdir(jobDir);
  process.env.INSTAGRAM_COOKIES = cookiePath;
  const calls = [];

  try {
    const outcome = await runInstagramYtDlpAttempts("https://www.instagram.com/reel/abc123/", jobDir, {
      download: async (_url, _dir, options) => {
        calls.push(options.useCookies);
        if (!options.useCookies) throw new Error("public retrieval failed");
        return { files: ["authenticated.mp4"], platform: "instagram" };
      },
    });
    assert.deepEqual(calls, [false, true]);
    assert.equal(outcome.result.files[0], "authenticated.mp4");
    assert.equal(outcome.failures.length, 1);
    assert.equal(outcome.failures[0].useCookies, false);
    assert.equal(outcome.cookieAttempted, true);
  } finally {
    if (originalCookiePath === undefined) delete process.env.INSTAGRAM_COOKIES;
    else process.env.INSTAGRAM_COOKIES = originalCookiePath;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("Instagram does not attempt a cookie fallback when no cookie file is available", async () => {
  const originalCookiePath = process.env.INSTAGRAM_COOKIES;
  process.env.INSTAGRAM_COOKIES = path.join(os.tmpdir(), `missing-instagram-cookies-${process.pid}`);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-no-cookie-fallback-"));
  const jobDir = path.join(root, "job");
  await fs.mkdir(jobDir);
  const calls = [];

  try {
    const outcome = await runInstagramYtDlpAttempts("https://www.instagram.com/reel/abc123/", jobDir, {
      download: async (_url, _dir, options) => {
        calls.push(options.useCookies);
        throw new Error("public retrieval failed");
      },
    });
    assert.deepEqual(calls, [false]);
    assert.equal(outcome.result, null);
    assert.equal(outcome.failures.length, 1);
  } finally {
    if (originalCookiePath === undefined) delete process.env.INSTAGRAM_COOKIES;
    else process.env.INSTAGRAM_COOKIES = originalCookiePath;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a reel tries the session after public output has no audio", async () => {
  const originalCookiePath = process.env.INSTAGRAM_COOKIES;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-silent-cookie-recovery-"));
  const cookiePath = path.join(root, "cookies.txt");
  const jobDir = path.join(root, "job");
  await fs.writeFile(cookiePath, "test-only cookie fixture");
  await fs.mkdir(jobDir);
  process.env.INSTAGRAM_COOKIES = cookiePath;
  const calls = [];

  try {
    const outcome = await runInstagramYtDlpAttempts("https://www.instagram.com/reel/abc123/", jobDir, {
      download: async (_url, attemptDir, options) => {
        calls.push({ useCookies: options.useCookies, attemptDir });
        return options.useCookies
          ? { files: ["cookie-audio.mp4"], hasAudio: true }
          : { files: ["public-silent.mp4"], hasAudio: false };
      },
    });
    assert.deepEqual(calls.map((call) => call.useCookies), [false, true]);
    assert.notEqual(calls[0].attemptDir, calls[1].attemptDir);
    assert.equal(outcome.result.files[0], "cookie-audio.mp4");
    assert.equal(outcome.result.hasAudio, true);
    assert.equal(outcome.cookieAttempted, true);
  } finally {
    if (originalCookiePath === undefined) delete process.env.INSTAGRAM_COOKIES;
    else process.env.INSTAGRAM_COOKIES = originalCookiePath;
    await fs.rm(root, { recursive: true, force: true });
  }
});

// ---- downloadMedia end to end: which stages touch the session ----

const { downloadMedia, downloadWithGalleryDl } = require("../src/modules/media/downloader");
const realRunAttempts = runInstagramYtDlpAttempts;

async function runDownloadScenario({ url = "https://www.instagram.com/reel/abc123/", cookieFile = true, ytDlp, gallery, browser }) {
  const originalCookiePath = process.env.INSTAGRAM_COOKIES;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-stage-order-"));
  const cookiePath = path.join(root, "cookies.txt");
  if (cookieFile) await fs.writeFile(cookiePath, "test-only cookie fixture");
  process.env.INSTAGRAM_COOKIES = cookiePath;
  const calls = [];
  const video = (name, hasAudio) => ({ files: [{ path: name, isVideo: true }], hasAudio, platform: "instagram" });
  const stage = (label, handler) => async (_url, dir, options) => {
    calls.push(`${label}:${options?.useCookies === true ? "session" : options?.useCookies === false ? "public" : "n/a"}`);
    return handler({ useCookies: options?.useCookies, video });
  };
  try {
    const result = await downloadMedia(url, {
      runInstagramYtDlpAttempts: (u, d, o) => realRunAttempts(u, d, { ...o, download: stage("yt-dlp", ytDlp) }),
      downloadWithGalleryDl: stage("gallery-dl", gallery || (() => { throw new Error("gallery failed"); })),
      downloadInstagramReel: stage("browser", browser || (() => { throw new Error("browser failed"); })),
      downloadInstagramPhotos: stage("browser", browser || (() => { throw new Error("browser failed"); })),
    }).then((value) => ({ value }), (error) => ({ error }));
    return { ...result, calls };
  } finally {
    if (originalCookiePath === undefined) delete process.env.INSTAGRAM_COOKIES;
    else process.env.INSTAGRAM_COOKIES = originalCookiePath;
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("happy path: a public reel makes no logged-in request in any stage", async () => {
  const { value, calls } = await runDownloadScenario({ ytDlp: ({ video }) => video("ok.mp4", true) });
  assert.equal(value.files[0].path, "ok.mp4");
  assert.deepEqual(calls, ["yt-dlp:public"]);
});

test("a reel that fails publicly uses the session in yt-dlp before anything else", async () => {
  const { value, calls } = await runDownloadScenario({
    ytDlp: ({ useCookies, video }) => { if (!useCookies) throw new Error("login required"); return video("session.mp4", true); },
  });
  assert.equal(value.files[0].path, "session.mp4");
  assert.deepEqual(calls, ["yt-dlp:public", "yt-dlp:session"]);
});

test("gallery-dl and the browser each try public before the session", async () => {
  const { error, calls } = await runDownloadScenario({
    ytDlp: () => { throw new Error("yt-dlp failed"); },
  });
  assert.match(error.message, /exhausted its safe download methods/);
  // gallery-dl now runs after the browser fallback.
  assert.deepEqual(calls, [
    "yt-dlp:public", "yt-dlp:session",
    "browser:n/a",
    "gallery-dl:public", "gallery-dl:session",
  ]);
});

test("a public gallery-dl success stops before the gallery-dl session pass", async () => {
  const { value, calls } = await runDownloadScenario({
    ytDlp: () => { throw new Error("yt-dlp failed"); },
    gallery: ({ video }) => video("gallery.mp4", true),
  });
  assert.equal(value.files[0].path, "gallery.mp4");
  assert.deepEqual(calls, ["yt-dlp:public", "yt-dlp:session", "browser:n/a", "gallery-dl:public"]);
});

test("a silent public gallery-dl reel gets a session pass for audio, and the silent copy is kept if that fails", async () => {
  const upgraded = await runDownloadScenario({
    ytDlp: () => { throw new Error("yt-dlp failed"); },
    gallery: ({ useCookies, video }) => video(useCookies ? "gallery-audio.mp4" : "gallery-silent.mp4", Boolean(useCookies)),
  });
  assert.equal(upgraded.value.files[0].path, "gallery-audio.mp4");
  const kept = await runDownloadScenario({
    ytDlp: () => { throw new Error("yt-dlp failed"); },
    gallery: ({ useCookies, video }) => { if (useCookies) throw new Error("session failed"); return video("gallery-silent.mp4", false); },
    browser: () => { throw new Error("browser failed"); },
  });
  assert.equal(kept.value.files[0].path, "gallery-silent.mp4");
  assert.equal(kept.value.hasAudio, false);
});

test("without a cookie file every stage runs only once and never logged in", async () => {
  const { calls } = await runDownloadScenario({ cookieFile: false, ytDlp: () => { throw new Error("yt-dlp failed"); } });
  assert.deepEqual(calls, ["yt-dlp:public", "browser:n/a", "gallery-dl:public"]);
});

test("only a failed session attempt marks the session as unhealthy", async () => {
  const loginError = Object.assign(new Error("login required"), { stderr: "ERROR: login required; use --cookies to authenticate" });
  const publicOnly = await runDownloadScenario({ cookieFile: false, ytDlp: () => { throw loginError; }, gallery: () => { throw loginError; } });
  assert.equal(publicOnly.error.socialAuthFailureKind, undefined);
  const withSession = await runDownloadScenario({ ytDlp: ({ useCookies, video }) => { if (!useCookies) throw new Error("public failed"); throw loginError; }, gallery: () => { throw loginError; } });
  assert.ok(withSession.error.socialAuthFailureKind, "session failure should be recorded when the logged-in attempt fails");
});

test("gallery-dl only receives --cookies when the caller asks for the session", async () => {
  const originalCookiePath = process.env.INSTAGRAM_COOKIES;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-gallery-args-"));
  const cookiePath = path.join(root, "cookies.txt");
  await fs.writeFile(cookiePath, "test-only cookie fixture");
  process.env.INSTAGRAM_COOKIES = cookiePath;
  const argsSeen = [];
  const execFileAsync = async (_bin, args) => { argsSeen.push(args); throw new Error("stop"); };
  try {
    for (const useCookies of [false, true]) {
      await assert.rejects(downloadWithGalleryDl("https://www.instagram.com/p/abc/", root, { useCookies, execFileAsync }), /stop/);
    }
    assert.ok(!argsSeen[0].includes("--cookies"));
    assert.ok(argsSeen[1].includes("--cookies"));
    assert.equal(argsSeen[1][argsSeen[1].indexOf("--cookies") + 1], cookiePath);
  } finally {
    if (originalCookiePath === undefined) delete process.env.INSTAGRAM_COOKIES;
    else process.env.INSTAGRAM_COOKIES = originalCookiePath;
    await fs.rm(root, { recursive: true, force: true });
  }
});
