# Tracker bridge production safety — PR #361

## Owner gate and durable calendar linkage

Importing a ready, verified Tracker envelope only stores a waiting workspace row and its signed **import acknowledgment**. It does not create, update or cancel a calendar event. Neither research state, acknowledgment delivery nor replay can publish.

An explicit authenticated Owner Event Workspace action is required in both the context server and destination server. The existing editor remains editable. A newer Tracker revision preserves the same inbox identity and `calendar_event_id`; its final Save updates that existing event, including exact time/timezone or date-only precision. A missing or already-cancelled linked event is never silently recreated. Stale revisions and concurrently changed calendar events require reopening the editor.

Initial creation uses the existing owner-entry calendar transaction with a stable Tracker/context/revision identity. Inbox completion/linkage is inside that same transaction. Linked updates also save the event and inbox completion in one transaction. A failure before completion rolls back both; a failure after commit reuses the saved relationship even across restarts or altered retry drafts. No asynchronous network operation occurs inside these transactions.

Incoming `event.status=cancelled` **or** `change.kind=cancellation` revisions reopen owner review, including legacy rows initially stored with status=cancelled. The workspace labels them CANCELLED. The editor offers Review Cancellation → Confirm Calendar Cancellation, or Keep Calendar Event. Importing/opening does not cancel anything. Confirmation uses the existing one-off cancellation store behavior and resolves the Tracker revision atomically; history and event ID remain. Acknowledging a cancellation without an existing calendar event creates nothing.

Linked native Discord events, recurrences, end-time/reminder configurations retain the existing Calendar Settings workflow; a simplified Tracker save cannot overwrite those controls. Keep Calendar Event remains safe for such entries. After handling the calendar in Settings, reopen the Tracker item to acknowledge/keep its final calendar state. This phase does not add native-event/recurrence editing or automatic resurrection of cancelled events.

## Persistent replay and acknowledgment storage

Two additive tables are necessary: `tracker_bridge_receipts` keeps immutable per-revision hashes, first processing outcome/time and signed receipt JSON plus delivery state; `tracker_bridge_poll_state` keeps bounded traversal and receipt-retry progress. No existing records/tables are deleted or reset. `tracker_workspace_inbox` remains the sole existing owner queue. The POC ledger is not used in production.

Current and historical known revisions compare SHA-256 of the exact input bytes, across database/process restarts. Identical replay returns the original signed acknowledgment without reopening a resolved row or changing a newer revision. Different bytes conflict, including whitespace-only edits. An older revision for which no immutable hash was ever recorded is rejected rather than falsely acknowledged. A newer revision reopens the same inbox row and preserves calendar linkage.

Inbox processing, immutable hash recording and receipt signing commit together. Signing failure rolls all three back. Receipt delivery can retry independently after commit; it cannot create a second inbox/calendar event. A signed receipt retains its original outcome (`imported`/`matched`) and timestamp on replay.

## Configuration — SUPPORT ONLY, DO NOT ENABLE YET

Default is OFF. All of the following are required before startup will poll:

- `HARMONY_TRACKER_BRIDGE_ENABLED=true` (explicit enable)
- `HARMONY_TRACKER_BRIDGE_REPO=StrayMoon03/youtiful-stay-event-bridge`
- `HARMONY_TRACKER_BRIDGE_TOKEN`: receiver-only GitHub credential scoped to this private repository, Contents read/write only as needed.
- `HARMONY_TRACKER_CONTEXT_GUILD_ID`: existing private Harmony workspace context.
- `HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM`: persistent **receiver-only Ed25519 PKCS#8 private PEM**, in the deployment secret store, never GitHub, tracker/Page content, URLs, client code or logs.

No values were installed and no production key was generated in this implementation. Test keys are generated in memory locally. Missing configuration keeps the receiver off; malformed/wrong-algorithm keys fail closed without logging key contents. Existing three-variable configuration alone no longer enables polling.

During a separately approved setup, generate/store one persistent receiver key securely. Compute its public SPKI PEM and SHA-256 fingerprint through trusted receiver/operator tooling (`signerFromPem(...).publicKey` and `.fingerprint`). Pin that fingerprint independently in the Tracker verifier; never accept a key supplied by an envelope or merely found in producer-writable GitHub files. Startup logs only the public fingerprint. A key rotation must preserve trust in old immutable receipts; do not regenerate stored acknowledgments on replay.

## Bridge return contract

Uses existing `receipts/harmony/<discovery_id>/<revision>.json`, receipt schema version 1.0 and nested Ed25519 signature. The signature covers UTF-8 `JSON.stringify(receipt without signature)` in emitted property order. `signature.key_id` is the SHA-256 fingerprint of the receiver public PEM. Fields bind ID, revision, exact-byte envelope SHA-256, environment=production, outcome and processed time.

These immutable receipts acknowledge **import processing only**, not a live calendar-state subscription. `calendar_published=false` records that receipt processing never published that revision; later owner actions do not rewrite it or cause auto-publication. The persisted inbox/calendar relationship is the authoritative later calendar state. No Radar reference is invented (`radar_reference=null`).

Upload happens only after genuine processing/receipt persistence. Existing identical receipt bytes are accepted as already delivered; different bytes are preserved and reported as a conflict. Failed PUT, lost response or restart leaves the same receipt pending. A later read of the matching file completes delivery without overwriting it. Conflicting envelope bytes never get a new successful receipt. The producer must verify its independently pinned key, signature and exact envelope hash before claiming Imported/Matched.

## Bounded polling and limitations

Normal interval remains five minutes. Every cycle has ceilings of 12 HTTP requests, 20 seconds of work, four envelope reads, two directory visits and two receipt-delivery attempts. Every request has a timeout; response streaming caps raw envelopes at 256 KiB and metadata at 1 MiB. No unbounded recursive repository crawl is performed.

The receiver verifies repository privacy, reads nonrecursive root/envelopes Git trees, then round-robins bounded directory/revision work with persistent continuation. Revision order is numeric. Envelopes are read by immutable blob SHA, with path/ID/revision checked. Failed receipts rotate to avoid starving later acknowledgments. Upload failure does not stop owner review or trigger calendar creation.

Truncated trees, more than 2,000 entries per tree, or oversized responses fail explicitly with a log/result limitation requiring inspection. This is a conservative supported-size limit, not a promise of unbounded backlog throughput. A large backlog takes multiple polls; additions before the cursor are reached on the next round. Configuration is pinned to the existing bridge main branch. No manifest or competing transport was introduced.

## Validation

See the implementation report for executed focused/full-suite counts and exact baseline comparisons. All receiver HTTP in regression tests is mocked; no production credential or real bridge upload is used. The earlier isolated POC proof remains unchanged in `docs/tracker-bridge-poc-proof.md`.

## Executed results

Working directory: `harmony-tracker-pr361`; baseline is a separate untouched snapshot of PR head `319f53253a08963689ad22e8d9acef86aa45126f`. Existing missing countdown fixtures were restored locally in BOTH workspaces; they are not part of this change.

| Command | Passed | Failed | Skipped |
|---|---:|---:|---:|
| `node --test --test-concurrency=1 test/tracker*.test.js` | 35 | 0 | 0 |
| `node --test --test-concurrency=1 --test-name-pattern='Tracker|cancellation-like|owner can keep|commit succeeded' test/radarEntryReview.test.js` | 6 | 0 | 0 |
| `node --test --test-concurrency=1 test/tracker*.test.js test/radarEntryReview.test.js` | 68 | 2 | 0 |
| `HARMONY_DB_PATH=$(mktemp -d)/suite.sqlite node --test --test-concurrency=1` | 1244 | 9 | 0 |
| `HARMONY_DB_PATH=$(mktemp -d)/baseline.sqlite node --test --test-concurrency=1 (baseline workspace)` | 1224 | 9 | 0 |

`git diff --check`: PASS. The full suite is NOT green. All nine failures below reproduce on the untouched PR-head baseline; zero new failing test names were introduced. The broader focused run includes two of those baseline failures.

- Ignore refreshes existing Schedule Manager references without changing their panel type
- Owner Event Workspace persistence columns migrate independently of Schedule Manager panels
- dismissal and approval remove only resolved candidates from the visibly refreshed pending count
- manager panels stay scoped to their calendar
- manager setup and startup refresh clear stale Owner Calendar embeds without replacing panels or publications
- owner-corrected handoff reaches existing target Schedule Manager inbox without publication
- production-sized YouTube description renders a bounded preview and approves through the real inbox path
- reclassification of unchanged observations preserves discovery identity and Ignore/Watching/Resolved relationships
- startup refresh updates only already-configured manager panels

The nine remaining baseline failures comprise seven legacy Schedule Manager control assertions, a null-prototype SQLite-row comparison and an existing Radar reclassification/delivery assertion. They were left outside this safety change. Focused Tracker receiver/signing/replay tests and all six new owner publication/update/cancellation/retry checks pass. Tests use isolated SQLite and mocked GitHub/Discord interfaces. No real bridge receipt upload or production activation was performed.
