const { createPrivateKey, createPublicKey, createHash, randomUUID, sign } = require('node:crypto');
// Trust originates ONLY in receiver configuration, never a producer envelope/key.
function signerFromPem(pem) {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Tracker receipt key must be Ed25519.');
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'pem' });
  const fingerprint = createHash('sha256').update(publicKey).digest('hex');
  return { publicKey, fingerprint, signReceipt(row) {
    const receipt = { schema_version: '1.0', record_type: 'harmony_receipt', receipt_id: 'harmony-' + randomUUID(),
      discovery_id: row.discovery_id, revision: row.revision, envelope_sha256: row.envelope_sha256,
      environment: 'production', outcome: row.outcome, processed_at: row.processed_at, radar_reference: null,
      // Import acknowledgment is immutable and never claims this revision was
      // published. Later owner calendar actions do not rewrite this receipt.
      calendar_published: false, retryable: false, error_code: null };
    receipt.signature = { algorithm: 'Ed25519', key_id: fingerprint,
      value_base64url: sign(null, Buffer.from(JSON.stringify(receipt)), key).toString('base64url') };
    return receipt;
  } };
}
module.exports = { signerFromPem };
