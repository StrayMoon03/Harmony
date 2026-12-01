# Radar inbox and owner calendar workflow

Review base: `6be2fa1fff5065aa60cb2fc2a899f526aaa9520d` (current main).
This PR implements the owner's explicit change of approval policy: the final
**Add to [Calendar]** action is approval. It does not automatically approve
incoming Radar discoveries or older automatic calendar discoveries.

## Audit and reuse

| Existing path | Result of audit / reuse |
| --- | --- |
| `radarDiscord.payload → syncRadarChannel` | Same stored discoveries, channel settings, delivery IDs, nonce/recovery and bounded delivery loop; compact fields replace source paragraphs. |
| `radarEntryReview.createEntryReview` | Same actor/channel-bound, expiring, versioned private drafts; extended for destination choice, manual entry, final creation and simple event editing. |
| `calendarPrefill` | Unchanged. Original evidence only; publication, partial dates and competing dates cannot become prefills. |
| `radarTranslationService` / translation store | Unchanged. Only an authorized owner click invokes the existing request/lease/cache path. Rendering, opening and refreshing do not request translation. |
| `radarStore.reserveHandoff / saveHandoff` | Freeze the original submission for crash recovery; completion saves actual canonical event values and source relationships. |
| `eventSchedulerStore.createCalendarEvent` | Existing calendar-only event persistence already supports date-only and exact timed events in both calendar types. |
| `calendar_candidates` | Existing rows provide a completed replay receipt (`owner_entry`, `added`/`linked`) inside the event transaction. No new queue, schema or migration. |
| Existing discovery review / native Discord-event tools | Preserved under Calendar Settings for older pending candidates, advanced reminders, native events and recurrence. |

### Destinations

* Youtiful STAY Calendar: configured Radar `calendar_guild_id`, existing
  `stray_kids` calendar. This is the default for Radar entries.
* Harmony Server Calendar: Radar's Harmony guild, existing `community` calendar.
* Manual entry without Radar: clearly labeled local Stray Kids/community
  calendars; never guesses a cross-server destination.
* The source/context server and the actual destination both require current
  owner/admin authorization. A frozen or completed submission never retargets
  itself if settings or the submitted details change.

These are Harmony's existing scheduler calendars. This does not manufacture
native Discord Scheduled Events or midnight times for date-only events. Existing
native-event integration remains available through Settings.

## Before / after mockups

| Area | Before | After |
| --- | --- | --- |
| Radar | Title, source excerpt, translation status, timing-review explanation, publication and review metadata | **RADAR** · title; **Date:** Dec 5, 2026; **Time:** 20:00 · Asia/Seoul; **Category:** Appearance; **Source:** JYPE Notice |
| Calendar entry | Long source preview → Send to Calendar Review → switch server → review → approve again | Destination: **Youtiful STAY Calendar**; Title / Date / Time / Time Zone / Category; **Edit Event**; **Add to Youtiful STAY Calendar** |
| Success | Candidate/reference and instructions to find another review | **✓ Added to Youtiful STAY Calendar**; **View Calendar Event**, **Edit Event**, **Remove from Radar** |
| Calendar home | Administrative tool menu | **TODAY**, **TOMORROW**, **UPCOMING** event summaries; **+ Add Event**, **Radar Suggestions [count]**, **Past Events**, **Settings** |

Notes and a manual original source remain optional. Radar supplies its original
source automatically. Owner edits remain authoritative; requesting a translation
never replaces a draft's edited title, notes or timing. English translation
updates the same public Radar card. The editor can be reopened after translation
to start a fresh draft with the cached English title.

## Safety and lifecycle

* Final submission validates complete date, existing category, HH:MM and an
  explicit valid zone for timed entries. Nonexistent DST local times are rejected.
* Reserve/freeze precedes event creation. Existing candidate receipt, calendar
  event and Radar completion commit in one synchronous SQLite transaction.
  Failure rolls all three writes back; a durable frozen request permits safe retry.
* Same-discovery and manual replay keys prevent duplicate creation. An exact
  existing event (same destination, title, date, instant and original URL) is
  linked without overwriting it; fuzzy title correlation is not used here.
* Completed Radar retries return the actual existing event. Deleted/cancelled
  events are not silently recreated. Old completed candidate handoffs retain
  their original review workflow; this change does not mass-approve them.
* Ignore persists before Discord deletion, suppresses future sends and refuses
  stale Watch/Translate/Add buttons. Deletion failures retain a delivery reference
  for bounded retry. Ignore during an in-flight send deletes the returned card.
* Remove from Radar uses the same persisted inbox suppression while retaining
  the event/handoff relationship, source observations and supporting evidence.
  It never calls event cancellation. Existing source/target panels refresh their
  Suggestions counts after removal. Watch keeps the card visible.
* Suggestions query the same Radar rows (`Needs Review`/`Watching`, no completed
  handoff) and require access to the original Radar guild before opening them.
* Event deletion requires a separate confirmation and reuses the existing
  scheduler cancellation path. Simple event edits reject concurrent changes.
  Advanced/native/recurring/reminder-bearing events retain their existing tools
  under Settings rather than losing end times, recurrence or reminder behavior.

## Existing messages, limits and deployment boundary

No Production reads/writes, Discord edits, configuration changes, merge or
deployment were performed during development. After a separately approved
deployment, existing manager panels refresh through the existing startup path.
Existing Radar cards adopt the new layout through ordinary bounded in-place
sync; their message references are reused. Ignored cards with saved deliveries
are deleted during bounded cleanup and are not reposted. No separate mass-edit
script or data reset is included.

Radar has four bounded fields and a title; no article is embedded. Calendar home
shows at most ten bounded summaries per page. Suggestions paginate 25 rows;
Discord editor drafts have at most five action rows and five modal inputs.
Private drafts expire after 30 minutes/restart; persisted final submissions and
calendar events survive. A Discord calendar/panel refresh outage cannot roll
back or misreport a committed event as a failed creation.

If multiple Radar servers target the same calendar, Suggestions refuses to
choose an ambiguous inbox. No new production setup is needed for the already
configured one-to-one target. Live Discord appearance and cross-server access
still need owner verification after an independently approved deployment.

## Validation

All tests use isolated local SQLite. No external translation calls were made.

* Focused Radar/calendar/scheduler suite: 419 passed, 0 failed.
* Full sequential suite: 1,141 passed, 0 failed.
* Clean current-main comparison: 1,128 passed, 0 failed. Earlier historical
  Schedule Manager failures are not present on this main baseline.
* `git diff --check`: passed.

New/reworked owner-editor tests cover both destinations, default labeling,
manual entry, date/time/zone validation and prefill, publication exclusion,
explicit direct approval, atomic rollback, restart/replay/concurrent submission,
exact existing-event linkage, actual stored success values, Ignore/removal and
send races, deletion failure recovery, source-server/destination authorization,
versioned modal rejection, same-record Suggestions, pagination and Today/Tomorrow,
translation isolation, and event viewing/editing/cancellation. Existing provider,
cache, discovery, correlation, old candidate-review and scheduler tests remain.
