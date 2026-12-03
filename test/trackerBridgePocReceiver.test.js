const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash, verify, generateKeyPairSync } = require('node:crypto');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-receiver-proof-test-'));
const script = path.resolve(__dirname, '../scripts/tracker-bridge-poc-receiver.cjs');
const fixture = { schema_version: '1.0', record_type: 'discovery_envelope', synthetic: true, discovery_id: 'poc-test', revision: 1 };
const raw = Buffer.from(JSON.stringify(fixture, null, 2) + '\r\n');
const input = path.join(temp, 'input.json'); fs.writeFileSync(input, raw);
const sha = value => createHash('sha256').update(value).digest('hex');
const sentinel = path.join(temp, 'do-not-open.sqlite'); fs.writeFileSync(sentinel, 'not a database — do not touch');
const guard = path.join(temp, 'guard.cjs');
fs.writeFileSync(guard, `const Module = require('node:module'); const load = Module._load;
Module._load = function(name, ...args) { if (['discord.js', 'http', 'https', 'node:http', 'node:https', 'net', 'node:net', 'tls', 'node:tls'].includes(name)) throw new Error('Network/Discord forbidden in POC'); return load.call(this, name, ...args); };
globalThis.fetch = () => { throw new Error('External fetch forbidden in POC'); };`);
function run(paths) {
  const result = spawnSync(process.execPath, ['--require', guard, script, ...paths], {
    encoding: 'utf8', env: { PATH: process.env.PATH, HARMONY_DB_PATH: sentinel, NODE_NO_WARNINGS: '1' }
  });
  return { ...result, report: result.stdout ? JSON.parse(result.stdout) : null };
}
function verified(proof) {
  const { signature, ...unsigned } = proof.receipt;
  return verify(null, Buffer.from(JSON.stringify(unsigned)), proof.public_key_pem, Buffer.from(signature.value_base64url, 'base64url'));
}
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

test('real CLI uses a fresh temporary Harmony DB, ignores inherited DB path, touches no calendar/imports/Discord and removes DB', () => {
  const result = run([input]); assert.equal(result.status, 0, result.stderr);
  const a = result.report.audit;
  assert.equal(a.fresh_database, true); assert.equal(a.database_path, a.sqlite_database_path);
  assert.ok(a.database_path.startsWith(path.join(os.tmpdir(), 'harmony-tracker-poc-')));
  assert.equal(a.database_removed, true); assert.equal(fs.existsSync(a.database_path), false);
  assert.equal(a.scheduled_events_before, 0); assert.equal(a.scheduled_events_after, 0);
  assert.equal(a.workspace_imports, 0); assert.equal(a.radar_discoveries, 0); assert.equal(a.discord_modules_loaded, false);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'not a database — do not touch');
});
test('actual receipt binds exact raw bytes/identity/revision, matches POC fields, and verifies signature/fingerprint', () => {
  const result = run([input]); assert.equal(result.status, 0, result.stderr);
  const proof = result.report.proofs[0], receipt = proof.receipt;
  assert.equal(receipt.environment, 'poc'); assert.equal(receipt.outcome, 'poc_accepted'); assert.equal(receipt.calendar_published, false);
  assert.equal(receipt.discovery_id, fixture.discovery_id); assert.equal(receipt.revision, fixture.revision);
  assert.equal(receipt.envelope_sha256, sha(raw)); assert.notEqual(receipt.envelope_sha256, sha(JSON.stringify(fixture)));
  assert.equal(proof.public_key_sha256, sha(Buffer.from(proof.public_key_pem)));
  assert.equal(receipt.signature.key_id, 'poc-' + proof.public_key_sha256.slice(0, 32));
  assert.equal(Buffer.from(receipt.signature.value_base64url, 'base64url').toString('base64'), proof.signature_ed25519_base64);
  assert.equal(verified(proof), true);
});
test('same raw bytes replay returns byte-identical signed proof and one logical receipt', () => {
  const result = run([input, input]); assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.report.attempts.map(a => a.result), ['accepted', 'replayed']);
  assert.equal(result.report.audit.logical_receipts, 1);
  assert.deepEqual(result.report.proofs[0], result.report.proofs[1]);
});
test('same identity/revision with changed whitespace is conflict; original remains replayable with no overwrite', () => {
  const tampered = path.join(temp, 'different-bytes.json'); fs.writeFileSync(tampered, Buffer.concat([raw, Buffer.from('\n')]));
  const result = run([input, tampered, input]); assert.equal(result.status, 1);
  assert.deepEqual(result.report.attempts.map(a => a.result), ['accepted', 'rejected', 'replayed']);
  assert.match(result.report.attempts[1].error, /conflict/);
  assert.equal(result.report.audit.logical_receipts, 1);
  assert.deepEqual(result.report.proofs[0], result.report.proofs[1]); assert.equal(verified(result.report.proofs[1]), true);
});
test('tampered receipt and wrong public key fail cryptographic verification', () => {
  const proof = run([input]).report.proofs[0]; assert.equal(verified(proof), true);
  const changed = structuredClone(proof); changed.receipt.outcome = 'imported'; assert.equal(verified(changed), false);
  const wrong = structuredClone(proof); wrong.public_key_pem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  assert.equal(verified(wrong), false); assert.notEqual(sha(Buffer.from(wrong.public_key_pem)), proof.public_key_sha256);
});
for (const [name, patch] of [['non-synthetic', { synthetic: false }], ['truthy synthetic string', { synthetic: 'true' }], ['invalid revision', { revision: 0 }], ['missing identity', { discovery_id: '' }], ['non-string identity', { discovery_id: 123 }], ['unsupported version', { schema_version: '2' }]]) {
  test('rejects ' + name + ' without a receipt', () => {
    const file = path.join(temp, name.replaceAll(' ', '-') + '.json'); fs.writeFileSync(file, JSON.stringify({ ...fixture, ...patch }));
    const result = run([file]); assert.equal(result.status, 1); assert.equal(result.report.audit.logical_receipts, 0);
    assert.equal(result.report.audit.database_removed, true); assert.equal(result.report.audit.scheduled_events_after, 0);
  });
}
test('invalid JSON is rejected and temporary session is cleaned', () => {
  const file = path.join(temp, 'invalid.json'); fs.writeFileSync(file, '{');
  const result = run([file]); assert.equal(result.status, 1); assert.equal(result.report.audit.database_removed, true);
  assert.equal(result.report.audit.logical_receipts, 0);
});
