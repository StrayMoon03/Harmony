# Radar → Youtiful STAY Event Hub → existing Discord calendar

Development only. Q must review before merge, configuration, deployment or live publication. Nothing in this change activates a service or changes saved production settings.

## Behavior

Radar automatically sends discoveries to the existing Event Hub as Needs Review when the existing visual integration is configured. Only the verified Firebase owner can edit/approve through the backend. One owner approval calls Harmony's existing publisher; no Discord approval is required. Discord cards for Hub-managed Radar discoveries link to the Hub, including delivery failures. Old card/modal/session/backend paths reject parallel Radar approval server-side. Existing unrelated calendar management/admin controls and the independent GitHub v1 receiver are retained.

The existing Hub PR #1 remains the companion implementation, not a replacement app/database/bridge. Its design and client assets are unchanged. The follow-up adds a server-owned 32-entry action history (imports, owner edits/decisions, delivery and signed results); private immutable Firestore revision/alias ledgers and Harmony signed receipts remain authoritative. No tokens or shared secrets are logged in that history.

## Radar repairs and added source support

- Separate due-time wake-up (30 seconds) from 15-minute per-source polling; slow requests no longer cause the next exact timer tick to skip a due source. Provider results retain deterministic order; backoff/Retry-After remain intact. Waking does not repeatedly poll or sync when no source is due.
- Normalize 24:00 at end of day, including year rollover. Extended 24:01–29:59 clocks require Japanese broadcast/rebroadcast context and an established Tokyo timezone. Preserve original source evidence. Ambiguous or invalid clocks remain uncertain.
- Distinguish SKZ-REPLAY release-series names from replay availability. Explicit broadcast timing can override an underlying music-video genre without weakening album/video date protections.
- Follow relevant official links, at most four pages/two hops within each source's existing 12-request/10-second budget. Keep parent URL, depth, excerpts and truncation/error reasons. Validate every redirect; block unapproved hosts, non-HTTPS, credentials and nonstandard ports. Do not execute remote scripts, authenticate to private content or use paid APIs.
- Read Sony's public media JSONP endpoint, identified in Sony's own application.js, with paginated resumable backfill. News → media-record → broadcaster traversal selects matching publisher/programme evidence, retaining uncertainty for ambiguous matches. Sony media dates are event evidence, never announcement dates. Exact news/media occurrence correlation preserves distinct airings.
- Add a JYPE Schedule Radar adapter reusing the existing normalizer. It does not modify the separate calendar-discovery service.
- Add public HTML programme adapters for reviewed Music Japan TV, M-ON!, WOWOW, Fuji TV, TBS and Mnet Japan URL families. Empty/changed/JS-only pages fail visibly rather than claiming complete coverage.
- YouTube retains old-publication/recent-update feed entries and bounded watch-page schedule checks for premiere/live candidates, validating both video and channel IDs. Publication metadata is never airtime. No alternate player/downloading changes.
- Failed JYPE details get persisted bounded retry checkpoints instead of dropping healthy later notices. Linked-detail refresh keeps discovery identity and owner decisions.
- Existing administrator authorization protects `/harmony-radar source-add url:` and `source-state id: enabled:`. URLs must match reviewed source families. At most 32 saved sources; repeated additions preserve state. New sources are added only by an explicit administrator action; deployment does not enable extra feeds. YouTube IDs require independent registration in the verified policy, not merely a syntactically valid channel ID.
- `/harmony-radar status` now reads saved state without invoking synchronization. It shows source IDs, URL, last attempt/success, error/limitation and paused/not-verified/failed/stale/limited/checked health.

## Verified official example

During the December 9 investigation, Sony's actual public media response contained Music Japan TV's December 15, 2026 24:00 airing. Local parsing of those retrieved bytes yielded December 16 00:00 Asia/Tokyo = December 15 10:00 AM Eastern. This was a read-only source check, not a production import or calendar publication. Synthetic fixtures reproduce the response fields and two-hop path; no live event is used for publication tests.

## Configuration and rollout blockers (not applied)

1. Review this Harmony PR, existing `youtiful-stay-events` PR #1 and `youtiful-stay-event-bridge` contract PR #1 together. The latter two remain separate pending changes; never route the old GitHub import gate directly to publication.
2. Confirm that the actual AI Studio deployment tracks the reviewed Hub source and runs its Node backend (`npm start`). Static-only hosting cannot provide these authenticated endpoints. Reuse existing hosting/Firebase infrastructure, named database and records; no replacement database.
3. Verify existing Firebase ADC/database access, verified-email owner UID, Discord actor authority, approved HTTPS origins, shared dedicated server secret, and independently pinned existing Harmony public key/fingerprint. Browser/VITE configuration must contain no server secrets.
4. Harmony requires existing `HARMONY_VISUAL_TRACKER_*` transport/owner/channel settings plus **`HARMONY_VISUAL_TRACKER_HUB_URL`** for the existing website. Publication remains disabled until separately authorized. Reuse the existing context guild and signing key.
5. Read the saved destination and actual Discord access/permissions through the existing diagnostic/preflight. Compare server `1516896083358253338` and channel `1537014114230997002`; do not rewrite either setting. Pin the verified existing channel and fail closed on mismatch. This development task does not verify live SQLite/channel permissions.
6. Review backward-compatible Firebase rules before separately authorized deployment. Run the read-only preflight with publication disabled. No production synthetic event test is authorized.
7. A later live pilot requires explicit owner approval. Keep notification cutover/mirror controls separate, preserve fallback notifications, and require genuine current signed receipts before any cutover. Failed transport routes the owner to the Hub for retry, not a second Discord approval.

## Remaining limitations

No claim of exhaustive official coverage. Social account/hashtag monitoring, login-only material, poster OCR and arbitrary JavaScript pages are not added. Unsupported links remain evidence for owner review. Source-health restrictions are visible. YouTube's finite feed cannot prove complete history. Broadcaster templates must be checked against live layout changes; supported URL policy is not a guarantee every page yields structured timing. Sony supplies no durable upstream occurrence ID: publisher/programme/date distinguishes repeats, while ambiguous date changes need explicit owner association rather than a fuzzy automatic merge. Existing Ignore/Watching/Resolved state and calendar links are preserved.

## Verification

Results and exact commands are recorded in the PR description after final runs. Tests use temporary SQLite, generated test signing keys, local HTTP, loopback-only Firebase Auth/Firestore emulators and fake Discord targets. Synthetic fixtures are bound to the test environment; they do not activate or access production. Run the full suite sequentially against both unchanged main and this branch; report the exact existing failure set separately from new regressions.

`TRACKER_TEST_SOURCE_DIR` must point to the reviewed sibling Hub checkout. Omitting it skips cross-repository HTTP verification and is not sufficient for acceptance.

No merges, production configuration changes, deployments, restarts, announcements, calendar events or live database repairs were performed.
