# Radar historical content and content identification

Scope: current main `51d42baca7389e5cb83ee5cf97aa51b8acf5c48e` (PR #363). No deployment, production data edits, source expansion, polling changes or schema changes.

## Evidence and root cause

The official Sony pages distinguish article publication from the promoted album's release:

| Original Sony article | Published | Subject | Promoted album release |
| --- | --- | --- | --- |
| [588831](https://www.sonymusic.co.jp/artist/StrayKids/info/588831) | 2026-11-23 | SUIATSU MV Teaser 1 | 2026-11-25 |
| [588865](https://www.sonymusic.co.jp/artist/StrayKids/info/588865) | 2026-11-24 | SUIATSU MV Teaser 2 | 2026-11-25 |
| [588703](https://www.sonymusic.co.jp/artist/StrayKids/info/588703) | 2026-11-18 | Recording Making Movie digest | 2026-11-25 |
| [588753](https://www.sonymusic.co.jp/artist/StrayKids/info/588753) | 2026-11-19 | Hollow MV Making Movie digest | 2026-11-25 |

The last two articles explicitly link to `/shorts/qnu-wdkZPQE` and `/shorts/3qlIty4UDy4`. The fixture retains those facts/links and concise paraphrases, not complete article copies or invented official wording.

Path inspected: `radarService.pollSource/pollRadar/startRadar` → `sonyInfo.fetchItems/parsePage` (or `youtubeUploads`) → `radarStore.ingest` → `classifyObservation` → `radarInboxEligibility.eligibility` → `radarDiscord.syncRadarChannel/payload/recoverMessage`. Calendar suggestions use `ownerCalendarService.suggestions`; the editable owner handoff uses `calendarPrefill`.

Proven mechanisms:

- Seven-day catch-up constrains source traversal, not the lifetime of retained active-inbox items. Saved Sony continuation state retains its original boundary. Its bounded head refresh can also return previously unseen articles outside that boundary. Keeping the observation is useful for genuinely future activity; it must not automatically make old released content actionable.
- Main's eligibility deliberately fails open for unknown/ambiguous timing. Without a separate content-freshness policy, an old unscheduled video can remain visible indefinitely. Source discovery/update time does not prove a new announcement.
- Album release promotion inside a clip notice can supply an unrelated `Release` event suggestion. It describes the album, not necessarily the clip's premiere.
- YouTube uploads use the broad stored `New Content` category, and Sony video titles also reach that rule. The channel exposed that broad storage category directly.
- Persistent observation identities, delivery references, message recovery, stable send nonce and edit-in-place already prevent ordinary restart/poll duplication. This patch preserves those mechanisms rather than introducing another delivery system.

Read-only Railway deployment evidence: PR #363's production deployment was created at 10:34:49 UTC and became successful at 10:35:16 UTC on December 4 (5:35:16 AM Eastern). The owner's reported 5:31 AM message timestamp precedes it. Discord edits retain original creation times. This does **not** establish whether each reported card was a first send, an old retained card edited in place, or a re-delivery. No per-item production SQLite/delivery history was accessible/queried, so that precise live sequence remains unproven. It would be incorrect to claim duplicate production sends were established. Minimal already-recognized past-date excerpts can already be suppressed by #363; the remaining reproducible gap is old content whose relevant event timing is unknown or only incidental promotion.

## Repair

`radarContent` derives detailed content labels from primary titles, bounded cleaned retained context and explicit source/platform evidence. Genres include MV Teaser, Music Video, Making-of, Dance Practice, Performance Video, Livestream and TV Appearance. Explicit Shorts URLs/self-labels establish Shorts; a Sony video's single unambiguous linked video can establish that format too. Duration, vertical dimensions and casual titles cannot. Ambiguous/missing evidence stays neutral. Legacy stored categories, correlation keys and discovery IDs remain unchanged.

Released unscheduled video content older than the existing seven-day catch-up horizon is hidden from the active inbox using its original publication date and the owner's existing Eastern operating day. Publication is **never** converted to an event date. A valid future/current actionable event/window takes precedence. Unknown publication, incomplete evidence, consequential cancellation/reschedule/replay notices and unresolved explicit scheduling remain reviewable. Watching/handled items do not expire merely from the new age rule; the existing definitive-past rule still applies. Every retained active source must support historical-content expiry; another useful source can keep the discovery visible.

Timing consumers remove incidental album/product `Release` entries from video announcements. Explicit video releases/premieres and real broadcast/event/window evidence survive. Owner-confirmed canonical timing takes priority. The PR #363 parser, original observations, event timezone and Eastern conversion remain unchanged.

Calendar Manager's Radar Suggestions excludes unscheduled content without event-start evidence. Radar itself still offers manual Add to Calendar and the existing editable owner approval flow. No event is automatically created.

The compact Date/Time/Category/Source layout, buttons, translation service/cache and bridge are unchanged. Existing cards are re-evaluated by normal bounded synchronization: eligible cards edit in place; expired cards are removed through existing bounded cleanup. Underlying observations, owner decisions, provenance, deduplication and calendar history are retained. This development task does not edit any live card.

## Reproduced before/after (December 4 Eastern)

| Retained source evidence | Main | This patch |
| --- | --- | --- |
| November 23 teaser, already available, no actionable event date | Visible: unknown-or-ambiguous | Hidden: historical-content |
| Video article with incidental album release January 5 | Prefills January 5 as an event | No video-event prefill from album promotion |
| MV Teaser title | New Content | Music Video Teaser |
| Making Movie plus original Shorts URL | New Content | YouTube Short · Behind the Scenes / Making-of |
| New surprise Short with no event date | Visible | Visible; manual Add remains, no automatic calendar suggestion |
| Old video notice plus December 8 livestream | Visible | Visible with original date/time/zone; owner approval required |

## Validation and limitations

Commands use isolated temporary SQLite fixtures and mocked Discord/source I/O. No translation calls are needed for classification/eligibility. Integration regressions run actual `pollSource`, storage, re-opened database, `syncRadarChannel`, real payload generation and calendar-suggestions code.

The factual Sony fixture is intentionally small; it does not reproduce all production article bodies or per-message delivery history. Generic unknown notices remain reviewable. Unlabelled YouTube RSS videos cannot reliably be identified as Shorts because the existing feed does not expose that format; they stay Other Video / Unclassified Content. Consequential notices and uncertain schedules favor review over suppression. No new API calls or source expansion are introduced to fill those gaps.

Full sequential results are compared with the unchanged main source in the same environment. Existing manager-panel/calendar-review test failures remain out of scope; the PR description records exact commands, totals and names.
