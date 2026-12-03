# PR #361 — executed isolated acknowledgment proof

PASS. Executed against the private bridge probe `poc-unattended-20261202-001`, revision 1. This proves isolated receipt persistence and acknowledgment only, not production import, delivery, or a configured production trust anchor.

## Defect reproduced and minimal correction

At original head `acbee8bb63998ebfbb916b3f5b0da405b6746096`, two actual CLI executions for the same input produced different signed receipts/public keys. Every execution created and removed a new database, making the existing replay/conflict lookup unreachable across invocations. The emitted receipt also did not match the bridge v1 receipt schema.

The harness now accepts multiple input paths in ONE fresh temporary session. Same-byte retries in that session return the exact stored signed receipt. Conflicting bytes are rejected, and the original remains replayable. Each independent invocation remains a separate ephemeral test session; this is not restart-persistent deduplication or a production receiver. Private signing material exists only in memory. Receipt signing covers UTF-8 JSON.stringify(receipt without signature), in emitted property order. Public-key fingerprint is SHA-256 of the emitted PEM UTF-8 bytes. The receipt now matches receipt-v1.schema.json, checked independently using Python jsonschema.

Production receiver, inbox store, Discord/UI, calendars, environment configuration and bridge repository were not changed. This harness does not ingest the synthetic probe into Radar/workspace: it records one POC acknowledgment ledger row, with zero workspace imports and zero Radar discoveries. It installs temporary triggers to reject INSERT/UPDATE/DELETE against scheduled_events during the proof.

## Exact input provenance

Private repository `StrayMoon03/youtiful-stay-event-bridge`, path `envelopes/poc-unattended-20261202-001/1.json`. Fetched as base64 and decoded directly to preserve raw bytes; no parse/reserialization. No local substitute was needed.

- Bytes: 1913
- Git blob SHA-1 independently recomputed: `d758d6f3a622fb0f4254d80c7e7cfbdad5eb56b0`
- SHA-256: `0dced2ebf0ce1a153db7cdacd1be6d519420a88d32806c5cbad54a7a69a32ba3`
- Envelope validated against the current private bridge discovery v1 JSON schema with format checking: PASS.
- Conflict input is the exact original bytes plus one newline; JSON identity/revision unchanged.

## Commands actually executed

Working directory: `/workspace/scratch/afa4243f91ef/harmony-tracker-pr361`

```sh
node scripts/tracker-bridge-poc-receiver.cjs ../pr361-proof/envelope.raw.json > ../pr361-proof/original-first.json
node scripts/tracker-bridge-poc-receiver.cjs ../pr361-proof/envelope.raw.json > ../pr361-proof/original-replay.json
node --test --test-concurrency=1 test/trackerBridgeReceiver.test.js test/trackerWorkspaceInbox.test.js
node --test --test-concurrency=1 test/trackerBridgePocReceiver.test.js test/trackerBridgeReceiver.test.js test/trackerWorkspaceInbox.test.js
node --require ../pr361-proof/network-guard.cjs scripts/tracker-bridge-poc-receiver.cjs ../pr361-proof/envelope.raw.json ../pr361-proof/envelope.raw.json > ../pr361-proof/ack-replay-proof.json
node --require ../pr361-proof/network-guard.cjs scripts/tracker-bridge-poc-receiver.cjs ../pr361-proof/envelope.raw.json ../pr361-proof/envelope.tampered.json ../pr361-proof/envelope.raw.json > ../pr361-proof/ack-conflict-proof.json
node ../pr361-proof/verify-proof.cjs
```

The preload guard rejects Discord/network module loading and external fetch. Proof commands exited 0 (replay) and 1 (expected conflict). Independent verifier checked signatures, PEM fingerprints, hash/identity/revision bindings, replay equality, cleanup, altered-receipt failure and wrong-key failure. Neither the guard nor verifier contains credentials or makes network requests. The complete independent verification assertions are also covered in the committed regression tests.

Focused pre-fix existing tests: **9 passed, 0 failed, 0 skipped**. Focused post-fix tests: **21 passed, 0 failed, 0 skipped** (12 added harness tests plus 9 existing receiver/inbox tests). No full-suite result is claimed for this isolated harness change.

## Actual replay-session output

```json
{
  "attempts": [
    {
      "envelope_sha256": "0dced2ebf0ce1a153db7cdacd1be6d519420a88d32806c5cbad54a7a69a32ba3",
      "discovery_id": "poc-unattended-20261202-001",
      "revision": 1,
      "result": "accepted",
      "receipt_id": "poc-1f7cd70f-4df6-4821-813b-5d666d2acbb3"
    },
    {
      "envelope_sha256": "0dced2ebf0ce1a153db7cdacd1be6d519420a88d32806c5cbad54a7a69a32ba3",
      "discovery_id": "poc-unattended-20261202-001",
      "revision": 1,
      "result": "replayed",
      "receipt_id": "poc-1f7cd70f-4df6-4821-813b-5d666d2acbb3"
    }
  ],
  "proofs": [
    {
      "receipt": {
        "schema_version": "1.0",
        "record_type": "harmony_receipt",
        "receipt_id": "poc-1f7cd70f-4df6-4821-813b-5d666d2acbb3",
        "discovery_id": "poc-unattended-20261202-001",
        "revision": 1,
        "envelope_sha256": "0dced2ebf0ce1a153db7cdacd1be6d519420a88d32806c5cbad54a7a69a32ba3",
        "environment": "poc",
        "outcome": "poc_accepted",
        "processed_at": "2026-12-03T04:56:30.152Z",
        "radar_reference": null,
        "calendar_published": false,
        "retryable": false,
        "error_code": null,
        "signature": {
          "algorithm": "Ed25519",
          "key_id": "poc-10e474c2caded6d9a23bce48ced81806",
          "value_base64url": "gZtLJxcTRZTBmp7ldgI9-kfV4CMPTEMFfnoIGZL5gq4xWoYefDEnAqeHtfUZXvI9epGDnEL_bBQaHHOf5bStCw"
        }
      },
      "signature_ed25519_base64": "gZtLJxcTRZTBmp7ldgI9+kfV4CMPTEMFfnoIGZL5gq4xWoYefDEnAqeHtfUZXvI9epGDnEL/bBQaHHOf5bStCw==",
      "public_key_pem": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA+d1tRhQRS/Yw7E2YZfY1mUj417xa72ryItivkyG5dhA=\n-----END PUBLIC KEY-----\n",
      "public_key_sha256": "10e474c2caded6d9a23bce48ced81806fc9c89bd8aabc11e14c50e4d84011059"
    },
    {
      "receipt": {
        "schema_version": "1.0",
        "record_type": "harmony_receipt",
        "receipt_id": "poc-1f7cd70f-4df6-4821-813b-5d666d2acbb3",
        "discovery_id": "poc-unattended-20261202-001",
        "revision": 1,
        "envelope_sha256": "0dced2ebf0ce1a153db7cdacd1be6d519420a88d32806c5cbad54a7a69a32ba3",
        "environment": "poc",
        "outcome": "poc_accepted",
        "processed_at": "2026-12-03T04:56:30.152Z",
        "radar_reference": null,
        "calendar_published": false,
        "retryable": false,
        "error_code": null,
        "signature": {
          "algorithm": "Ed25519",
          "key_id": "poc-10e474c2caded6d9a23bce48ced81806",
          "value_base64url": "gZtLJxcTRZTBmp7ldgI9-kfV4CMPTEMFfnoIGZL5gq4xWoYefDEnAqeHtfUZXvI9epGDnEL_bBQaHHOf5bStCw"
        }
      },
      "signature_ed25519_base64": "gZtLJxcTRZTBmp7ldgI9+kfV4CMPTEMFfnoIGZL5gq4xWoYefDEnAqeHtfUZXvI9epGDnEL/bBQaHHOf5bStCw==",
      "public_key_pem": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA+d1tRhQRS/Yw7E2YZfY1mUj417xa72ryItivkyG5dhA=\n-----END PUBLIC KEY-----\n",
      "public_key_sha256": "10e474c2caded6d9a23bce48ced81806fc9c89bd8aabc11e14c50e4d84011059"
    }
  ],
  "audit": {
    "database_path": "/tmp/harmony-tracker-poc-6tpXr0/poc.sqlite",
    "fresh_database": true,
    "sqlite_database_path": "/tmp/harmony-tracker-poc-6tpXr0/poc.sqlite",
    "scheduled_events_before": 0,
    "logical_receipts": 1,
    "scheduled_events_after": 0,
    "workspace_imports": 0,
    "radar_discoveries": 0,
    "discord_modules_loaded": false,
    "database_removed": true
  }
}
```

## Actual conflict-session attempts and isolation audit

```json
{
  "attempts": [
    {
      "envelope_sha256": "0dced2ebf0ce1a153db7cdacd1be6d519420a88d32806c5cbad54a7a69a32ba3",
      "discovery_id": "poc-unattended-20261202-001",
      "revision": 1,
      "result": "accepted",
      "receipt_id": "poc-73c05fef-9b90-4eb5-a543-cfd3849ed0cf"
    },
    {
      "envelope_sha256": "039bc3da51352240870776254e12895ac95a72d47238828600e08e66b89e5167",
      "discovery_id": "poc-unattended-20261202-001",
      "revision": 1,
      "result": "rejected",
      "error": "POC conflict: same identity/revision has different exact bytes."
    },
    {
      "envelope_sha256": "0dced2ebf0ce1a153db7cdacd1be6d519420a88d32806c5cbad54a7a69a32ba3",
      "discovery_id": "poc-unattended-20261202-001",
      "revision": 1,
      "result": "replayed",
      "receipt_id": "poc-73c05fef-9b90-4eb5-a543-cfd3849ed0cf"
    }
  ],
  "audit": {
    "database_path": "/tmp/harmony-tracker-poc-SvKpdH/poc.sqlite",
    "fresh_database": true,
    "sqlite_database_path": "/tmp/harmony-tracker-poc-SvKpdH/poc.sqlite",
    "scheduled_events_before": 0,
    "logical_receipts": 1,
    "scheduled_events_after": 0,
    "workspace_imports": 0,
    "radar_discoveries": 0,
    "discord_modules_loaded": false,
    "database_removed": true
  }
}
```

## Independent verification output

```json
{
  "raw_bytes": 1913,
  "envelope_sha256": "0dced2ebf0ce1a153db7cdacd1be6d519420a88d32806c5cbad54a7a69a32ba3",
  "reports": [
    {
      "file": "ack-replay-proof.json",
      "signature_verified": true,
      "fingerprint_verified": true,
      "receipt_tamper_rejected": true,
      "wrong_key_rejected": true,
      "replay_byte_identical": true,
      "logical_receipts": 1,
      "attempts": [
        "accepted",
        "replayed"
      ]
    },
    {
      "file": "ack-conflict-proof.json",
      "signature_verified": true,
      "fingerprint_verified": true,
      "receipt_tamper_rejected": true,
      "wrong_key_rejected": true,
      "replay_byte_identical": true,
      "logical_receipts": 1,
      "attempts": [
        "accepted",
        "rejected",
        "replayed"
      ]
    }
  ]
}
```

Only public ephemeral verification data is included here. No private signing key was persisted, printed or committed. No acknowledgment was uploaded to the bridge, and no production Imported/Matched status is asserted. No merge, deployment, Railway change or production write occurred.
