# Harmony whole-system recovery — Q review

**State:** implementation branch only. Do not merge or deploy until reviewed.

## Findings

PR #348 changed `managerPanelPayload()` from the historical Schedule Manager payload
(`managerPanelContent()` plus `managerPanelComponents()`) to
`ownerCalendarService.home(calendarType, guildId)`. The same payload builder is used
by both `installScheduleManagers()` and `refreshConfiguredScheduleManagers()`.
Consequently, setup or startup refresh edited each saved `calendar_manager_panels`
message in place and replaced the established admin controls with the new compact
event list. That removed the visible route to Birthday Manager, Schedule Manager
operations, discovery controls, and other calendar administration from those
messages. The loss was a panel identity/payload regression, not a deletion of the
birthday or event data.

PR #350 adds the past-event eligibility rule and does not alter panel installation,
calendar publication, or the repaired code path. The separate in-progress
actionable-timing extraction checkout was left untouched. Its work remains a
separate change to Radar timing interpretation.

The Harmony Admin Controls home (`adminRoomService`) and public monthly dashboard
publisher (`buildCalendarMessages`, `buildYoutifulCalendarMessages`,
`publishMonthlyCalendar`) are separate surfaces. Their files and message stores
were not changed by PR #348. Manager panel references live in
`calendar_manager_panels`; published month-part references live in
`calendar_publications`. The repair does not recreate, delete, unpin, or repost
published dashboard messages.

## Payload mockups from repository implementations

These payload mockups use the actual title, content, and component labels from
the historical baseline and PR #348 implementation; they are not screenshots of
the live Discord server.

![Payload-based comparison of the historical manager, PR #348 regression, and repair](mockups/harmony-schedule-manager-payloads.svg)

### Before PR #348 — established Youtiful STAYS Schedule Manager

```text
❤️ YOUTIFUL STAYS SCHEDULE MANAGER
Use the admin controls below to manage this calendar. Calendar events do not require an announcement.
Discord Scheduled Event reconciliation also requires Harmony to have View Channel permission for each associated voice or stage channel.

[➕ Add Event] [👀 View / Preview] [✏️ Edit Event] [❌ Cancel Event]
[🔎 Find Discord Event] [🎂 Birthdays] [room-link manager]
```

### Regression after PR #348 — Owner Calendar written over that same panel

```text
📅 YOUTIFUL STAYS CALENDAR
TODAY / TOMORROW / UPCOMING event list

[+ Add Event] [Radar Suggestions] [Past Events] [Settings]
[Open an event]
```

### Repaired Schedule Manager

```text
❤️ YOUTIFUL STAYS SCHEDULE MANAGER
Use the admin controls below to manage this calendar. Calendar events do not require an announcement.
Discord Scheduled Event reconciliation also requires Harmony to have View Channel permission for each associated voice or stage channel.

[➕ Add Event] [👀 View / Preview] [✏️ Edit Event] [❌ Cancel Event]
[🔎 Find Discord Event] [🎂 Birthdays] [room-link manager]
[📅 Owner Event Workspace]
```

The Stray Kids panel retains its historical Add / View / Edit / Cancel, Check Now,
Discovery On/Off, Review Discovered Events, Discovery Status, and room-link
controls, with the separate Owner Event Workspace entry appended. The workspace
opens ephemerally, so it cannot overwrite or duplicate the stored admin panel.

## Restored navigation

- The existing Harmony Admin Controls panel remains the entry point for Harmony
  Guard, Moderation History, Welcome Pass, Greetings, Member Counts, Collections,
  Status / Health, Media & Errors, and Concert Countdowns.
- The community Schedule Manager again exposes Birthday Manager directly, along
  with event create/view/edit/cancel, native Discord event reconciliation, and
  room-link management.
- The Stray Kids Schedule Manager again exposes its historical event and
  discovery actions, including discovered-event review and room-link management.
- The new Owner Event Workspace is available as a separate, ephemeral workflow
  from each Schedule Manager. It retains Add Event, Radar Suggestions, event
  selection/editing, Past Events, and Settings/review tools.
- Member-facing monthly calendar dashboards remain on their configured public
  calendar channels and retain their independent message references and refresh
  path.

Birthday Manager’s existing `birthdays` interaction still routes to the current
Birthday Manager implementation. Existing automation, preferred-name selection,
bias messages, OT8 fallback, profiles, and settings are unchanged. Regression
tests use mocked interactions; they do not send an announcement or mutate live
member records.

## Community Calendar mapping

The current code resolves configured Radar destinations from `radar_settings`:
the Radar server's `guild_id` is the Harmony community calendar, and its
`calendar_guild_id` is the Youtiful STAY calendar; the latter uses
`calendar_type = stray_kids`. The Owner Event Workspace uses these stored values
when available and fails closed when more than one Radar mapping is ambiguous.

The production SQLite rows and live Discord guild/channel IDs were not present in
the checkout and were not queried. Therefore the actual live Community Calendar
owner remains **unverified**. The documented intended mapping is not treated as
proof of live state. No mapping, calendar, event, or destination was modified.

## Event Tracker and bridge compatibility

No Event Tracker, bridge, Radar schema, or delivery integration was changed. The
Event Tracker Page was read at its current sequence on December 1, 2026. Its
6:34 AM EST update marks coverage partial, confirms two Talk Queens appearances,
and explicitly says direct JYP, Sony, current social feeds, and event platforms
were not independently verified. Official event evidence and community
watch-party planning remain separate, and the Page requires owner approval
before adding events to a community calendar. Its existing hourly task
`6b0d9c73fef48191a03370b01177cbc0` is still active; it was inspected, not
edited.

The private bridge repository was read at its current default-branch head
`8981ac6c46ffd5878d976ecdce3263bd4acadb2d` (December 1, 2026). Its v1 discovery
and receipt schemas, synthetic manual/scheduled/unattended envelopes, and
transport receipts remain in place. The latest unattended retry receipt records
`harmony_acknowledged: false`, `automation_run_id: null`, and
`calendar_published: false`. Bridge documentation still says unattended
scheduled delivery and a genuine Harmony acknowledgment are pending; no
receiver/importer or trusted receipt verifier is claimed. Recovery preserves
Harmony's existing Radar and owner-approval paths and introduces no second event
store, polling loop, approval queue, or synchronization channel.

## Changes and validation

Changed files:

- `src/services/eventSchedulerService.js`: restore the historical Schedule
  Manager payload; append a separate owner-workspace button while preserving the
  legacy actions.
- `src/services/ownerCalendarService.js`: handle that button by opening the
  existing Owner Calendar workflow ephemerally.
- `test/eventSchedulerService.test.js`: assert the original manager payload,
  Birthday Manager access, owner-workspace entry point, and stable startup
  refresh references.
- `test/radar.test.js`: assert Radar handoff refresh preserves the Schedule
  Manager while the review route remains available.
- `test/radarEntryReview.test.js`: assert owner workspace opens privately and
  Radar refresh does not change the stored panel type.

Focused suites: panel/calendar, Radar/owner flow, and Birthday Manager — **411
passed, 0 failed**.

Full sequential suite: **1,195 passed, 0 failed**. Untouched current `main`
(`e50fe2d`, PR #350 included): **1,194 passed, 0 failed**. The repair adds one
focused owner-workspace route regression test. `git diff --check` passed.

Remote branch and exact changed-file readback are recorded in the PR after push.

## Deployment and rollback

No deployment or production Discord interaction was performed. After Q review and
the repository's normal approval process, deployment should use the existing
application release path. Startup refresh will edit only already-referenced
Schedule Manager messages in place. It will not install new panels or touch
published month dashboards.

Rollback is a normal revert of the recovery PR. It requires no schema or data
rollback. Do not manually unpin, delete, repost, or retarget messages as part of
this source change.

## Owner Discord verification checklist

After a separately approved deployment, verify in the existing Harmony admin
channel:

1. The Harmony Admin Controls panel and its established controls are present.
2. The Youtiful STAYS Schedule Manager shows its historical controls and a
   Birthday button.
3. Open Birthday Manager; view upcoming birthdays, preview/configure an
   announcement, and inspect settings. Stop before any Send/Confirm action.
4. The Stray Kids Schedule Manager shows its historical add/edit/cancel and
   discovery controls.
5. Open Owner Event Workspace and confirm it is private/ephemeral, shows Radar
   Suggestions and event controls, and leaves the existing manager message intact.
6. Confirm the existing public monthly calendar dashboard remains in its
   existing channel, with its saved message references and normal refresh behavior.
7. Check the Harmony server Community Calendar only after verifying the live
   `radar_settings` mapping; do not change the mapping as part of this check.
