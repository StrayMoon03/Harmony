#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");

function die(message) { console.error(message); process.exitCode = 1; }
function sha256(raw) { return createHash("sha256").update(raw).digest("hex"); }

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) return die("Usage: node scripts/tracker-bridge-poc-receiver.cjs <synthetic-envelope.json>");
  const raw = fs.readFileSync(inputPath);
  const envelope = JSON.parse(raw.toString("utf8"));
  if (!envelope.synthetic) return die("POC receiver accepts synthetic envelopes only.");
  if (envelope.record_type !== "discovery_envelope" || envelope.schema_version !== "1.0") return die("Unsupported envelope.");
  const exactSha256 = sha256(raw);

  // Deliberately isolated from Harmony production storage.
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "harmony-tracker-poc-"));
  process.env.HARMONY_DB_PATH = path.join(tempDir, "poc.sqlite");
  const { getDb, closeDb } = require("../src/db/sqlite");
  const db = getDb();
  db.exec(`CREATE TABLE IF NOT EXISTS tracker_poc_receipts (
    discovery_id TEXT NOT NULL, revision INTEGER NOT NULL, envelope_sha256 TEXT NOT NULL,
    outcome TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(discovery_id, revision)
  )`);
  const existing = db.prepare("SELECT * FROM tracker_poc_receipts WHERE discovery_id=? AND revision=?")
    .get(envelope.discovery_id, envelope.revision);
  let outcome = "poc_accepted";
  if (existing) {
    if (existing.envelope_sha256 !== exactSha256) return die("POC conflict: same identity/revision has different exact bytes.");
    outcome = existing.outcome;
  } else {
    db.prepare("INSERT INTO tracker_poc_receipts VALUES (?,?,?,?,?)")
      .run(envelope.discovery_id, envelope.revision, exactSha256, outcome, new Date().toISOString());
  }

  const receipt = {
    schema_version: "1.0", record_type: "harmony_receipt", environment: "poc",
    discovery_id: envelope.discovery_id, revision: envelope.revision,
    envelope_sha256: exactSha256, outcome, calendar_published: false,
    acknowledged_at: new Date().toISOString()
  };

  // Ephemeral key is suitable only for the isolated proof. Production must use a receiver-only persisted key.
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const body = Buffer.from(JSON.stringify(receipt));
  const signature = sign(null, body, privateKey).toString("base64");
  const publicKeyPem = publicKey.export({type:"spki",format:"pem"});
  const fingerprint = sha256(Buffer.from(publicKeyPem));

  console.log(JSON.stringify({ receipt, signature_ed25519_base64: signature, public_key_pem: publicKeyPem, public_key_sha256: fingerprint }, null, 2));
  closeDb();
  fs.rmSync(tempDir, { recursive:true, force:true });
}
main().catch(error => die(error.stack || error.message));
