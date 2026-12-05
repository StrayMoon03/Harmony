# PR #364 + #365 compatibility review — Q gate

Review scope: unchanged main `51d42baca7389e5cb83ee5cf97aa51b8acf5c48e`,
#364 `b989b2cce5e587a507efbddb2f06b39bc7b867d9`, and original #365
`71509d3e4f5838da9c0fd325090f8f86fb6f67b6`.
All 10 original #364 and 12 original #365 changed-file blobs were verified
against the actual remote heads before combining them. Main was checked again
and remains unchanged. Existing ignored render fixtures were restored equally
in both isolated test checkouts; no test expectations were modified.

## Verdict and corrections

PASS for compatibility after correction; the full suite retains existing failures.
No text conflicts occurred when applying #365 after #364. The overlapping files
are `radarDiscord.js` and `ownerCalendarService.js`. The combined Discord path
keeps #364's content labels/eligibility/manual actions and adds only #365's gated
notification suppression. The combined calendar service keeps #364's scheduled
suggestions filter and #365's existing-destination labels/source-current check.

The original Tracker proposal had an independent timing filter. It discarded
every video Release entry, including genuine video releases preserved by #364.
It also exported unfiltered album release entries as timing candidates, even
when Radar correctly left the event prefill blank. Both problems were reproduced
by failing tests before correction. Owner-confirmed timing also did not establish
Tracker calendar eligibility when no automatic source start was present.

`visualTrackerService.proposal` now uses #364's `relevantTiming` for starts and
candidate timing. Genuine video releases/premieres survive; incidental album
promotion does not become a scheduling candidate. Explicit owner-confirmed
timing remains authoritative. Original source evidence stays intact and separate.
No schema, identities, polling cadence, approval authority or destinations change.
Changes to derived proposal bytes naturally produce a new immutable revision/hash
through the existing exporter and invalidate stale pending approvals.

## Combined behavior verified

- Historical unscheduled videos are hidden without losing observations, owner
  decisions or calendar history. Previously imported records receive a newer
  `sourceEligibility: historical-content` disposition; old newly encountered
  content is retained locally without being imported. Repeated polling/restart
  does not create duplicate imports.
- Specific content labels, real future activity, album-date exclusion, source-zone
  timing/Eastern conversion, Calendar Manager suggestion gating and manual Add
  to Calendar remain covered by the original cleanup tests.
- The real Radar poll/classification path automatically exports a genuine video
  release, without calendar publication. Unknown/date-only timing remains partial.
- Cross-repository actual HTTP plus real Firebase Auth/Firestore emulators tests
  a video Release through import, one owner approval, existing-calendar delivery,
  exact KST instant, and the pinned Ed25519 signed publication receipt. Legacy
  inbox authority remains separate; no second Harmony approval is queued.
- Existing tests cover immutable retry, restart/crash recovery, same-event updates,
  explicit cancellation, source/owner mismatch rejection, duplicate protection,
  display-pending status and notification fallback. Cutover remains explicitly
  gated and reversible; no environment flags were changed by this review.

## Companion compatibility

- Event Tracker PR #1: `ba38b11538c56eaff62fa491652fe4cf48e3ae45`.
  All integration files match the remote commit. Its import validation accepts
  the shared timing fields and historical disposition without a contract change.
- Bridge PR #1: `5c90adbe7a7ba7617320e3585a0c522bc68801cd`.
  Both contract files match the remote commit. Draft 2020-12 schema structural
  validation passes. No legacy outbox or receipt changes are needed.
- Tracker unit tests: 19 passed, 0 failed/skipped; TypeScript lint passes.
- Combined Auth/Firestore/HTTP run: 22 passed, 0 failed/skipped.

## Validation commands

Set `TRACKER_TEST_SOURCE_DIR` to the exact companion Tracker checkout. Commands
run against isolated temporary SQLite and local fake Discord targets only.

```sh
node --test --test-reporter=tap --test-concurrency=1 \
  test/visualTracker.test.js test/radarContent.test.js \
  test/radarChannelPresentation.test.js test/radarInboxEligibility.test.js \
  test/radarActionableTiming.test.js test/radarTimingReview.test.js \
  test/trackerWorkspaceInbox.test.js test/trackerBridgePreflight.test.js \
  test/trackerBridgeReceiver.test.js test/trackerBridgePocReceiver.test.js
node --test --test-reporter=tap --test-concurrency=1
```

| Run | Total | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: | ---: |
| Focused combined | 262 | 262 | 0 | 0 |
| Unchanged main full sequential | 1361 | 1352 | 9 | 0 |
| Combined full sequential | 1405 | 1396 | 9 | 0 |

Failure-name sets match exactly; no introduced failures. The full suite is not
green. Whitespace checks pass. The same nine failures are:

1. production-sized YouTube description renders a bounded preview and approves through the real inbox path
2. dismissal and approval remove only resolved candidates from the visibly refreshed pending count
3. manager panels stay scoped to their calendar
4. startup refresh updates only already-configured manager panels
5. manager setup and startup refresh clear stale Owner Calendar embeds without replacing panels or publications
6. owner-corrected handoff reaches existing target Schedule Manager inbox without publication
7. Owner Event Workspace persistence columns migrate independently of Schedule Manager panels
8. Ignore refreshes existing Schedule Manager references without changing their panel type
9. reclassification of unchanged observations preserves discovery identity and Ignore/Watching/Resolved relationships

The emulator command runs from the Tracker checkout, with `HARMONY_DIR` pointing
to this checkout and `TRACKER_TEST_SOURCE_DIR` set as above:

```sh
npx firebase emulators:exec --project demo-youtiful-tracker \
  --only firestore,auth --config firebase.test.json \
  "node --test --test-reporter=tap --test-concurrency=1 test/firestore-emulator.mjs $HARMONY_DIR/test/visualTracker.test.js"
```

## Merge order and remaining gates

Rebase the existing #365 branch onto the unchanged #364 head, including this
compatibility correction. Keep #364 unchanged. After Q/owner approval, merge
#364 first, then #365. Both PRs continue targeting main; the #364 portion of the
#365 diff will disappear once #364 lands. No replacement PR or companion changes
are required. The exact rewritten #365 commit is supplied in the Q submission.

The production destination remains unverified. Existing rollout blockers remain:
read-only verification/pinning of the saved live channel, reviewed backend/ADC/
Firebase rules/authentication/secret/key setup, and separate live import/approval/
signed-receipt proof before any authorized notification cutover. Local synthetic
success does not establish production readiness. Existing baseline failures need
their own review; this compatibility work does not conceal them.

STOP for Q review. No PR merge, deployment, restart, production configuration,
calendar publication, destination change, integration activation or notification
cutover was performed.
