# Radar → visual Event Tracker → existing Stray Kids Calendar

Review-only implementation. No production activation/deployment/configuration was performed.

## Actual starting architecture

- Harmony main already discovers JYPE, Sony Japan and official YouTube announcements, stores source observations, correlates discovery identity, extracts multilingual timing and checks Eastern-day inbox eligibility. Discord was its normal review surface.
- The visual tracker was a React/Vite Firebase app using the existing named Firestore database. It had client editing, manual JSON import/export and Approved-for-Hub state, but no server-side Harmony connection. Its required datetime/timezone and `Date.now()` fallback could not safely represent partial/date-only imports.
- The private GitHub bridge's v1 transport feeds the Harmony Owner Event Workspace and intentionally retains a second Discord approval gate. That production receiver must not start publishing legacy records simply because this website integration exists.
- Existing Harmony destination keys mean `stay` → configured target guild / `stray_kids`; `harmony` → source guild / `community`. Labels did not make that distinction sufficiently clear.

## New path and reused infrastructure

`Radar observation → bounded, persistently rotating authenticated HTTPS import → events collection / Needs Review → verified website owner action → authenticated Harmony endpoint → existing publishTracker/publishOwnerEntry → existing Stray Kids monthly calendar publication → signed actual result`.

Reuse: discovery/correlation/source adapters, #363 timing parser/Eastern conversion, past eligibility, persistent SQLite replay storage, native Tracker calendar-event links/atomic publication, calendar matching/updates/cancellation protections, receiver Ed25519 key and the website's existing Firebase sign-in/database/design.

The old GitHub outbox/receiver is untouched. Its envelopes still require the old final owner gate. New website approvals have a separate `visual-tracker/1` REST contract and `web-` identity namespace; they cannot be inferred from a GitHub commit or legacy import acknowledgment. Contract registry: the private event-bridge repository's `docs/VISUAL-TRACKER-V1.md` and `schemas/visual-tracker-v1.schema.json`.

## Schema/field mapping

| Radar/source | Existing tracker field or preserved enrichment |
| --- | --- |
| Discovery ID + source hash | Server-owned `integration.discoveryId`, source revision/hash; private immutable revision ledger |
| Original title | `title` (bounded display); full proposed title retained in source proposal/evidence |
| Category/explicit schedule subject | Existing event type plus neutral Other / Informational or Scheduled Event |
| Members | `integration.proposal.members`; never invent a member |
| Single unambiguous actual event start | `originalDateTime`; YYYY-MM-DD for date-only, optional THH:mm |
| Explicit applicable timezone | `originalTimeZone`; unknown stays blank |
| Confirmed instant | `utcTimestampMs`, with DST-aware Eastern display; unknown/date-only/fold/gap = 0, never fake midnight/current time |
| Official publisher + original item URL | `sourceName`, `sourceUrl`, full evidence retained |
| Source publication | `sourcePublishedDate`; never becomes event timing |
| Primary official YouTube item | Viewing platform/link; other platforms remain unconfirmed when not established |
| Schedule/replay/cancellation evidence | Proposed status, informational timing candidates and evidence |
| Verification/watch-party suitability | Needs Verification until evidence/owner establishes it; no invented viewing restrictions or suitability |
| Existing calendar relationship | Server-origin calendar link/hash and existing title/date/time preview |

Missing timing/source information does not block storing or editing a discovery. Calendar approval requires a valid source/date, an appropriate scheduled event and an unambiguous time+zone if timed. Date-only approval stays date-only. Fields needing calendar validation produce a safe inline error.

Existing Firestore project/database config and original records are not migrated or replaced. New optional `integration` fields are server-managed. Private `trackerIntegrationAliases` and `trackerIntegrationRevisions` retain identity/raw-byte hashes. Rules deny browser writes to imported records, integration metadata and ledgers. Imported deletion becomes Ignore. Original manual records retain their existing paths and attribution.

## Review and status behavior

- Import: Needs Review; no calendar action.
- Save to Tracker Only: non-publication decision, including partial items.
- Needs More Information / Ignore: no calendar action; Ignore survives later sources/revisions.
- Approve for Calendar: one verified owner action; no second Harmony approval is required for this REST path.
- Delivery: Pending Delivery → Published to Calendar only after the pinned Harmony key verifies the receipt and Harmony confirms the existing calendar publication routine completed.
- If SQLite is committed but Discord refresh fails: Delivered to Harmony, calendar display pending. Retry reuses the same event and immutable approved bytes.
- Network/invalid receipt: Delivery Failed; pending immutable request remains retryable.
- Source or existing-calendar changes: owner fields/decisions are retained, new source proposal is displayed separately, and previous calendar approvals require updated owner review. They are not overwritten automatically.
- Canceled proposal: no automatic deletion/cancellation. Owner explicitly chooses calendar cancellation or retention; same calendar event ID is used.

Only the configured verified Firebase owner UID is accepted by the new publication API, mapped to a configured Discord actor whose existing Harmony/target authorization is checked again. Ordinary verified members cannot publish by editing a Firestore `reviewState`. The configured website owner can review member-origin records without changing their original attribution.

## Identity, duplicates and recovery

- Existing Radar correlation produces one transport identity with multiple source evidence links.
- Exact original-item URLs and unambiguous official primary YouTube item identities match imported/manual tracker records; generic publisher homepages never establish event identity. Ambiguous URL matches stay separate.
- Same ID/revision/different raw bytes is rejected. Immutable per-revision Firestore hashes and Harmony's persistent native ledger survive restarts.
- Owner edits do not rewrite upstream evidence. Source updates preserve owner fields and show a separate proposal.
- Known Radar/native Tracker calendar links are reused. Existing exact canonical source/title/date/time relationships can be linked; the owner sees the existing calendar preview. The same event ID is updated after approval.
- Potential duplicates with identical title/date/time but unverified differing source identity are blocked rather than fuzzily merged or duplicated. These ambiguous cases require owner verification of the original source/calendar relationship; there is no broad fuzzy merger.
- Native calendar publication and inbox completion are atomic. If a response/signing/refresh step is interrupted, retry recovers the durable same event. Signed final acknowledgments are cached and replayed unchanged.

## Server and configuration (NOT applied)

The tracker needs its Node server (`npm start`, or `npm run dev` with Vite middleware), not a static-only Vite deployment. `Dockerfile` is provided, not deployed. Node 24+; `npm ci` uses the repository `.npmrc` because original main's npm dependencies already have an esbuild/Vite peer-resolution conflict. `bun.lock` remains unchanged; the new npm lock records the tested server/test dependencies.

Server-only tracker variables: `TRACKER_HARMONY_ENABLED=false` initially; HTTPS Harmony origin, a new dedicated 32+ character integration secret, the verified owner UID, exact public website origin, the verified `TRACKER_CALENDAR_CHANNEL_ID`, independently pinned receiver public PEM/fingerprint. Use existing Google Application Default Credentials with reviewed minimal Firebase Auth token-check and named-database access. Never create a replacement database. Never put these secrets in VITE variables/browser code.

Harmony variables (all new features disabled initially):

- `HARMONY_VISUAL_TRACKER_ENABLED=false`
- `HARMONY_VISUAL_TRACKER_SECRET` (dedicated; never reuse Welcome Pass/GitHub credentials)
- `HARMONY_VISUAL_TRACKER_IMPORT_URL=https://<tracker>/api/harmony/discoveries`
- `HARMONY_VISUAL_TRACKER_OWNER_UID`
- `HARMONY_VISUAL_TRACKER_OWNER_DISCORD_ID`
- `HARMONY_VISUAL_TRACKER_CALENDAR_CHANNEL_ID` (must equal existing saved Stray Kids channel)
- Reuse existing `HARMONY_TRACKER_CONTEXT_GUILD_ID` and receiver signing PEM.

No credentials have been created, fetched, rotated or configured by this change.

## Destination verification and staged rollout — Q authorization required

**The live Stray Kids channel ID is not confirmed by this implementation task.** Railway's read-only log query returned `RailQL is not enabled for this account`; no current SQLite/Discord inspection path was available. Synthetic test channel IDs are not production evidence. No label is treated as proof of destination.

After code review and separately authorized deployment:

1. Keep publication and notification cutover disabled. Configure dedicated server-to-server credentials/owner identity/ADC in the existing services. Review and deploy the backward-compatible security rules, not a database migration.
2. Harmony's separate `HARMONY_VISUAL_TRACKER_PREFLIGHT_ENABLED=true` permits an authenticated **read-only** POST `/tracker-calendar/destination` while publication stays disabled, even before a channel pin is supplied. It reads the existing configured target guild, `stray_kids_channel_id`, actual Discord channel and actor permissions; no events/messages are written. When that preflight flag is enabled, Harmony also emits a safe `[visual-tracker-preflight]` startup diagnostic with the actual IDs/names, public signing fingerprint and `writes:false`. An operator can read that result without asking Kris to use a production shell.
3. Q/owner verifies the returned actual channel is the existing Stray Kids Calendar in Youtiful STAY, then pins that exact channel ID. Publication fails closed if current saved configuration differs. Intended label: **Stray Kids Calendar — Youtiful STAY Discord**. Nothing creates a replacement calendar or rewrites existing calendar settings/message references.
4. Enable mirror mode first. Use only a legitimate owner-reviewed event for the later live test, not a synthetic production event. Confirm import, one website approval, real signed acknowledgment and the correct existing calendar message.
5. Only after that proof and explicit owner authorization set `HARMONY_VISUAL_TRACKER_MODE=tracker-only` and `HARMONY_VISUAL_TRACKER_CUTOVER_VERIFIED=true`. Routine cards are suppressed only for current acknowledged imports; failures retain Discord fallback and `/harmony-radar status`/safe logs. Existing cards are not mass-deleted.
6. Roll back notification routing by restoring mirror mode; disable the new flags to restore the old workflow. Do not disable the independent production GitHub bridge.

No live deployment, calendar/destination changes, role/message actions, bridge activation or notification cutover were performed.

## Validation

Tests use temporary SQLite, fake Discord targets, actual local HTTP requests and a local Firestore emulator. Production adapters are exercised against the emulator; Fast unit HTTP tests inject authentication; the combined emulator run additionally exercises the actual Firebase token-verification SDK and Firestore adapter. Production ADC/owner identity/live connectivity remain rollout checks. The normal UI build and TypeScript lint are tested; assets, colors/layout CSS and Firebase config are unchanged.

See PR reports for exact commands, counts, full Harmony clean-main comparison and remaining existing baseline failures. A local synthetic end-to-end pass is not a claim of production activation or a confirmed live calendar ID.

`environment` is bound in import/approval/receipt records. Normal deployment defaults to production; isolated tests use test with a separate generated key. Receipts must match the configured environment and independently pinned channel ID as well as key. Source excerpts/timing candidates are bounded for transport; complete source observations remain unchanged in Harmony.

Previously imported items receive authoritative past/inactive disposition during bounded synchronization; Tracker moves them out of its active view without deleting provenance or calendar history. Website-origin publication ledger rows are excluded from the legacy second-approval queue. A producer cannot set that reserved publication authority through the GitHub outbox.


## Executed validation — final implementation

- Harmony focused: 231 passed, 0 failed, 0 skipped.
- Tracker `npm test`: 19 passed, 0 failed, 0 skipped.
- Combined local Firestore/Auth emulators and Harmony HTTP test: 18 passed, 0 failed, 0 skipped (13 Harmony integration tests plus 5 Firestore tests). This exercised real Firebase SDK token verification, the production Firestore adapter, actual local HTTP, temporary SQLite and fake Discord calendar targets. No live resources were used.
- Tracker `npm run lint`: PASS (TypeScript); `npm run build`: PASS. Original main also passes both under the same installed dependency versions; existing Vite configuration/bundle-size warnings remain.
- Full Harmony sequential run: 1,374 tests, 1,365 passed, 9 failed, 0 skipped. Clean main: 1,361 tests, 1,352 passed, the same 9 failures, 0 skipped. No newly introduced failures. Full suite is not green.
- Diff whitespace checks: PASS. Contract JSON Schema Draft 2020-12 structural validation: PASS.

Exact focused command (Harmony working copy):

```sh
TRACKER_TEST_SOURCE_DIR=/workspace/scratch/afa4243f91ef/tracker-radar-integration node --test --test-concurrency=1 test/visualTracker.test.js test/radarActionableTiming.test.js test/radarTimingReview.test.js test/radarInboxEligibility.test.js test/radarChannelPresentation.test.js test/trackerWorkspaceInbox.test.js test/trackerBridgeReceiver.test.js test/trackerBridgePocReceiver.test.js test/trackerBridgePreflight.test.js
```

Exact full command: `TRACKER_TEST_SOURCE_DIR=/workspace/scratch/afa4243f91ef/tracker-radar-integration node --test --test-concurrency=1`. Baseline ran `node --test --test-concurrency=1` in unchanged main.

Exact combined emulator command (Tracker working copy):

```sh
TRACKER_TEST_SOURCE_DIR=/workspace/scratch/afa4243f91ef/tracker-radar-integration npx firebase emulators:exec --project demo-youtiful-tracker --only firestore,auth --config firebase.test.json "node --test test/firestore-emulator.mjs /workspace/scratch/afa4243f91ef/harmony-visual-tracker/test/visualTracker.test.js"
```

`TRACKER_TEST_SOURCE_DIR` points only to the sibling checkout for cross-repository tests, not a deployed service. Without that checkout the cross-repository case is explicitly skipped; all reported runs supplied it and had zero skipped tests.

The unchanged baseline failures:

- Ignore refreshes existing Schedule Manager references without changing their panel type
- Owner Event Workspace persistence columns migrate independently of Schedule Manager panels
- dismissal and approval remove only resolved candidates from the visibly refreshed pending count
- manager panels stay scoped to their calendar
- manager setup and startup refresh clear stale Owner Calendar embeds without replacing panels or publications
- owner-corrected handoff reaches existing target Schedule Manager inbox without publication
- production-sized YouTube description renders a bounded preview and approves through the real inbox path
- reclassification of unchanged observations preserves discovery identity and Ignore/Watching/Resolved relationships
- startup refresh updates only already-configured manager panels
