const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  createInstagramLinkSessionBudget,
  instagramLoginConfigured,
} = require("../src/modules/media/instagramSessionCap");
const { downloadMedia, runInstagramYtDlpAttempts } = require("../src/modules/media/downloader");
const { downloadInstagramPhotos } = require("../src/modules/media/instagramPhotoFallback");
const { downloadInstagramReel } = require("../src/modules/media/instagramReelFallback");
const { getDb } = require("../src/db/sqlite");

const MINUTE = 60000;
const HOUR = 60 * MINUTE;

function netscapeCookieFile(withSession) {
  const lines = [
    "# Netscape HTTP Cookie File",
    ".instagram.com\tTRUE\t/\tTRUE\t4000000000\tcsrftoken\tdummy-csrf",
  ];
  if (withSession) lines.push("#HttpOnly_.instagram.com\tTRUE\t/\tTRUE\t4000000000\tsessionid\tdummy-session");
  return lines.join("\n") + "\n";
}

async function withCookieFile(withSession, fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-session-cap-"));
  const cookiePath = path.join(root, "cookies.txt");
  await fs.writeFile(cookiePath, netscapeCookieFile(withSession));
  const saved = {};
  for (const key of ["INSTAGRAM_COOKIES", "INSTAGRAM_SESSION_DAILY_LIMIT", "INSTAGRAM_SESSION_MIN_INTERVAL_MINUTES"]) saved[key] = process.env[key];
  process.env.INSTAGRAM_COOKIES = cookiePath;
  delete process.env.INSTAGRAM_SESSION_DAILY_LIMIT;
  delete process.env.INSTAGRAM_SESSION_MIN_INTERVAL_MINUTES;
  try {
    getDb().exec("CREATE TABLE IF NOT EXISTS instagram_session_uses (id INTEGER PRIMARY KEY AUTOINCREMENT, used_at INTEGER NOT NULL)");
    getDb().exec("DELETE FROM instagram_session_uses");
    return await fn({ root, cookiePath });
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(root, { recursive: true, force: true });
  }
}

function storedUses() {
  return getDb().prepare("SELECT used_at FROM instagram_session_uses ORDER BY used_at").all().map((row) => Number(row.used_at));
}

function collector() {
  const lines = [];
  return { lines, warn: (line) => lines.push(String(line)), log: (line) => lines.push(String(line)) };
}

test("defaults are 10 logged-in uses per 24 hours and 5 minutes apart", async () => {
  await withCookieFile(true, async () => {
    const { readCapConfig } = require("../src/modules/media/instagramSessionCap");
    assert.deepEqual(readCapConfig({}), { dailyLimit: 10, minIntervalMinutes: 5 });
    assert.deepEqual(readCapConfig({ INSTAGRAM_SESSION_DAILY_LIMIT: "3", INSTAGRAM_SESSION_MIN_INTERVAL_MINUTES: "0" }), { dailyLimit: 3, minIntervalMinutes: 0 });
    assert.deepEqual(readCapConfig({ INSTAGRAM_SESSION_DAILY_LIMIT: "abc", INSTAGRAM_SESSION_MIN_INTERVAL_MINUTES: "-1" }), { dailyLimit: 10, minIntervalMinutes: 5 });
  });
});

test("detects a sessionid cookie (including #HttpOnly_ rows) without exposing values", async () => {
  await withCookieFile(true, async () => {
    assert.equal(await instagramLoginConfigured(process.env), true);
  });
  await withCookieFile(false, async () => {
    assert.equal(await instagramLoginConfigured(process.env), false);
  });
});

test("one link counts as one use even when several logged-in steps run", async () => {
  await withCookieFile(true, async () => {
    let clock = 1_000_000_000_000;
    const logger = collector();
    const budget = createInstagramLinkSessionBudget({ now: () => clock, logger });
    assert.equal(await budget.allow("yt-dlp"), true);
    assert.equal(await budget.allow("gallery-dl"), true);
    assert.equal(await budget.allow("reel-browser"), true);
    assert.deepEqual(storedUses(), [clock]);
    assert.equal(logger.lines.filter((line) => line.startsWith("HARMONY_INSTAGRAM_SESSION_CAP")).length, 1);
  });
});

test("a second link within 5 minutes is blocked, and allowed again after 5 minutes", async () => {
  await withCookieFile(true, async () => {
    let clock = 1_000_000_000_000;
    const logger = collector();
    assert.equal(await createInstagramLinkSessionBudget({ now: () => clock, logger }).allow("yt-dlp"), true);
    clock += 4 * MINUTE;
    assert.equal(await createInstagramLinkSessionBudget({ now: () => clock, logger }).allow("yt-dlp"), false);
    clock += 1 * MINUTE;
    assert.equal(await createInstagramLinkSessionBudget({ now: () => clock, logger }).allow("yt-dlp"), true);
    assert.equal(storedUses().length, 2);
    const blocked = logger.lines.find((line) => line.includes('"decision":"blocked"'));
    assert.match(blocked, /^HARMONY_INSTAGRAM_SESSION_CAP /);
    assert.match(blocked, /"reason":"min_interval"/);
    assert.ok(!logger.lines.join("\n").includes("dummy-session"));
  });
});

test("at most 10 logged-in links per rolling 24 hours", async () => {
  await withCookieFile(true, async () => {
    let clock = 1_000_000_000_000;
    const start = clock;
    const logger = collector();
    for (let index = 0; index < 10; index += 1) {
      assert.equal(await createInstagramLinkSessionBudget({ now: () => clock, logger }).allow("yt-dlp"), true, `use ${index + 1}`);
      clock += 10 * MINUTE;
    }
    assert.equal(await createInstagramLinkSessionBudget({ now: () => clock, logger }).allow("yt-dlp"), false);
    assert.ok(logger.lines.some((line) => line.includes('"reason":"daily_limit"') && line.includes('"usedInLast24h":10')));
    // 24 hours after the first use, that use leaves the rolling window.
    clock = start + 24 * HOUR + 1;
    assert.equal(await createInstagramLinkSessionBudget({ now: () => clock, logger }).allow("yt-dlp"), true);
  });
});

test("the limit and interval are configurable by env vars", async () => {
  await withCookieFile(true, async () => {
    process.env.INSTAGRAM_SESSION_DAILY_LIMIT = "2";
    process.env.INSTAGRAM_SESSION_MIN_INTERVAL_MINUTES = "0";
    let clock = 1_000_000_000_000;
    assert.equal(await createInstagramLinkSessionBudget({ now: () => clock }).allow("yt-dlp"), true);
    assert.equal(await createInstagramLinkSessionBudget({ now: () => clock }).allow("yt-dlp"), true);
    assert.equal(await createInstagramLinkSessionBudget({ now: () => clock }).allow("yt-dlp"), false);
  });
});

test("INSTAGRAM_SESSION_DAILY_LIMIT=0 turns off logged-in attempts", async () => {
  await withCookieFile(true, async () => {
    process.env.INSTAGRAM_SESSION_DAILY_LIMIT = "0";
    const logger = collector();
    assert.equal(await createInstagramLinkSessionBudget({ logger }).allow("yt-dlp"), false);
    assert.equal(storedUses().length, 0);
    assert.ok(logger.lines.some((line) => line.includes('"reason":"disabled"')));
  });
});

test("a cookie file without sessionid is not counted and is not capped", async () => {
  await withCookieFile(false, async () => {
    process.env.INSTAGRAM_SESSION_DAILY_LIMIT = "0";
    // Limit 0 disables login entirely, even without a sessionid.
    assert.equal(await createInstagramLinkSessionBudget().allow("yt-dlp"), false);
    delete process.env.INSTAGRAM_SESSION_DAILY_LIMIT;
    for (let index = 0; index < 12; index += 1) {
      assert.equal(await createInstagramLinkSessionBudget().allow("yt-dlp"), true);
    }
    assert.equal(storedUses().length, 0);
  });
});

// ---- end to end through the download stages ----

async function runStages({ url }) {
  return withCookieFile(true, async () => {
    const calls = [];
    const fail = (label) => async (_url, _dir, options) => {
      calls.push(`${label}:${options?.useCookies === true ? "session" : options?.useCookies === false ? "public" : "n/a"}`);
      throw new Error(`${label} failed`);
    };
    const outcome = await downloadMedia(url, {
      runInstagramYtDlpAttempts: (u, d, o) => runInstagramYtDlpAttempts(u, d, { ...o, download: fail("yt-dlp") }),
      downloadWithGalleryDl: fail("gallery-dl"),
      downloadInstagramReel: fail("browser"),
      downloadInstagramPhotos: fail("browser"),
    }).then((value) => ({ value }), (error) => ({ error }));
    return { ...outcome, calls, uses: storedUses().length };
  });
}

test("reel: when the cap blocks, only logged-out stages run and the normal failure is returned", async () => {
  await withCookieFile(true, async () => {
    process.env.INSTAGRAM_SESSION_DAILY_LIMIT = "0";
    const calls = [];
    const fail = (label) => async (_url, _dir, options) => {
      calls.push(`${label}:${options?.useCookies === true ? "session" : options?.useCookies === false ? "public" : "n/a"}`);
      throw new Error(`${label} failed`);
    };
    await assert.rejects(downloadMedia("https://www.instagram.com/reel/abc123/", {
      runInstagramYtDlpAttempts: (u, d, o) => runInstagramYtDlpAttempts(u, d, { ...o, download: fail("yt-dlp") }),
      downloadWithGalleryDl: fail("gallery-dl"),
      downloadInstagramReel: fail("browser"),
    }), (error) => {
      assert.match(error.message, /exhausted its safe download methods/);
      assert.equal(error.socialAuthFailureKind, undefined);
      return true;
    });
    assert.deepEqual(calls, ["yt-dlp:public", "browser:n/a", "gallery-dl:public"]);
  });
});

test("reel: the first link uses the login once across yt-dlp, browser and gallery-dl; the next link is capped", async () => {
  const first = await runStages({ url: "https://www.instagram.com/reel/abc123/" });
  assert.deepEqual(first.calls, [
    "yt-dlp:public", "yt-dlp:session",
    "browser:n/a",
    "gallery-dl:public", "gallery-dl:session",
  ]);
  assert.equal(first.uses, 1);
});

test("a second link right after a logged-in link skips every logged-in stage", async () => {
  await withCookieFile(true, async () => {
    const calls = [];
    const fail = (label) => async (_url, _dir, options) => {
      calls.push(`${label}:${options?.useCookies === true ? "session" : options?.useCookies === false ? "public" : "n/a"}`);
      throw new Error(`${label} failed`);
    };
    const options = () => ({
      runInstagramYtDlpAttempts: (u, d, o) => runInstagramYtDlpAttempts(u, d, { ...o, download: fail("yt-dlp") }),
      downloadWithGalleryDl: fail("gallery-dl"),
      downloadInstagramReel: fail("browser"),
    });
    await assert.rejects(downloadMedia("https://www.instagram.com/reel/abc123/", options()));
    assert.equal(storedUses().length, 1);
    calls.length = 0;
    await assert.rejects(downloadMedia("https://www.instagram.com/reel/def456/", options()));
    assert.deepEqual(calls, ["yt-dlp:public", "browser:n/a", "gallery-dl:public"]);
    assert.equal(storedUses().length, 1);
  });
});

test("/p/ post: photo browser runs right after the public yt-dlp attempt", async () => {
  const post = await runStages({ url: "https://www.instagram.com/p/abc123/" });
  assert.deepEqual(post.calls, [
    "yt-dlp:public",
    "browser:n/a",
    "yt-dlp:session",
    "gallery-dl:public", "gallery-dl:session",
  ]);
  assert.equal(post.uses, 1);
});

test("photo browser session retry is skipped when the cap blocks", async () => {
  await withCookieFile(true, async () => {
    process.env.INSTAGRAM_SESSION_DAILY_LIMIT = "0";
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-cap-photo-"));
    const calls = [];
    const exec = async (_bin, args) => { calls.push(args.slice(1)); throw new Error("Instagram browser could not verify a complete post"); };
    try {
      await assert.rejects(downloadInstagramPhotos("https://www.instagram.com/p/target/", dir, { exec, env: process.env }));
      assert.deepEqual(calls, [["https://www.instagram.com/p/target/"]]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

test("reel browser session retry is skipped when the cap blocks", async () => {
  await withCookieFile(true, async () => {
    process.env.INSTAGRAM_SESSION_DAILY_LIMIT = "0";
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-cap-reel-"));
    const calls = [];
    const exec = async (_bin, args) => { calls.push(args.includes("--session")); throw new Error("browser failed"); };
    try {
      await assert.rejects(downloadInstagramReel("https://www.instagram.com/reel/EXACT/", dir, { exec, env: process.env }));
      assert.deepEqual(calls, [false]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
