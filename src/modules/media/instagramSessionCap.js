const fs = require("node:fs/promises");
const path = require("node:path");

// Limits how often Harmony uses its Instagram login. Defaults: at most 10
// logged-in links per rolling 24 hours, and at least 5 minutes between them.
// INSTAGRAM_SESSION_DAILY_LIMIT=0 turns logged-in Instagram attempts off.
const DEFAULT_DAILY_LIMIT = 10;
const DEFAULT_MIN_INTERVAL_MINUTES = 5;
const WINDOW_MS = 24 * 60 * 60 * 1000;

function readNonNegativeNumber(value, fallback) {
  if (value === undefined || String(value).trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readCapConfig(env = process.env) {
  return {
    dailyLimit: Math.floor(readNonNegativeNumber(env.INSTAGRAM_SESSION_DAILY_LIMIT, DEFAULT_DAILY_LIMIT)),
    minIntervalMinutes: readNonNegativeNumber(env.INSTAGRAM_SESSION_MIN_INTERVAL_MINUTES, DEFAULT_MIN_INTERVAL_MINUTES),
  };
}

function instagramCookiePath(env = process.env) {
  return env.INSTAGRAM_COOKIES || path.resolve(__dirname, "../../instagram-cookies.txt");
}

/**
 * True when the Instagram cookie file holds a non-empty sessionid cookie
 * (Netscape format). Only the cookie name is inspected; values are never
 * returned or logged.
 */
async function instagramLoginConfigured(env = process.env) {
  let text;
  try {
    text = await fs.readFile(instagramCookiePath(env), "utf8");
  } catch {
    return false;
  }
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (line.startsWith("#HttpOnly_")) line = line.slice("#HttpOnly_".length);
    else if (!line || line.startsWith("#")) continue;
    const columns = line.split("\t");
    if (columns.length >= 7 && columns[5] === "sessionid" && columns[6].trim() !== "") return true;
  }
  return false;
}

// ---- storage: Harmony's SQLite database (persistent volume), memory fallback ----

let memoryUses = [];
let storageMode = null;

function sqliteDb() {
  const db = require("../../db/sqlite").getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS instagram_session_uses (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      used_at  INTEGER NOT NULL
    );
  `);
  return db;
}

function pruneMemory(now) {
  memoryUses = memoryUses.filter((usedAt) => usedAt > now - WINDOW_MS);
}

/**
 * Atomically checks the cap and, if allowed, records one logged-in use.
 */
function reserveInStore(now, config) {
  const decide = (uses) => {
    const recent = uses.filter((usedAt) => usedAt > now - WINDOW_MS).sort((a, b) => a - b);
    const last = recent.length ? recent[recent.length - 1] : null;
    if (recent.length >= config.dailyLimit) return { allowed: false, reason: "daily_limit", used: recent.length, last };
    if (last !== null && now - last < config.minIntervalMinutes * 60000) {
      return { allowed: false, reason: "min_interval", used: recent.length, last };
    }
    return { allowed: true, reason: "allowed", used: recent.length + 1, last };
  };

  try {
    const db = sqliteDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM instagram_session_uses WHERE used_at <= ?").run(now - WINDOW_MS);
      const uses = db.prepare("SELECT used_at FROM instagram_session_uses").all().map((row) => Number(row.used_at));
      const decision = decide(uses);
      if (decision.allowed) db.prepare("INSERT INTO instagram_session_uses (used_at) VALUES (?)").run(now);
      db.exec("COMMIT");
      storageMode = "sqlite";
      return decision;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } catch {
    // Database unavailable: fall back to an in-memory list (reset on restart).
    pruneMemory(now);
    const decision = decide(memoryUses);
    if (decision.allowed) memoryUses.push(now);
    storageMode = "memory";
    return decision;
  }
}

function logCap(logger, payload) {
  (logger || console).warn(`HARMONY_INSTAGRAM_SESSION_CAP ${JSON.stringify(payload)}`);
}

/**
 * One budget per Instagram link. The first logged-in step for the link asks
 * the shared store once; later logged-in steps for the same link reuse that
 * answer, so a link counts as at most one use.
 */
function createInstagramLinkSessionBudget(options = {}) {
  const env = options.env || process.env;
  const now = options.now || (() => Date.now());
  const logger = options.logger || console;
  let decision = null;

  async function allow(stage) {
    if (decision) return decision.allowed;
    const config = readCapConfig(env);
    if (config.dailyLimit === 0) {
      decision = { allowed: false };
      logCap(logger, { decision: "blocked", reason: "disabled", stage, dailyLimit: 0 });
      return false;
    }
    if (!(await instagramLoginConfigured(env))) {
      // No login cookie in the file: a "session" pass cannot be logged in, so
      // it is left as it was and does not use up the cap.
      decision = { allowed: true };
      return true;
    }
    const reserved = reserveInStore(now(), config);
    decision = { allowed: reserved.allowed };
    logCap(logger, {
      decision: reserved.allowed ? "allowed" : "blocked",
      reason: reserved.reason,
      stage,
      usedInLast24h: reserved.used,
      dailyLimit: config.dailyLimit,
      minIntervalMinutes: config.minIntervalMinutes,
      storage: storageMode,
    });
    return reserved.allowed;
  }

  return { allow };
}

function resetInstagramSessionCapMemoryForTests() {
  memoryUses = [];
}

module.exports = {
  createInstagramLinkSessionBudget,
  instagramLoginConfigured,
  readCapConfig,
  resetInstagramSessionCapMemoryForTests,
  DEFAULT_DAILY_LIMIT,
  DEFAULT_MIN_INTERVAL_MINUTES,
};
