# Moderator scheduling — Q review

## Problem and resulting workflow

Discord permits moderators to create community Scheduled Events, while Harmony's
review picker, reconciliation actions, Schedule Manager, slash command and
follow-up controls previously required Manage Server/Administrator. Creating a
Discord event therefore did not give its moderator access to the approval step
that adds it to Harmony's existing community schedule.

`/harmony-schedule review` now opens a private, creator-scoped review picker.
Moderators can approve their own native Discord event through the existing
Add to Calendar flow. The same private response offers Create Community Event,
Manage My Community Events and Cancel My Event, without requiring access to an
admin control channel. Moderators can also use the existing create, list, update
and cancel subcommands for their own community events. List includes events
without announcements. The existing edit panel includes an event-scoped
Publish / Refresh Schedule action: its calendar and month come from the owned
stored event, not caller-supplied destination or month parameters.

Approval reuses the current reconciliation records, duplicate protection,
calendar store, publication messages and announcement flows. Existing published
months refresh automatically. Event-scoped publication also supports an event's
month that has not yet been posted, using the already configured community
calendar destination. No second calendar or destination configuration is created.

## Authorization boundaries

`communityEventAuthorization` is used by the command, every Schedule Manager
interaction, existing announcement/cancellation controls and native-adoption
service entry points. Hiding a picker option is never the authorization boundary.

- Moderator and admin identity uses existing saved staff role IDs. When no staff
  ID is configured, only one unambiguous guild role named exactly Skijigi or
  Topline is accepted. Configured IDs override names. No staff mapping is written.
- Existing server-owner/Manage Server/Administrator access is preserved. Topline
  retains community scheduling oversight across creators.
- Moderator event mutations require the current interaction's moderator role,
  the same guild, `calendar_type = community` and matching persisted `created_by`.
  Missing/unknown ownership is denied; it is never inferred from a title.
- Native review/approval forces a fresh Discord event fetch and verifies its
  creator. A bot-created native event requires an existing Harmony link owned by
  that moderator. Missing identity, lookup failures and cross-server events deny.
- Native linking checks both the Discord creator and the target Harmony owner.
  Same-title matches owned by others are not offered or adopted. New native
  imports retain the original Discord creator, including when an admin approves.
  Existing ownership rows are not migrated or rewritten.
- Recurring operations verify the entire active series before allowing a
  moderator mutation. Mixed-owner series require admin oversight.
- Ownership and role checks run again on buttons, select values, modal submits,
  announcement configuration, scope selection, cancellation and publication.
  Draft keys remain scoped by guild, actor and event.
- Birthdays, discovery settings, shared title maintenance, calendar destinations,
  manager/workspace installation, bulk month publication and admin workspaces
  remain unavailable to moderators. Unknown actions fail closed.
- Official Stray Kids Radar/candidate/Owner Workspace permissions keep their
  existing checks. No global admin authorization or unrelated moderator permission
  is changed.

The slash command no longer requires Manage Server for Discord visibility and is
disabled in DMs. Its subcommands still enforce server-side access independently;
ordinary members cannot use scheduling or settings. Existing Discord command
permission overrides, if present, may still hide the command and must be checked
by an admin after an approved deployment. Do not grant moderators Manage Server.

## Verification

All tests use local SQLite and mocked Discord boundaries. No live calendar,
production database, Discord API publication or integration activation is used.

The added ownership suite covers positive creation/review/approval/publication,
repeat approval, creator attribution, edits/rescheduling, owned series
cancellation, admin oversight, role revocation, unknown ownership, configured-role
precedence, same-title collisions, forged buttons/selects/modals/native links,
wrong guild/native identity, backend calls without actor context, pending
announcement preservation, and denial of unrelated/admin/official controls.

The existing command schema expectation includes the new review subcommand.
Seven existing direct native-adoption test fixtures now provide explicit admin
permissions because that service entry point now enforces authorization; their
behavior assertions are unchanged. No tests are disabled or skipped.

Results against unchanged main `aa7a0b210e13cebbd0c3531a1a0f003a3d457a74`:

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| New ownership regression suite | 41 | 0 | 0 |
| Focused command, ownership, store and scheduling phases | 62 | 0 | 0 |
| Broader scheduler regression suite | 191 | 3 | 0 |
| Full sequential, proposed change | 1437 | 9 | 0 |
| Full sequential, unchanged main | 1396 | 9 | 0 |

The three broader scheduler failures are the existing manager-panel expectations.
The full runs have identical nine failing test names, with no new failures:

- production-sized YouTube description renders a bounded preview and approves through the real inbox path
- dismissal and approval remove only resolved candidates from the visibly refreshed pending count
- manager panels stay scoped to their calendar
- startup refresh updates only already-configured manager panels
- manager setup and startup refresh clear stale Owner Calendar embeds without replacing panels or publications
- owner-corrected handoff reaches existing target Schedule Manager inbox without publication
- Owner Event Workspace persistence columns migrate independently of Schedule Manager panels
- Ignore refreshes existing Schedule Manager references without changing their panel type
- reclassification of unchanged observations preserves discovery identity and Ignore/Watching/Resolved relationships

Both full runs use the same reviewed Tracker checkout and fixture inputs. Full suites use:

```sh
TRACKER_TEST_SOURCE_DIR=/path/to/reviewed/tracker node --test --test-reporter=tap --test-concurrency=1
```

## Release gate

This branch is for Q review only. No merge, deployment, restart, live setting
change, role change, calendar publication or Tracker activation is authorized.
The separate diagnostic PR is not included in this branch.

After Q review, a separate owner approval must cover merge and deployment:
Harmony's main branch is already connected to Railway auto-deploy. Normal startup
registers the updated slash command. No dependency, environment variable, secret,
database migration, staff-role setup or destination change is required by this
implementation. Existing data, published calendar IDs and scheduler jobs stay in
place. Existing Discord channel access and Harmony's publication permissions are
still required; this code does not grant or change them.

STOP FOR Q REVIEW.
