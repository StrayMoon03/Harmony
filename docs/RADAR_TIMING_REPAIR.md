# Radar timing repair — Q review

Base: `fed3f77af8d8734ff71b67ca42120857c6391190` (merged main).
This branch is not deployed and makes no production changes.

## Verified failure path

1. `radarService.pollSource` / source adapters retrieve the official title/body.
   JYPE and Sony use `radarSources/common.plainText`, which flattens newlines,
   HTML table rows and cells. YouTube supplies descriptions with line boundaries,
   but `radarStore.ingest` normalizes observation summaries into flat text.
2. `radarStore.ingest` retains the original normalized observation and metadata.
   `classifyObservation` supplies category/correlation only; it never supplies
   event dates. Discovery `event_date/event_at/event_timezone` are owner-confirmed
   handoff fields, not a general automatic extraction system.
3. The visible `radarDiscord.payload` formerly used `calendarPrefill` for its
   two timing fields. That depended on `radarPresentation.candidateTiming`, a
   presentation-oriented parser that skips sentences over 350 characters,
   discards sentences containing multiple dates, requires narrow semantic
   patterns, and stops after three results. It cannot safely preserve ranges,
   full Korean years/clocks, Japanese weekday-plus-clock syntax or table context.
   `calendarPrefill` further required a full year and recognized only a small
   date/time/zone subset.
4. `radarInboxEligibility` independently parsed dates and purposes. It did not
   recognize Japanese/Korean month/day without a year or contextual year
   resolution. Thus a real Japanese deadline could be visible as unknown in the
   card and fail the downstream past-date filter.
5. `radarEntryReview.open` uses that prefill for the existing editable draft.
   Empty suggestions consequently reached the existing owner editor. Translation
   was not the cause and must not be used to establish canonical timing.

## Surgical implementation

`radarActionableTiming.extractSourceTiming` reads bounded original title and
retained body evidence (60,000 characters). It returns independent structured
entries: date/time/zone, purpose, event/deadline/opening/window/replay/cancellation
kind, optional end date/time/zone, reschedule marker and original evidence. It
makes no HTTP call and writes nothing. It never reads translated text as timing.

Supported cases include year-first dashed/dotted/slashed dates, Japanese/Korean
notation, English full/short month names and day-first names, safely unambiguous
month/day notation, weekdays/full-width characters, 12/24-hour and Japanese/Korean
clocks, same-day time windows and shared/shortened date ranges. Explicit nearby
same-year official publication context can resolve a missing year (within 45
civil days); it never supplies the event's month/day. Missing/remote/conflicting
years, ambiguous numeric month/day and adjacent-year rollover stay unconfirmed.
A conflicting weekday or relative “today” anchor is not silently corrected.

Application/order/registration/ticket/preorder/reservation dates do not become
an event start. Replay windows and cancellations also do not prefill event starts.
Explicit old-to-new rescheduling uses the replacement date without changing an
existing calendar event. Multiple actual event dates require an owner choice;
none is silently picked or combined with another event's clock.

`instantFor` / `easternFor` preserve explicit JST/KST/IANA zones and UTC offsets,
then use Intl timezone rules to display America/New_York with the correct day,
EST/EDT and DST transition. A source-zone DST gap/fold is not one confirmed instant.
No zone is inferred from language, publisher location or an unrelated ticket row.

The same evidence supplies:

- `calendarPrefill`: a single unambiguous actual event (including a same-day show start) only; existing confirmed
  discovery timing still takes precedence. Owner edits and final Add remain the
  existing authoritative action. No automatic canonical timing write occurs.
- `compactTiming`: the SAME Date/Time fields, Category/Source and existing buttons;
  purpose-labelled timing plus Eastern alongside original time. Output remains
  bounded. No layout, control, classification or translation-provider redesign.
- `radarInboxEligibility`: the existing Eastern operating date, current/future
  endpoints, incomplete-evidence fail-open behavior and Ignore/Watch protections.

Adapters retain bounded `metadata.timingText` with row/section boundaries and an
explicit incomplete flag. The existing metadata JSON column needs no migration.
Existing normalized summary, source URL, digest logic and classification input
remain unchanged. Metadata-only enrichment preserves translation cache identity.
No extra source requests, polling changes or new sources are introduced.

## Actual announcement comparisons

Fixtures are short original excerpts fetched on 2026-12-04; omissions are labelled.
Language/DST/malformed/cancellation unit variants are synthetic cases, not claims
that those exact notices were published.

| Official example | Main before | Branch after |
| --- | --- | --- |
| Sony 588646, SUIATSU application reminder, published Nov 17 | Prefill blank; Japanese title timing not understood | Application deadline Nov 17 23:59, application window Nov 12–17, event Nov 24 (exact time not public), release Nov 25; excluded on Dec 1. Multiple actual dates still require owner choice. |
| Sony 588379, listening-party announcement | Prefill blank | Event Nov 24 prefilled, time/zone blank; both application windows stay separate. |
| JYPE 1470, RUN IT SEOUL SPECIAL | Prefill blank; multi-date text skipped | Jan 1 2027 18:00 and Jan 2 17:00 shown separately; concert zone remains unknown. Dec 7/8 ticket windows and Dec 9 ticket opening keep their explicit KST. Owner chooses a show. |
| JYPE 1469, NO RETURN Released Online | No actual event timing | Still unknown: publication alone is not event timing. |

Sources: https://www.sonymusic.co.jp/artist/StrayKids/info/588646,
https://www.sonymusic.co.jp/artist/StrayKids/info/588379,
https://straykids.jype.com/notice/b6bj5grg?NoticeNumber=1470,
https://straykids.jype.com/notice/348bwjlm?NoticeNumber=1469.

For a supported clock example, `2026년12월5일 오후 8시30분 KST` now yields
December 5, 20:30 Asia/Seoul and December 5, 06:30 EST. July 1, 01:00 JST
becomes June 30, 12:00 EDT. These are explicit regression inputs, not invented
facts appended to an actual announcement.

## Existing records, limits and safety

Normal bounded sync re-evaluates retained observations. Changed future timing
edits the existing message through the existing delivery hash/reference; known
past cards are removed through the existing bounded cleanup. Discovery IDs,
provenance, dedupe and owner decisions are preserved. No bulk production rewrite
or automatic calendar deletion occurs. Existing records without timing metadata
fall back to retained title/summary; boundaries already lost cannot be invented.
Future normal adapter reads retain them. Image-only schedules, genuinely absent
times/zones, unresolved ambiguity and oversized evidence remain reviewable.
There is no OCR, AI date inference, translation API request or source expansion.

Tests demonstrate same-message update, past-card removal, dedupe, preserved
Watch/Ignore/provenance/cache, unchanged calendar rows, separate original timing,
Eastern midnight/DST behavior, real official excerpts and existing owner controls.
The Tracker bridge, signing keys, configuration, receiver, Welcome Pass, calendar
publication logic and database schema are not changed.

Do not merge or deploy before Q/owner review.

## Executed validation

All tests use isolated local SQLite and mocked external services. No real
translation request or production event/Discord/calendar write was made.

- New timing regression file: 66 tests (included in the following runs).
- Focused: `node --test --test-concurrency=1 test/radarActionableTiming.test.js test/radarChannelPresentation.test.js test/radarInboxEligibility.test.js test/radarEntryReview.test.js test/radar.test.js test/radarPresentation.test.js`
  — 333 total, 329 passed, 4 failed, 0 skipped.
- Matching clean-main focused run (without the new file): 267 total, 263 passed,
  the SAME 4 failures, 0 skipped.
- Full sequential: `node --test --test-concurrency=1`
  — 1,342 total, 1,333 passed, 9 failed, 0 skipped.
- Clean main full sequential: 1,276 total, 1,267 passed, the SAME 9 failures,
  0 skipped. Both use the same dependencies and restored existing source/image
  fixtures (the local snapshot excludes these ignored fixtures).
- All 66 additional tests passed; no new failure names.
- `node --check src/services/radarActionableTiming.js` and `git diff --check` passed.

Existing baseline failures concern calendar review approval/count/panel refresh,
owner-corrected legacy handoff, a SQLite null-prototype row assertion and an old
Radar reclassification fixture. They remain visible in the test results and are
not hidden or fixed as unrelated cleanup.

## Q review follow-up — PR #363

Both concerns in Q's review of head `7f106b2d777e52da965cc3865a1d37770f7971f0`
were reproduced before the correction: the initial focused reproduction had
5 failing cases (deadline preview and repeated Event/Broadcast/Livestream timing).
The replay-deadline negative control already passed; additional coverage also
found and prevents a Replay release phrase being upgraded to an actual release.

1. Event preview now consumes original structured event-start entries directly,
   using the same `isEventStart` predicate as calendar prefill. It no longer
   reparses presentation-labelled lines or falls back to an arbitrary sole
   extracted entry. Deadline/application/replay source timing remains visible,
   purpose-labelled, in the compact Radar card; it cannot become a date/time
   suggestion in the event review preview. Existing owner-confirmed timing and
   valid event starts remain authoritative. Same-day show windows retain their
   established start suggestion; transactional/replay windows do not.
2. Deduplication groups identical date/time/zone/kind/end timing before resolving
   compatible contextual labels. A generic Event plus one specific activity,
   or Broadcast plus Livestream, yields one specific candidate with both evidence
   excerpts retained. Release, application/deadline, replay, cancellation and
   competing specific purposes stay separate. Different dates, times, zones,
   window endpoints and end zones are never collapsed. Rescheduling evidence is
   retained, and no underlying observation or owner decision is rewritten.

`test/radarTimingReview.test.js`: 19 passed, 0 failed/skipped. Cases include both
review concerns in both title/body orders, replay-only and deadline-only preview,
confirmed owner timing, actual event preview, distinct dates/clocks/zones/purposes,
and preserved evidence/rescheduling. Existing tests now explicitly distinguish
purpose-labelled source information from actual event-start preview values.

No owner approval, calendar publication, bridge, polling, classification,
translation, source-adapter, configuration or production-data changes are part
of this follow-up. Return to Q for final approval; do not merge or deploy.

Executed follow-up validation (sequential):

- New review file: `node --test --test-concurrency=1 test/radarTimingReview.test.js`
  — 19 passed, 0 failed, 0 skipped.
- Focused Radar scope including review, extraction, presentation, eligibility,
  entry review and existing Radar tests: 352 total, 348 passed, 4 failed, 0 skipped.
- Full `node --test --test-concurrency=1`: 1,361 total, 1,352 passed, 9 failed,
  0 skipped.
- Fresh isolated previous-PR-head baseline: 1,342 total, 1,333 passed, 9 failed,
  0 skipped. Exact failure-name sets match. All 19 added tests pass.
- `git diff --check` and syntax checks of all three changed service files pass.
