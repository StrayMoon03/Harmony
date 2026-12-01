# Radar: actionable today forward

Base: current main `e45a58d25085982aec3f3a9c5c652fdd9b8b852e` (PR #348 merged).

## Approach

`radarInboxEligibility.eligibility` is a read-only delivery predicate shared by
Radar channel sync and Calendar Manager's Radar Suggestions. It does not reject
ingestion or rewrite discovery/calendar state. Ignore is still authoritative.

* Today uses the existing first Youtiful calendar timezone option: Eastern Time,
  `America/New_York`, explicitly passed to Intl. Calendar Manager uses the same
  operating-day helper; host timezone and UTC midnight cannot shift the boundary.
* Compare complete, validated actionable civil dates with the operating date.
  Today remains actionable for the whole owner day; this is not a minute-by-minute
  event-end timer. Original event timezone and display values are unchanged.
* Read known discovery timing plus original retained source titles/bodies from
  current supporting observations. Publication/discovery timestamps, translations
  and Discord preview sentence selection are not timing inputs.
* Recognize explicitly associated event/broadcast/appearance/release/deadline
  dates and ticket/application/order windows, including English, Japanese and
  Korean date forms. Same-year ranges can share an explicitly supplied year.
* Any remaining today/future date retains the item. An opening date alone cannot
  prove a sale/application has closed. All known dates must be past, with no
  unresolved timing evidence, before suppression.
* Unknown, tentative, postponed, partial/yearless, historical-reference or mixed
  publication/action evidence remains reviewable. Unlabelled dates cannot become
  calendar truth or justify hiding a possibly different future action. A source
  exceeding the bounded full-text inspection stays reviewable, rather than being
  truncated and declared over. Unsupported formats fail open.
* Watching does not override definite completion, and expiry does not change its
  stored Watching state. New/confirmed future source evidence can restore the
  same discovery to the inbox; Ignore continues to prevent resurrection.

## Existing cards and history

Normal sync removes at most twenty existing hidden-card deliveries per cycle,
using the established message recovery/deletion path. Failed deletions retain
references for retry without blocking eligible cards. Pre/post-send visibility
checks cover source edits or Ignore during asynchronous delivery. New past items
are stored/deduplicated without posting cards. There is no bulk cleanup script.

Only delivery references for removed messages are cleared. Source observations,
discovery IDs, review decisions, support/provenance, translation cache, handoff
receipts and calendar events remain intact. No schema migration, polling change,
translation request, calendar-date write, or calendar-event deletion is added.
The manual calendar editor and PR #348 final approval/replay paths are unchanged.

## Validation

* Focused Radar/calendar/scheduler suite: **472 passed, 0 failed**.
* Full sequential suite with isolated SQLite: **1,194 passed, 0 failed**.
* Clean current-main baseline: **1,141 passed, 0 failed**.
* `git diff --check`: passed.

New tests cover yesterday/today/future, old publication vs actual timing, ended
and active/future windows (including shared-year/timed ranges), multiple dates
including a future fourth date, preliminary/confirmed Watching, ambiguous dates,
UTC-midnight and DST-season boundaries independent of host TZ, preserved calendar
history/provenance/cache/dedupe, source-edit restoration, Suggestions consistency,
bounded cleanup/resume and failed-deletion isolation. Existing render/Remove
fixtures use explicit review clocks or a future event where visibility is needed.

No Production reads/writes, configuration changes, external translation requests,
merge or deployment were performed. No owner setup is required for this change;
live appearance can be checked after a separately approved deployment.
