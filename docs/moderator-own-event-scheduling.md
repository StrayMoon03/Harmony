# PR #367 correction — preserve the existing calendar dashboard

## Final verification status

**PASS relative to unchanged main; STOP FOR Q REVIEW.**
The development environment is working again. The exact requested head
`0461bbf1611bc54888ddaa957bcf41da2ee94e19` was loaded from GitHub and all
268 source/test/package/review-document blobs matched. Unchanged main
`aa7a0b210e13cebbd0c3531a1a0f003a3d457a74` matched all 265 executable
source/test/package blobs. Both full suites ran sequentially with matching
fixtures/dependencies/Tracker checkout and separate fresh local SQLite databases.

The requested head had two failing test assertions in addition to the nine main
baseline failures. These were corrected without changing any production code:

- The invalid-month test now asserts the actual safe denial and zero sends.
- The event-reconciliation fixture now models distinct notice/calendar messages,
  verifies the notice is disabled, and verifies the existing calendar message is
  updated once without replacing its ID or destination.

An initial run using reused local test data also exposed a candidate-ID/
announcement-ID collision in a pre-existing test assertion. Fresh per-run
SQLite databases remove that harness contamination on both main and the PR;
no application logic or existing test was changed to suppress it.

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Requested head, full sequential (fresh DB) | 1453 | 11 | 0 |
| Final corrected focused suite | 113 | 0 | 0 |
| Final corrected full sequential | 1455 | 9 | 0 |
| Unchanged main, full sequential | 1396 | 9 | 0 |

Final failing test names are identical to main; no new failures or skipped tests.
All production JavaScript remains byte-identical to the requested reviewed head.
The follow-up changes only the regression fixture/assertions and this report.
No merge, deployment, restart, live data/configuration change, live publication,
DM or Tracker activation has been performed.

## Correction to the owner's requirements

The existing Youtiful STAY Schedule Manager remains the entry point. No new
moderator dashboard, review command, button, label or alternate publication
workflow is introduced.

The previous PR's new `/harmony-schedule review` subcommand and
`Publish / Refresh Schedule` event button have been removed. The original
subcommand set is restored. Existing slash-command visibility is adjusted so
staff can invoke it without Manage Server; server-side checks still deny ordinary
members and moderator access to settings. DMs remain disabled for that command.

Moderators use the existing Add Event, View / Preview, Edit Event, Cancel Event,
Find Discord Event and Send Room Links by DM buttons. Discord-created events
continue to produce the existing Harmony reconciliation notice. Its Review and
Add to Calendar actions now accept the event's creator when they are a current
Skijigi moderator. The existing community edit panel, announcement prompts,
timing menus, native-event linkage, recurring scopes and cancellation workflow
are reused.

The original View / Preview and Publish / Refresh month controls are retained.
For a moderator, publication requires an active owned community event in that
month. The existing publisher still determines messages, channel and destination;
it is not replaced. Publishing the community month does not edit another
creator's event rows or change destinations.

## Ownership and administrative boundaries

Scheduling authorization uses the existing configured staff-role IDs; only when
absent does it accept an unambiguous exact-name Skijigi/Topline role. Configured
IDs take precedence. No role mappings or permissions are written.

Moderator mutations require the current role, same server, community calendar
classification and persisted creator. Native review forces a fresh Discord
creator check. Linking checks both the native event and Harmony target. New
native imports preserve the Discord creator, including when an admin approves.
Existing event ownership and data are not migrated or rewritten. Mixed-owner
series require admin oversight.

Topline retains community scheduling oversight. Calendar configuration, manager
installation, birthdays, shared title maintenance and unrelated admin controls
remain restricted. Official Radar/candidate/Owner Workspace approval checks are
unchanged. No global admin authorization is broadened.

## Existing DM Link workflow

The existing DM handler previously accepted Manage Events without checking event
ownership. This was a gap in the earlier PR.

The correction allows Skijigi staff into that same handler and restricts their
community picker, event page and session actions to their own events, even when
they also have Manage Events. Every enrollment/removal, room selection,
event-day schedule, stop, Send DM Now and retry action rechecks the current
stored event. Checks repeat after awaited recipient/room lookups before writes,
enqueueing or retries. Session ownership, guild/channel binding, expiry and
busy protection remain intact. A moderator session cannot retain access after
the role is revoked merely because Manage Events remains.

Existing Send Room Links by DM, Send DM Now, Schedule Event-Day DM, Stop
Scheduled Messages, Retry Failed Delivery and other labels are unchanged.
Recipient selection, message content, room link, receipts, duplicate protection,
retry behavior, workers and the DM delivery service/store are not redesigned or
changed. Admin oversight and pre-existing non-moderator Manage Events access
remain intact. No test DM is sent to Discord.

## Preservation and supplemental checks

The earlier isolated JavaScript checks passed (35 authorization assertions and
14 DM assertions). They have now been supplemented by the real Node/discord.js/
SQLite focused and full suites above.

Exact source comparisons confirm the manager panels, community edit panel,
announcement controls, publication functions, reconciliation buttons and DM
entry/receipt helpers preserve their existing implementations. The DM delivery
service/store, official Radar and Owner Calendar files are unchanged from main.
Admin/moderator event controls are compared directly by the regression suite.

## Regression coverage and executed commands

The corrected ownership tests retain creation, review, Add to Calendar,
ownership attacks, editing/rescheduling, cancellation, recurring scopes and
admin oversight. They now assert the original dashboard buttons and original
subcommands, identical admin/moderator event controls, the existing month
publication action, announcement timing/Send Now with preservation of another
creator's announcements, and Discord-create-to-Harmony-notice-to-calendar.

The DM regression suite adds owned moderator enrollment, event-day scheduling,
manual delivery and duplicate protection, stopping/removal, denied access to
other creators and official events (including moderators with Manage Events),
forged/stale selections, each DM mutation action, role revocation, cancellation
during room resolution and retained admin oversight. Existing delivery/retry/
deduplication regressions remain present and unchanged.

Executed with a fresh temporary database per focused/full run:

```sh
HARMONY_DB_PATH=/fresh/test/run.sqlite node --test --test-reporter=tap --test-concurrency=1 test/communityEventOwnership.test.js test/eventRoomLinks.test.js test/eventScheduleCommand.test.js test/eventSchedulePhase2Command.test.js test/eventSchedulerPhase2.test.js test/eventSchedulerPhase3A.test.js test/eventSchedulerStore.test.js test/commandSchema.test.js
HARMONY_DB_PATH=/another/fresh/test/run.sqlite TRACKER_TEST_SOURCE_DIR=/path/to/reviewed/tracker node --test --test-reporter=tap --test-concurrency=1
```

The full sequential suite was also executed on unchanged main with a separate
fresh database and the same Tracker checkout/fixtures. Its nine failing names
match the final PR run exactly:

- production-sized YouTube description renders a bounded preview and approves through the real inbox path
- dismissal and approval remove only resolved candidates from the visibly refreshed pending count
- manager panels stay scoped to their calendar
- startup refresh updates only already-configured manager panels
- manager setup and startup refresh clear stale Owner Calendar embeds without replacing panels or publications
- owner-corrected handoff reaches existing target Schedule Manager inbox without publication
- Owner Event Workspace persistence columns migrate independently of Schedule Manager panels
- Ignore refreshes existing Schedule Manager references without changing their panel type
- reclassification of unchanged observations preserves discovery identity and Ignore/Watching/Resolved relationships

## Release gate

STOP FOR Q REVIEW. Keep PR #367 draft and unmerged until Q reviews the final
exact head and these completed regression results.

Any later merge/deployment/restart requires separate owner approval; main already
has Railway auto-deploy configured. No new dependencies, environment variables,
secrets, schema migration, destination or notification changes are required.
Actual visibility of the existing Discord dashboard/reconciliation channel and
the slash command's existing Discord overrides still requires live verification
after a separately approved deployment. This change does not alter channel
access or grant moderators Manage Server.
