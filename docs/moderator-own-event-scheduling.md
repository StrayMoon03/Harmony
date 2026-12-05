# PR #367 correction — preserve the existing calendar dashboard

## Review status

**BLOCKED pending execution of the corrected Node regression suites.**
The development executor failed to start (environment offline / executor
configuration capabilities unavailable). GitHub remained available, so the
correction and regression source were prepared directly on the existing PR
branch. No merge, deployment, restart, live data/configuration change, live
publication, DM or Tracker activation has been performed.

The earlier results (41 new tests, 62 focused tests, and 1437 full passes with
9 main-baseline failures) describe the superseded head
`fd835135d8dfba54f2a6f61587f477b29fd22786`. They are **not** evidence that this
corrected head passes. Do not approve rollout using those old counts.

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

## Checks completed without the executor

- JavaScript syntax compilation of all corrected JavaScript source/test files.
- 35 assertions evaluating the actual authorization source against mocked
  staff/store/Discord boundaries: own versus other events, official events,
  forged actions, month publication, native creator, revoked roles and mixed
  series.
- 14 assertions evaluating the actual DM manager plus authorization source with
  mocked builders/stores/delivery: owned selection/enrollment/scheduling/sending/
  stopping, all eight other-owner mutation routes and role revocation.
- Exact source comparisons for 17 existing UI/workflow sections, including the
  manager panels, community edit panel, announcement buttons and interaction
  flow, publisher, reconciliation buttons and DM entry/receipt helpers.
- The DM delivery service and store remain unchanged.

These isolated checks do not replace Node, discord.js, SQLite, worker or full
combined regressions.

## Regression source prepared; execution required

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

Once the development executor is available, run:

```sh
node --test --test-reporter=tap --test-concurrency=1 test/communityEventOwnership.test.js test/eventRoomLinks.test.js test/eventScheduleCommand.test.js test/eventSchedulePhase2Command.test.js test/eventSchedulerPhase2.test.js test/eventSchedulerPhase3A.test.js test/eventSchedulerStore.test.js test/commandSchema.test.js
TRACKER_TEST_SOURCE_DIR=/path/to/reviewed/tracker node --test --test-reporter=tap --test-concurrency=1
```

Repeat the full sequential suite on unchanged current main with the same Tracker
checkout and fixtures. Compare exact failing test names, not only totals.
The previous baseline had nine failures; the corrected head is not yet verified.

## Release gate

STOP FOR Q REVIEW. Keep PR #367 draft and unmerged until the corrected suites
run and Q reviews the exact head.

Any later merge/deployment/restart requires separate owner approval; main already
has Railway auto-deploy configured. No new dependencies, environment variables,
secrets, schema migration, destination or notification changes are required.
Actual visibility of the existing Discord dashboard/reconciliation channel and
the slash command's existing Discord overrides still requires live verification
after a separately approved deployment. This change does not alter channel
access or grant moderators Manage Server.
