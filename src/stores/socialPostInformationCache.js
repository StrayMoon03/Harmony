// Separate from Harmony/Radar records. Open lazily only when enrichment has evidence.
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

function createCache({ filename, clock = Date.now } = {}) {
  let db;
  function open() {
    if (db) return db;
    const file = filename || path.join(path.dirname(process.env.HARMONY_DB_PATH ||
      path.resolve(__dirname, '../../data/harmony.sqlite')), 'social-post-information.sqlite');
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec(`PRAGMA busy_timeout=100;
      CREATE TABLE IF NOT EXISTS information (key TEXT PRIMARY KEY, evidence TEXT NOT NULL,
        english TEXT, reason TEXT, expires INTEGER NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS budget (day TEXT PRIMARY KEY, characters INTEGER NOT NULL);`);
    if (file !== ':memory:') fs.chmodSync(file, 0o600);
    return db;
  }
  return {
    get(key) {
      const row = open().prepare('SELECT * FROM information WHERE key=? AND expires>?').get(key, clock());
      return row && { ...row, evidence: JSON.parse(row.evidence) };
    },
    put(key, evidence, english, reason = null) {
      const now = clock();
      open().prepare('INSERT OR REPLACE INTO information VALUES (?,?,?,?,?,?)')
        .run(key, JSON.stringify(evidence), english, reason, now + (english ? 86400000 : 60000), now);
      open().prepare('DELETE FROM information WHERE expires<=?').run(now);
      open().exec('DELETE FROM information WHERE key NOT IN (SELECT key FROM information ORDER BY updated DESC, key LIMIT 512)');
    },
    // Persistent daily cap prevents restarts from resetting social translation spending.
    reserve(characters) {
      if(!Number.isSafeInteger(characters)||characters<1||characters>100000)return false;
      const database = open(), day = new Date(clock()).toISOString().slice(0, 10);
      database.exec('BEGIN IMMEDIATE');
      try {
        const used = database.prepare('SELECT characters FROM budget WHERE day=?').get(day)?.characters || 0;
        if (used + characters > 100000) { database.exec('ROLLBACK'); return false; }
        database.prepare('INSERT OR REPLACE INTO budget VALUES (?,?)').run(day, used + characters);
        database.prepare('DELETE FROM budget WHERE day<>?').run(day);
        database.exec('COMMIT'); return true;
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    },
    close() { db?.close(); db = undefined; },
  };
}
module.exports = { createCache };
