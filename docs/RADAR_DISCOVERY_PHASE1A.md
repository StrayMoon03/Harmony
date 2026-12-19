# Radar discovery and delivery Phase 1A

Base: 81b72327c4d3cbf4d37c19da6f7af731e7f7f053. Development branches only; no closed integration PR is reactivated.

Preliminary labels are presentation only, not replacements for stored classifications, calendar eligibility or extraction:

- Possible TV Appearance — Needs Research
- Confirmed Livestream — Confirmed only with explicit original-source wording, official provenance and a supported announcement URL
- Possible Fan Event — Needs Research
- New Announcement — Unclassified

Unknown/ambiguous announcements need no dates, times or completed translations. Historical/ignored filtering is unchanged. Polling/adapters, evidence/history, identity correlation, calendar actions, administrative controls and existing Discord notification/cutover settings are unchanged. Translated headings remain available with an additional original-title field. Labels use original evidence, never translation output. Conservative rules can underclassify; detailed classification is not required for delivery.

## Independent transport (default OFF)

- `HARMONY_RADAR_DISCOVERY_ENABLED=true`
- `HARMONY_RADAR_DISCOVERY_GUILD_ID=<existing Radar context guild>`
- `HARMONY_RADAR_DISCOVERY_URL=https://<authorized Hub>/api/radar/discoveries`
- `HARMONY_RADAR_DISCOVERY_ENVIRONMENT=production`
- `HARMONY_RADAR_DISCOVERY_SECRET=<dedicated secret of at least 32 characters>`

These are future configuration requirements, not applied settings. They do not enable the previous integration, disable Discord notifications or enable publication. Private Hub Google authentication remains a separate rollout dependency; HMAC does not bypass Google IAM. No hosting or IAM work was performed.

Reuse bounded protocol helpers and SQLite cursor storage under new `discovery-export:*` keys. At most five delivery attempts per poll, fair persistent rotation, 15-second request timeout, size limits, and exponential backoff capped at one hour. Save retry bytes before I/O. Signed acknowledgments bind identity, revision and envelope hash. Failures leave source history and the Discord path intact. No calendar functions are called.

The companion receiver uses a separate discovery collection, never an existing event. Retain original title, publisher and canonical announcement URL. Long summaries are explicitly marked excerpts; full evidence remains in Radar observations. Unsupported/oversized records produce persisted errors instead of fabricated content.

## Verification

`node --test --test-concurrency=1 test/radar*.test.js test/visualTracker.test.js test/manualTrackerCalendar.test.js`

In unchanged inspected source, this focused set has three existing Owner Workspace/navigation assertion failures and one SQLite null-prototype assertion failure. Two optional older cross-repository tests skip without their historical fixtures. Compare the candidate against those exact baseline exceptions. The full repository suite was intentionally not rerun for this narrow assignment.

New cases cover label/confirmation safety, original source fidelity, independent flags, persisted retries/database reopen, concurrent export, mismatched acknowledgment, updates, ignored discoveries, bounded excerpts and existing controls. The companion Hub check runs the actual Radar poll through a localhost HTTP receiver using synthetic announcements and asserts zero calendar entries.
