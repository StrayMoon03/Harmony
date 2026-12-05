# Harmony / Visual Event Tracker — rollout preparation for Q

Status: **isolated controlled test PASS; live rollout BLOCKED on destination and
production authentication/hosting verification**. No merge, deployment, restart,
production configuration, event publication or integration activation is authorized
by this preparation. Existing automation and GitHub receiver remain untouched.

## Exact reviewed sources

| Component | Revision |
| --- | --- |
| Harmony current main and running service | `aa7a0b210e13cebbd0c3531a1a0f003a3d457a74` |
| Tracker PR #1 after production-asset correction | `efbdc6cab646a2ddbd7262c1a7d6928bf2e8c9a1` |
| Bridge PR #1, unchanged | `5c90adbe7a7ba7617320e3585a0c522bc68801cd` |

Harmony's review branch adds only this runbook and explicit opt-in test/read-only
diagnostic scripts; it does not change application startup or publication code.
Tracker's existing PR branch adds Vite-managed imports for five existing image
references. Before correction, its production bundle retained `/src/assets/...`
URLs but emitted none of those images. After correction all three original JPEG
files are emitted with identical bytes and served successfully by `npm start`.
Layout, image artwork, Firebase target and authentication behavior are unchanged.

## Production evidence (read-only inspection, December 5, 2026)

Railway project `easygoing-connection`:
`7ec98005-d8dc-415e-aff5-751fe2e53fbc`, production environment
`a6f3868f-4cd8-4a19-80ab-5a8c98eece06`, Harmony service
`21baf7c5-f2ae-4a20-bf91-d5285a1f0c68`.

- Existing public origin: `https://harmony-production-09a5.up.railway.app`;
  `/health` returns 200 with `ok:true`.
- Railway reports SUCCESS for deployment `bd4177af-0c50-45e1-855f-b889f73d90ec`,
  commit `aa7a0b2...`, created December 5 at 01:48:41 Eastern and successful at
  01:49:00 Eastern. The repository's existing main-branch deployment occurred
  after the previous merge. This preparation did not initiate that deployment.
- Existing SQLite volume `harmony-volume` is mounted at `/app/data`.
- New `HARMONY_VISUAL_TRACKER_*` names are absent from Railway's variable
  inventory. Existing code therefore defaults the new integration/preflight and
  notification cutover OFF. A harmless POST to the read-only destination route
  returns 503 `integration_disabled`.
- The legacy GitHub bridge is enabled according to the current startup log;
  its existing token/key/context variable names are present. Do not disable or
  repurpose it for the new REST path. Variable values are redacted by OAuth.
- Public signing key from the bridge's `docs/harmony-receiver-public-key.pem`
  is Ed25519. Its SHA-256 matches the production startup diagnostic:
  `338e9d07187ef594729b053a4797890c5ce7ba6981418273e3dbe5120bad8b90`.
- Existing Event Watch task `6b0d9c73fef48191a03370b01177cbc0` is still enabled
  on its existing hourly schedule. No task, Page or outbox was edited.

## Calendar destination — exact remaining verification

**Live calendar publication channel ID is NOT verified.** The startup log shows
a manager/control channel `1554747061252005938` in guild `1516896083358253338`.
That is not evidence of `calendar_settings.stray_kids_channel_id` and MUST NOT
be used as the calendar pin. Source code labels, mock test IDs and owner channel
names also cannot establish the saved production destination.

Actual code path: `ownerCalendarService.destinations(context)` selects
`radar_settings.calendar_guild_id` with type `stray_kids`;
`visualTrackerService.destination` checks its saved `stray_kids_channel_id`
against the independently configured channel pin. Approval calls existing
`publishTracker` / `publishOwnerEntry`; `publishMonthlyCalendar` reads the same
saved channel and reuses `calendar_publications` message IDs. No new calendar or
manager is created. Repeated publication updates the same native event identity.

Connected Railway tools expose inventory/logs but not a production SQLite shell.
The Discord browser has no signed-in session. The read-only production endpoint
cannot supply IDs while its preflight flag is off; changing that flag is outside
this authorization. A calendar message/channel link has been requested from the
owner, without asking for a password/token. A supplied link must still be checked
against the actual saved settings and Discord channel before activation.

Prepared `scripts/tracker-destination-readonly.cjs` opens an EXISTING database with
`DatabaseSync(...,{readOnly:true})` and `query_only=ON`, performs no migration, and
does not start Harmony. It reads the existing context from the runtime environment
or an explicit argument. Optional `--discord` uses only a GET of the saved channel
with the existing runtime bot token, verifies guild/type/ID, and prints no secret.
It works without enabling visual-tracker flags. In an authorized existing runtime
shell, an operator can run the reviewed script (without deploying it) against:

```sh
node tracker-destination-readonly.cjs --db /app/data/harmony.sqlite --discord
```

This has NOT been run against production: no runtime shell is exposed here. Do
not substitute a local database or use setup-calendar to manufacture a result.
The script's local read-only behavior is covered in the controlled rehearsal.
The final authenticated integration preflight must also verify the configured
owner's existing permissions before any later real publication.

## Hosting and existing data

- Firebase/GitHub Tracker uses the existing Firebase project
  `gen-lang-client-0380195126` and EXACT named Firestore database
  `ai-studio-4473ad90-46db-4f40-8759-c10b5afc759e`. Both client and server read the
  repository's configuration. Never use `(default)` or the Welcome Pass database.
- Current Firebase app is React/Vite; PR #1 supplies Node 24+, Express,
  `npm start` and a Dockerfile serving both built frontend and `/api` on one
  origin. Static-only hosting cannot run this server.
- No Tracker Node service exists in the inspected Harmony Railway environment
  (only Harmony and public countdowns). An existing Cloud Run service/ADC for this
  app has not been verified. Prefer reusing a verified existing Node-capable host;
  otherwise, after authorization, use a separate Tracker service in the same
  Railway project, with no Harmony volume sharing and no replacement database.
- A separate published ChatGPT Site is confirmed at
  `https://youtiful-stay-events.moonchick.chatgpt.site`, project
  `appgprj_6b0cc1af022881918ee762e966d6d4a0`, version 1/source
  `850bb8c18e2e0c8ff43cb912b2fef2c9a766be15`. This is not evidence that the
  Firebase/GitHub Node app is hosted there; no mapping/Node backend was verified.
  Its access settings, source, publication and schedules were not changed.
  Do not point Radar imports at that URL or replace the Site without verifying
  the actual hosting relationship and obtaining authorization.

## Configuration plan — NOT applied, secrets intentionally omitted

Keep all preparation flags false until a separately authorized staged rollout.

| Server | Variable | Prepared requirement |
| --- | --- | --- |
| Harmony | `HARMONY_VISUAL_TRACKER_ENABLED` | `false` initially |
| Harmony | `HARMONY_VISUAL_TRACKER_PREFLIGHT_ENABLED` | `false` now; separately authorized read-only stage only |
| Harmony | `HARMONY_VISUAL_TRACKER_ENVIRONMENT` | `production`; `test` only in isolated harness |
| Harmony | `HARMONY_VISUAL_TRACKER_MODE` | `mirror`; preserves Discord notifications |
| Harmony | `HARMONY_VISUAL_TRACKER_CUTOVER_VERIFIED` | `false`; no cutover during first live proof |
| Harmony | `HARMONY_VISUAL_TRACKER_IMPORT_URL` | Verified Node Tracker origin + `/api/harmony/discoveries` |
| Harmony | `HARMONY_VISUAL_TRACKER_SECRET` | New dedicated server-only random secret, at least 32 characters |
| Harmony | `HARMONY_TRACKER_CONTEXT_GUILD_ID` | Reuse existing runtime value; do not infer it from a manager log |
| Harmony | `HARMONY_VISUAL_TRACKER_OWNER_UID` | Existing Google/Firebase owner's verified UID, still unverified |
| Harmony | `HARMONY_VISUAL_TRACKER_OWNER_DISCORD_ID` | Existing authorized owner/admin actor, still unverified |
| Harmony | `HARMONY_VISUAL_TRACKER_CALENDAR_CHANNEL_ID` | Exact saved/live-verified channel pin, pending |
| Harmony | `HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM` | Reuse existing key; do not rotate or expose it |
| Tracker | `TRACKER_HARMONY_ENABLED` | `false` initially |
| Tracker | `TRACKER_HARMONY_ENVIRONMENT` | Matches Harmony |
| Tracker | `TRACKER_HARMONY_URL` | `https://harmony-production-09a5.up.railway.app` |
| Tracker | `TRACKER_HARMONY_SECRET` | Same dedicated secret as visual Harmony transport; never legacy outbox token |
| Tracker | `TRACKER_OWNER_UID` | Exact same verified Firebase UID as Harmony |
| Tracker | `TRACKER_CALENDAR_CHANNEL_ID` | Same independently verified calendar pin |
| Tracker | `TRACKER_PUBLIC_ORIGIN` | Exact frontend origin served with the Node API; same-origin checks remain enabled |
| Tracker | `HARMONY_RECEIVER_PUBLIC_KEY_PEM` | Verified public PEM from the existing bridge repository |
| Tracker | `HARMONY_RECEIVER_FINGERPRINT` | Production-matching public fingerprint above |
| Tracker | `PORT` | Host-assigned port; default 3000 |
| Tracker | Google Application Default Credentials | Existing workload identity/attached identity if available; otherwise reviewed secure ADC credential file, never browser/VITE variables |

ADC must support server-side transactions in the existing named Firestore DB and
Firebase Auth's revoked-token/user check. Exact production identity/IAM has not
been inspected. Review minimum permissions and authorized Google sign-in domains
for the final host; never grant broad new privileges speculatively. The Node
server checks Firebase token revocation, verified email and exact owner UID.
Neither a browser `Approved` field nor a GitHub envelope grants publication.

Harmony exposes authenticated POST `/tracker-calendar/approve` and read-only
POST `/tracker-calendar/destination`. Tracker exposes authenticated POST
`/api/harmony/discoveries` and same-origin owner POST
`/api/tracker/events/:id/action` and `/edit`. HMAC binds exact bytes, method,
path and timestamp. Ed25519 receipts additionally bind environment, immutable
approval hash/revision, destination and actual calendar result. A transport/import
acknowledgment is never reported as calendar publication.

## Executed controlled test

**32 passed, 0 failed, 0 skipped.** Real local Firebase Auth and Firestore
emulators, real local HTTP requests, production Firestore adapter and actual
Firebase token verification, temporary SQLite and fake Discord channels only.
The harness refuses non-loopback emulator endpoints. No production credentials
are loaded. The real EventCard is rendered with its owner-API module stubbed so
rendering cannot initialize or contact production Firebase.

Retained official Sony listening-party excerpt `588379` is replayed at a fixed
November 20 clock. It reaches Needs Review with its November 24 date and unknown
time preserved. This is historical fixture replay, not a new live announcement.
Subsequent rescheduling/cancellation dates are explicitly synthetic owner edits,
not fabricated changes attributed to Sony.

Verified through the same HTTP/Auth/Firestore/SQLite path:

1. Actual Radar poll imports the source, without publication.
2. Actual Tracker card renders Needs Review and unknown-time/date-only text.
3. One owner approval issues exactly one Harmony request and one publisher call;
   the genuine pinned signed receipt establishes Published. No second inbox gate.
4. Replayed import and repeated approval cause no additional request/event.
5. Rescheduling updates the same event. A lost response after commit produces
   Delivery Failed; immutable retry recovers the same signed result/event.
6. Canceled status alone cannot approve; explicit cancellation retains the same
   event ID and marks the event canceled.
7. Actual Radar Discord card delivery still works; unverified cutover cannot
   suppress notifications.
8. Actual frontend formatter displays 20:00 KST as 06:00 EST in winter and
   07:00 EDT in summer; a date-only event retains no invented time.
9. Standalone destination diagnostic opens SQLite read-only and changes no records.

Other fresh checks: focused Harmony compatibility **262/0/0**; Tracker unit
**19/0/0**; TypeScript and production build PASS; original image byte preservation
PASS. Local `npm start` serves `/` and all three built images with HTTP 200, while
disabled import responds 503. Existing Vite bundle-size warnings remain.
No Harmony application code changed; the full 1,405-test suite was not rerun for
these opt-in scripts/docs. The previous merge verification's same nine baseline
failures remain documented; no claim of a newly green full suite is made.

Run from the reviewed Tracker checkout with `HARMONY_DIR` set to the reviewed
Harmony branch, and `TRACKER_TEST_SOURCE_DIR` set to that Tracker checkout:

```sh
npx firebase emulators:exec --project demo-youtiful-tracker \
  --only firestore,auth --config firebase.test.json \
  "node --test --test-reporter=tap --test-concurrency=1 $HARMONY_DIR/scripts/test-tracker-rollout.cjs test/firestore-emulator.mjs $HARMONY_DIR/test/visualTracker.test.js"
```

## Minimum owner input and later authorization

Now: provide a link from the EXISTING Stray Kids Calendar channel. It is not a
secret. No password, Discord bot token, Firebase key or private PEM is requested
in chat. If a different deployed Firebase Tracker URL already exists, provide
that link too; no Cloud Run URL has been found in the available configuration.

Operators still need read-only runtime access to reconcile that link with saved
settings. The owner should not have to run database commands or invent IDs.
After Q review, owner sign-in/identity confirmation can be used by the authorized
operator to obtain the existing Firebase UID/Discord actor; do not choose an
account merely because it has a similar display name.

## Recommended later sequence — requires separate authorization

1. Q reviews these branches and the three compatible components. Resolve live
   saved destination, owner identity and actual frontend/Node hosting mapping.
2. Obtain explicit deployment/configuration authorization. Check automatic
   main-branch deployment hooks BEFORE any companion merge: a merge may itself
   deploy, as already observed for Harmony. No additional merges are done now.
3. Reuse the existing Firebase project/database/sign-in and Harmony service.
   Deploy reviewed Tracker Node code and rules with integration/cutover OFF;
   configure server credentials only through the authorized secret mechanism.
   Do not interrupt the separate Event Watch task, Page, Site or GitHub bridge.
4. Use the read-only diagnostic or separately enabled authenticated preflight to
   verify the actual saved channel, bot/owner access and public signing key. Pin
   the returned destination on both servers. No calendar publication is required.
5. With separate live-test authorization, enable BOTH servers in mirror mode.
   Choose one legitimate future event; confirm Needs Review and explicit owner
   approval, one existing calendar event/message update and genuine signed receipt.
   Do not publish a synthetic production event. Keep Discord notifications on.
6. Observe safe retries/deduplication and daily operation. Notification cutover
   remains a separate owner decision after live proof. Restore mirror mode for
   routing rollback; do not delete calendar entries/history or disable the legacy
   GitHub receiver or hourly automation.

STOP FOR Q REVIEW. No live changes were made during this preparation.
