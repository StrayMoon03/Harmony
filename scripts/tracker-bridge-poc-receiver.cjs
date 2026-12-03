#!/usr/bin/env node
// Each invocation is one fresh isolated session. Supply multiple input paths to
// exercise replay/conflict against the SAME SQLite ledger, never production.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash, generateKeyPairSync, randomUUID, sign } = require("node:crypto");
const sha256 = raw => createHash("sha256").update(raw).digest("hex");

function main() {
  const inputPaths = process.argv.slice(2);
  if (!inputPaths.length) throw new Error("Usage: node scripts/tracker-bridge-poc-receiver.cjs <synthetic-envelope.json> [replay-or-conflict.json ...]");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "harmony-tracker-poc-"));
  const databasePath = path.join(tempDir, "poc.sqlite");
  // Override BEFORE requiring Harmony's DB module, which captures this at load.
  process.env.HARMONY_DB_PATH = databasePath;
  const { getDb, closeDb, DB_PATH } = require("../src/db/sqlite");
  const report = { attempts: [], proofs: [], audit: { database_path: databasePath, fresh_database: !fs.existsSync(databasePath) } };
  try {
    if (DB_PATH !== databasePath) throw new Error("POC database isolation failed.");
    const db = getDb();
    report.audit.sqlite_database_path = db.prepare("PRAGMA database_list").all().find(row => row.name === "main").file;
    report.audit.scheduled_events_before = db.prepare("SELECT COUNT(*) n FROM scheduled_events").get().n;
    // Fail closed if this POC ever attempts a calendar write, even if later undone.
    for (const operation of ["INSERT", "UPDATE", "DELETE"]) db.exec(`CREATE TEMP TRIGGER poc_no_calendar_${operation}
      BEFORE ${operation} ON scheduled_events BEGIN SELECT RAISE(ABORT, 'POC calendar writes forbidden'); END`);
    db.exec(`CREATE TABLE tracker_poc_receipts (
      discovery_id TEXT NOT NULL, revision INTEGER NOT NULL, envelope_sha256 TEXT NOT NULL,
      proof_json TEXT NOT NULL, PRIMARY KEY(discovery_id, revision)
    )`);
    // Private key is memory-only and never printed/persisted. Same session/key
    // signs new logical receipts; replay returns the exact stored signed proof.
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
    const fingerprint = sha256(Buffer.from(publicKeyPem));
    for (const inputPath of inputPaths) {
      let attempt;
      try {
        const raw = fs.readFileSync(inputPath);
        const exactSha256 = sha256(raw);
        attempt = { envelope_sha256: exactSha256 };
        if (raw.length > 1024 * 1024) throw new Error("POC envelope exceeds 1 MiB.");
        const envelope = JSON.parse(raw.toString("utf8"));
        if (envelope.synthetic !== true) throw new Error("POC receiver accepts synthetic envelopes only.");
        if (envelope.record_type !== "discovery_envelope" || envelope.schema_version !== "1.0") throw new Error("Unsupported envelope.");
        if (typeof envelope.discovery_id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,95}$/.test(envelope.discovery_id) ||
            !Number.isSafeInteger(envelope.revision) || envelope.revision < 1) throw new Error("Invalid POC discovery identity/revision.");
        Object.assign(attempt, { discovery_id: envelope.discovery_id, revision: envelope.revision });
        const existing = db.prepare("SELECT * FROM tracker_poc_receipts WHERE discovery_id=? AND revision=?")
          .get(envelope.discovery_id, envelope.revision);
        if (existing) {
          if (existing.envelope_sha256 !== exactSha256) throw new Error("POC conflict: same identity/revision has different exact bytes.");
          const proof = JSON.parse(existing.proof_json);
          Object.assign(attempt, { result: "replayed", receipt_id: proof.receipt.receipt_id });
          report.proofs.push(proof);
        } else {
          // Matches the bridge receipt v1 contract. Sign JSON.stringify of the
          // receipt WITHOUT its signature member; preserve these property bytes.
          const receipt = { schema_version: "1.0", record_type: "harmony_receipt",
            receipt_id: "poc-" + randomUUID(), discovery_id: envelope.discovery_id, revision: envelope.revision,
            envelope_sha256: exactSha256, environment: "poc", outcome: "poc_accepted",
            processed_at: new Date().toISOString(), radar_reference: null,
            calendar_published: false, retryable: false, error_code: null };
          const signature = sign(null, Buffer.from(JSON.stringify(receipt)), privateKey);
          receipt.signature = { algorithm: "Ed25519", key_id: "poc-" + fingerprint.slice(0, 32), value_base64url: signature.toString("base64url") };
          const proof = { receipt, signature_ed25519_base64: signature.toString("base64"), public_key_pem: publicKeyPem, public_key_sha256: fingerprint };
          db.prepare("INSERT INTO tracker_poc_receipts VALUES (?,?,?,?)")
            .run(envelope.discovery_id, envelope.revision, exactSha256, JSON.stringify(proof));
          Object.assign(attempt, { result: "accepted", receipt_id: receipt.receipt_id });
          report.proofs.push(proof);
        }
      } catch (error) {
        attempt ||= {};
        Object.assign(attempt, { result: "rejected", error: error.message });
        process.exitCode = 1;
      }
      report.attempts.push(attempt);
    }
    report.audit.logical_receipts = db.prepare("SELECT COUNT(*) n FROM tracker_poc_receipts").get().n;
    report.audit.scheduled_events_after = db.prepare("SELECT COUNT(*) n FROM scheduled_events").get().n;
    report.audit.workspace_imports = db.prepare("SELECT COUNT(*) n FROM tracker_workspace_inbox").get().n;
    report.audit.radar_discoveries = db.prepare("SELECT COUNT(*) n FROM radar_discoveries").get().n;
    report.audit.discord_modules_loaded = Object.keys(require.cache).some(file => file.includes("node_modules/discord.js/"));
  } finally {
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
    report.audit.database_removed = !fs.existsSync(tempDir);
  }
  console.log(JSON.stringify(report, null, 2));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
