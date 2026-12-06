# Secure SKZ Calendar diagnostic — Q review

This administrator-access correction is prepared only. No merge, deployment, restart, production query,
Discord message, configuration change or Tracker activation has been performed.

## Implementation

The existing `/harmony-calendar-diagnostic` command uses Harmony's existing authenticated
Discord interaction route. No HTTP endpoint, OAuth flow, shared secret, SSH key,
Railway variable or additional dependency is introduced. The command has no
options and accepts no caller-selected ID, file path, query or operation.

It is permanently scoped in code to this inspection:

- Youtiful STAY server: `1516896083358253338`.
- Expected existing SKZ Calendar channel: `1537014114230997002`.

The command authorizes any current member with effective Discord Administrator
permission in the fixed server. Actual server ownership is not required.
It forces a fresh guild fetch, a fresh actor membership fetch with cache disabled,
and a fresh complete role response before any SQLite or calendar-channel reads.
Permissions are combined from the actor's currently assigned roles plus
@everyone, using only roles in that fresh response. Stale interaction permission
bits, cached member assignments, cached/deleted role permissions and role names
cannot authorize the request. Discord's current guild owner retains implicit
Administrator permission after fresh identity/membership checks.

DMs, other servers, missing/mismatched identities, ordinary members and moderators
without Administrator permission are denied. Manage Server, Manage Events or a
staff-role label alone is insufficient. Fetch failures fail closed with fixed,
secret-safe errors. A 30-second in-memory limit still bounds repeated/concurrent
attempts, including failed authorization. No other Harmony command or global
administrator permission helper is changed.

`calendarDestinationDiagnostic` opens the existing database with Node's
`DatabaseSync(..., { readOnly: true })`. `query_only=ON` applies only to that
separate connection, never Harmony's shared writer. The only table query is a
parameterized SELECT of `calendar_settings.stray_kids_channel_id` for the fixed
server. The connection closes in `finally`. Missing files fail without creation;
missing schemas fail without migration. It never imports the application database
initializer, stores, scheduler, tracker publisher or audit service.

The read-only connection uses the existing `HARMONY_DB_PATH` when configured;
otherwise it resolves the same `data/harmony.sqlite` default as Harmony. The path
is not returned to the caller. The WAL regression verifies that committed WAL
state is visible without changing database/WAL bytes or the live writer's mode.

Discord guild, channel, bot membership and roles are fetched freshly through the
existing bot client. Channel/guild/bot identities and text/announcement channel
type must match. `channel.permissionsFor(botMember)` applies actual discord.js
@everyone/role/member overwrites and Administrator bypass. View Channel, Send
Messages, Embed Links and Read Message History are reported separately; hidden
channels and active member timeouts cannot report publish capability.

Only an ephemeral interaction response is returned, with mentions disabled.
Output is allowlisted: fixed identifiers, saved channel identifier, server/channel
names, match results, four permission booleans and verification availability.
Corrupt database text is not reflected. Raw exceptions, paths, stacks, tokens,
keys, role lists, environment variables and private configuration are omitted.
Unknown checks remain UNVERIFIED/INCOMPLETE, not PASS. A mismatch is reported;
the diagnostic never corrects settings, posts a calendar or publishes a test.

The existing `/harmony-status` audit-producing path is not called or modified.
Radar delivery, calendar publishing, manager controls, Tracker flags, hourly
automation, GitHub bridge and existing authentication behavior remain unchanged.

## Security and regression validation

`test/calendarDestinationDiagnostic.test.js` uses temporary SQLite files and
real discord.js Guild/Channel/Member objects with mocked GET/fetch boundaries.
No production token, database or Discord network call is used.

Coverage includes non-owner Administrator access, effective owner permission,
unauthorized/DM/server rejection before protected reads, current membership/role
grants and revocations, deleted roles retained in cache, fresh identity and
lookup failures, errors with secret markers, no migrations or file
creation, database and WAL byte preservation, mismatched/corrupt destinations,
fresh fetch options, role/everyone/member overrides, hidden channels, missing
permissions, Administrator bypass, timeouts, channel type/identity mismatch,
Discord outages, concurrency/cooldown, ephemeral replies and output allowlisting.

Commands (set `TRACKER_TEST_SOURCE_DIR` to the existing reviewed Tracker checkout):

```sh
node --test --test-reporter=tap --test-concurrency=1 test/calendarDestinationDiagnostic.test.js
node --test --test-reporter=tap --test-concurrency=1
```

Results against unchanged main `fea95986d2b63100f46a7edde8ed33b068fc31e0`:

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Diagnostic + command schema focused suite | 47 | 0 | 0 |
| Full sequential, administrator correction | 1500 | 9 | 0 |
| Full sequential, unchanged main | 1482 | 9 | 0 |

Full runs used matching dependencies, fixtures and the reviewed Tracker checkout,
with separate fresh local SQLite databases and `--test-concurrency=1`. Every
focused case is included in the final full run. All 271 source/test/package/review
document blobs in the baseline matched GitHub. The final nine failures match
unchanged main exactly; no tests were disabled or skipped. They are:

- production-sized YouTube description renders a bounded preview and approves through the real inbox path
- dismissal and approval remove only resolved candidates from the visibly refreshed pending count
- manager panels stay scoped to their calendar
- startup refresh updates only already-configured manager panels
- manager setup and startup refresh clear stale Owner Calendar embeds without replacing panels or publications
- owner-corrected handoff reaches existing target Schedule Manager inbox without publication
- Owner Event Workspace persistence columns migrate independently of Schedule Manager panels
- Ignore refreshes existing Schedule Manager references without changing their panel type
- reclassification of unchanged observations preserves discovery identity and Ignore/Watching/Resolved relationships

## Exact deployment requirements — separate owner approval required

1. Q reviews the exact PR head and test results. Nothing is deployed now.
2. Obtain explicit approval for merge AND deployment/restart. Harmony's Railway
   main-branch auto-deploy is already configured, so merging may trigger deployment.
3. Deploy through the existing Harmony service in project
   `7ec98005-d8dc-415e-aff5-751fe2e53fbc`, environment
   `a6f3868f-4cd8-4a19-80ab-5a8c98eece06`, service
   `21baf7c5-f2ae-4a20-bf91-d5285a1f0c68`. Keep its existing volume at `/app/data`.
   No environment-variable, secret, Firebase, SQLite schema or destination changes
   are needed. Keep the Tracker integration and notification cutover OFF.
4. Normal startup registers the new slash command using the existing command
   registration path. It does NOT run the diagnostic automatically. No new bot
   permission is granted; insufficient existing access is reported as unverified.
5. Any member with current effective Administrator permission in server
   `1516896083358253338` runs `/harmony-calendar-diagnostic` there. Only that
   invoking administrator sees the ephemeral result. No CLI login, token copying
   or new credential is required.
6. Return the actual result for Q review. Do not treat local test IDs/results as
   production proof, and do not change any mismatched saved destination without
   separate approval. This verifies point-in-time permissions, not an actual send.

## Removal

After verification, a separately reviewed cleanup removes the two command
registration lines in `src/index.js` and the new command/service. The normal
command-set registration on that approved cleanup deployment removes the slash
command. No diagnostic state is persisted, so there is no database cleanup or
credential revocation. Until then, the command remains Administrator-only, fixed-scope,
read-only and rate-limited; it grants no calendar publication authority.

STOP FOR Q REVIEW. Deployment is not authorized by this implementation request.
