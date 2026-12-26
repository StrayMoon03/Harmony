# Harmony restoration for owner review

## Historical reference

The first Radar implementation is commit `9cb23ad19b16a3f4b484d080be2949a8400d7139` (November 18, 2026), introduced by PR #303. Its parent, `ee57dbf36c8392949c30a1206ad6e6bd4c559a49` (PR #301), is the immediate pre-Radar reference. GitHub returned no archived check runs for that reference; it is not claimed to be a newly verified production deployment. On today's Node 24 runtime, its original focused scheduler suite produced 148 passes and two historical fixture failures.

The restoration is based on current main `d3b1e04201ad2375f7d670847dc1dfb742ff9cd4`, with selective removals and restoration of original calendar review functions. It is not a repository-wide rollback. The newly merged PR #391 Threads crawler retry and its regression tests are preserved unchanged.

## Restored behavior

The existing Stray Kids Schedule Manager keeps Add Event, View / Preview, Edit Event and Cancel Event. The latter opens a paginated selection of individual entries and a Delete Event confirmation. SKZ editing and removal include past and distant-future entries that remained published but were excluded by the previous upcoming-only picker. An administrator still uses the same Discord authorization, existing calendar channel and monthly publication messages. No additional dashboard, login or infrastructure is created.

Deletion uses the existing transactional cancellation path: `cancelled_at` / `cancelled_by` persist, the active calendar excludes the row, the affected published month is refreshed in place, pending work for that event is cancelled, and sent announcements and unrelated rows are retained. Only its linked native Discord event is cancelled. Recurring events retain their existing explicit scope controls. No bulk cleanup is included.

## Retired from Harmony

- Radar slash command, startup poller, sources, classification/timing/prefill pipeline, translations, Discord cards and delivery.
- Tracker polling, bridge receiver, preflight, visual/manual Hub transport and approval endpoints.
- The integration-specific Owner Event Workspace installer, publisher and storage APIs.
- Radar-only dependencies `fast-xml-parser` and `franc-min`, plus tests and CLI tools exclusive to the retired features.

Existing legacy workspace buttons return an instruction to use the original Schedule Manager; they cannot invoke the removed integration. Existing Workspace messages are not deleted. Old transport URLs return 404 even if old integration environment flags are still present.

The pre-Radar calendar-candidate/discovery controls already present in the historical Schedule Manager remain intact. They are distinct from the removed Radar poller. Countdown's existing official-source checks are preserved by moving their same bounded JYPE/Sony readers into `concertCountdownSources`, with unchanged allow-list, timeout, redirect and response-size safeguards. Countdown does not load Radar or write Radar records.

## Data and unrelated improvements

No DROP, table rename, backfill, destructive migration or deletion of existing integration records is introduced. Old tables, stored settings columns, receipts and source history remain dormant in existing SQLite files. New installations no longer create the retired integration tables. Existing scheduled events, calendar publication references, settings and permissions remain authoritative.

Current moderator ownership checks, Administrator access, native-modal acknowledgment/persistence fixes, DM Link, announcements, birthdays, Welcome Pass, member counters, Control Center, social sharing, Countdown and public Countdown services are retained. The separate Event Hub / AI Studio repository, frontend, Firebase and records are untouched.

## Validation

- New restoration tests cover original dashboard controls, historical/future pagination, same-row editing/rescheduling, explicit single-event deletion, selected native-event cancellation, audit/announcement preservation, duplicate confirmation, restart behavior, moderator denial, cross-calendar isolation, existing-message recovery, dormant legacy records, disabled retired HTTP endpoints and Countdown source safety.
- Existing calendar, moderator ownership, DM Link, candidate, Countdown and Welcome Pass suites remain active. Assertions describing removed integration UI were updated to the restored behavior; integration-exclusive tests are explicitly retired with their feature, not counted as passing.
- Unchanged-main baseline at `9e421e0` (before the unrelated PR #391): 1,801 passed, 12 failed, two skipped (1,815 tests). Final restoration result is recorded in the draft PR.
- All execution uses temporary SQLite databases, synthetic events, fake Discord clients and local HTTP. No live calendar operations or production configuration changes were performed. Discord production acceptance remains subject to owner-approved deployment.

## Review boundary

No merge, deployment, restart, production database/configuration change, Discord message/event operation or Firebase change is authorized by this PR. All existing Cloud Run services and Railway applications are untouched. Old integration variables may remain configured but are not consumed by the restored application. Any later removal of secrets or infrastructure requires separate review.
