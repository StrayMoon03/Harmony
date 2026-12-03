# Disabled-receiver startup preflight

This diagnostic verifies the existing Harmony production configuration without an
operator shell. It does not activate the bridge. Q must review the PR before
merging/deploying it. No production verification is claimed by local mock tests.

## Why code is needed

The Railway connector returns variable names with values redacted. RailQL reports
`RailQL is not enabled for this account`; private agent connectors report
`Private MCP servers aren't turned on for your account yet.` There is no live
container exec operation in the available connector. A fork sandbox cannot prove
the live Discord client or persisted workspace association. The dashboard Console
was disconnected; restarting the existing image adds no missing checks. Existing
`/health` only reports process health. GitHub connector access uses a different
credential and cannot validate the token stored in Railway.

## Checks and boundaries

After Discord clientReady, one nonblocking preflight runs only when
`HARMONY_TRACKER_BRIDGE_ENABLED` is exactly `false`. Missing configuration skips
the check; invalid configuration fails it. Nothing changes the environment flag.
The receiver's existing configuration parser validates an Ed25519 private key on
an environment copy; no receiver, poller or import is started by the diagnostic.

The diagnostic checks:

- All four bridge configuration values exist, with the expected repository and
  context guild ID. Secret values are never logged.
- The signing public-key PEM SHA-256 matches the independently pinned fingerprint
  `338e9d07187ef594729b053a4797890c5ce7ba6981418273e3dbe5120bad8b90`.
- Discord's authenticated API identifies guild `1523195553662636072` as Harmony.
- The existing `getOwnerWorkspace` store read provides a saved channel/message;
  that channel belongs to the guild; a forced message fetch identifies Harmony
  as its author and the Owner Event Workspace embed as its content.
- The actual configured token authenticates to private repository ID 1479022383
  (`StrayMoon03/youtiful-stay-event-bridge`).
- Contents read retrieves the existing `docs/harmony-receiver-public-key.pem`
  from main, matching the receiver key, independent fingerprint and Git blob SHA.
- Contents write is exercised by POSTing **those exact already-existing public
  key bytes** to GitHub's Git blobs endpoint. Git content addressing must return
  the same blob SHA. This is a write-permission probe, not a purely read-only
  HTTP operation, but changes no branch, commit, file, envelope, receipt or Tracker
  status. It neither uploads secrets nor manufactures a discovery.

Limits: at most three GitHub requests, each at most 10 seconds, 64 KiB per JSON
response and a 45-second overall diagnostic deadline. Discord requests are reads
only. Timeout cannot block normal startup. No calendar, Tracker inbox or receipt
write API is called. Public `/health` remains unchanged.

The one-shot result is available in process memory and logged as
`[tracker-bridge-preflight]` followed by safe JSON. Checks, stage, known error
codes, HTTP status, guild ID and public fingerprint are allowed. Provider error
bodies, exception strings, private keys, tokens, member data and workspace message
content are excluded. Guild/workspace checks failing early leave later GitHub
checks unverified rather than claiming partial success as PASS.

## Review and verification sequence

1. Q reviews this code and the content-addressed permission probe.
2. Only after separate merge/deployment authorization, deploy with the existing
   receiver flag still false. No new credentials or shell commands are needed.
3. Read the `[tracker-bridge-preflight]` startup JSON from Railway deployment logs.
   Require `status: PASS`, `receiver_enabled: false`, and all eight checks true.
   FAIL/SKIPPED means keep the receiver disabled and investigate the reported
   safe failed stage/reason. A startup log from another deployment is not proof.
4. Preserve the deployed commit and safe result as activation evidence. Only then
   authorize changing the receiver flag to true. This diagnostic never activates
   anything automatically. A later enabled startup reports SKIPPED by design.

No synthetic production event, Discord message edit or calendar publication is
part of this preflight. The existing owner-gated import/publication pipeline and
bounded receiver remain unchanged.
