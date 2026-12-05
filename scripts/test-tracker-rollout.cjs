// Explicit opt-in integration rehearsal. Never uses production endpoints/data.
// Run with local Auth/Firestore emulators and TRACKER_TEST_SOURCE_DIR set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { createRequire, Module } = require('node:module');
const { generateKeyPairSync } = require('node:crypto');

test('controlled official-source rollout rehearsal uses only local services', async t => {
  const root = process.env.TRACKER_TEST_SOURCE_DIR;
  assert.ok(root && path.isAbsolute(root), 'Set TRACKER_TEST_SOURCE_DIR to the reviewed Tracker checkout');
  for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
    assert.match(process.env[key] || '', /^127\.0\.0\.1:\d+$/, key + ' must be a local emulator');
  }
  process.env.HARMONY_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-rollout-')), 'test.sqlite');
  process.env.HARMONY_RADAR_TRANSLATION_PROVIDER = 'disabled';
  const radar = require('../src/stores/radarStore');
  const calendar = require('../src/stores/eventSchedulerStore');
  const inbox = require('../src/stores/trackerWorkspaceStore');
  const { getDb, closeDb } = require('../src/db/sqlite');
  const service = require('../src/services/visualTrackerService');
  const protocol = require('../src/services/visualTrackerProtocol');
  const scheduler = require('../src/services/eventSchedulerService');
  const { pollRadar } = require('../src/services/radarService');
  const { syncRadarChannel } = require('../src/services/radarDiscord');
  const { createBridge, checkReceipt } = await import(pathToFileURL(path.join(root, 'server/bridge.mjs')));
  const { createApi } = await import(pathToFileURL(path.join(root, 'server/http.mjs')));
  const services = await (await import(pathToFileURL(path.join(root, 'test/emulatorServices.mjs')))).emulatorServices();
  t.after(async () => { closeDb(); await services.close(); });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const context = '111111111111111111', target = '222222222222222222';
  const actor = '333333333333333333', calendarId = '444444444444444444', radarId = '555555555555555555';
  const now = new Date('2026-11-20T17:00:00Z'); // Replay a retained real source before its event.
  function channel(id, guildId) {
    const messages = [];
    return { id, guildId, name: 'local-test-only', messagesList: messages, isTextBased: () => true,
      messages: { fetch: async query => {
        if (typeof query === 'string') return messages.find(m => m.id === query);
        if (query.message) return messages.find(m => m.id === query.message);
        return new Map(messages.map(m => [m.id, m]));
      } }, send: async body => {
        const m = { id: String(messages.length + 1), author: { id: 'fake-bot' }, createdTimestamp: now.getTime(), body,
          get components() { return this.body.components; },
          edit: async next => { m.body = next; return m; }, delete: async () => { messages.splice(messages.indexOf(m), 1); } };
        messages.push(m); return m;
      } };
  }
  const calendarChannel = channel(calendarId, target), radarChannel = channel(radarId, context);
  const guild = (id, channels) => ({ id, ownerId: actor, name: 'Local test guild', members: { fetch: async () => ({ permissions: { has: () => true } }) },
    channels: { cache: new Map(channels.map(c => [c.id, c])), fetch: async id => channels.find(c => c.id === id) } });
  const client = { user: { id: 'fake-bot' }, guilds: { cache: new Map([[context, guild(context, [radarChannel])], [target, guild(target, [calendarChannel])]]) } };
  radar.saveSettings(context, radarId, target);
  calendar.setCalendarChannels(target, calendarId, null);
  const env = { HARMONY_VISUAL_TRACKER_ENABLED: 'true', HARMONY_VISUAL_TRACKER_ENVIRONMENT: 'test',
    HARMONY_VISUAL_TRACKER_SECRET: 'local-test-only-'.repeat(3), HARMONY_VISUAL_TRACKER_IMPORT_URL: 'https://tracker.test/api/harmony/discoveries',
    HARMONY_TRACKER_CONTEXT_GUILD_ID: context, HARMONY_VISUAL_TRACKER_OWNER_UID: services.uid,
    HARMONY_VISUAL_TRACKER_OWNER_DISCORD_ID: actor, HARMONY_VISUAL_TRACKER_CALENDAR_CHANNEL_ID: calendarId,
    HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM: pem, HARMONY_VISUAL_TRACKER_MODE: 'mirror' };
  const config = { ...service.config(env), key: publicKey, url: 'https://harmony.test', fingerprint: protocol.hash(publicKey.export({ type: 'spki', format: 'pem' })) };
  let approvalRequests = 0, publisherCalls = 0, loseNextReceipt = false;
  const publish = scheduler.publishMonthlyCalendar;
  t.mock.method(scheduler, 'publishMonthlyCalendar', async (...args) => { publisherCalls++; return publish(...args); });
  const handler = service.handler(client, { env, now: () => now });
  const harmony = http.createServer((req, res) => { if (req.url === '/tracker-calendar/approve') approvalRequests++; return handler(req, res); });
  await new Promise(resolve => harmony.listen(0, '127.0.0.1', resolve));
  t.after(() => harmony.close());
  const localHarmony = 'http://127.0.0.1:' + harmony.address().port;
  const approvalBodies = [];
  const post = async (url, raw, secret) => {
    const u = new URL(url); assert.equal(u.origin, 'https://harmony.test'); approvalBodies.push(raw);
    const response = await fetch(localHarmony + u.pathname, { method: 'POST', headers: protocol.headers(secret, 'POST', u.pathname, raw), body: raw });
    assert.equal(response.status, 200); const receipt = await response.json();
    if (loseNextReceipt) { loseNextReceipt = false; throw Error('simulated lost response after committed publication'); }
    return receipt;
  };
  const bridge = createBridge({ repo: services.repo, authenticate: services.authenticate, configuration: () => config, post });
  const tracker = createApi(bridge, config, { TRACKER_PUBLIC_ORIGIN: 'https://tracker.test' }).listen(0, '127.0.0.1');
  await new Promise(resolve => tracker.once('listening', resolve)); t.after(() => tracker.close());
  const localTracker = 'http://127.0.0.1:' + tracker.address().port, imports = [];
  const fetchImpl = async (_url, options) => { imports.push(options.body); return fetch(localTracker + '/api/harmony/discoveries', options); };
  const official = require('../test/fixtures/radar-timing/official-excerpts.json').find(s => s.id === 'sony-588379');
  const item = { id: official.id, title: official.title, summary: official.summary, publishedAt: official.published_at, url: official.source_url,
    metadata: { timingText: official.summary } }; // Preserve the real adapter's timing-section boundaries.
  const adapter = { key: 'sony-info', accountId: 'official', authority: 'official', url: 'https://www.sonymusic.co.jp/', fetchItems: async () => ({ items: [item] }) };
  const count = () => getDb().prepare('SELECT COUNT(*) n FROM scheduled_events').get().n;
  let id, row, calendarEventId;
  const current = async () => (await services.rows()).get(id);
  async function ownerRequest(operation, body) {
    return fetch(localTracker + '/api/tracker/events/' + id + '/' + operation, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + services.token, origin: 'https://tracker.test' }, body: JSON.stringify(body) });
  }
  async function edit(changes) {
    const e = await current(), response = await ownerRequest('edit', { event: { ...e, ...changes }, version: e.integration.eventVersion });
    assert.equal(response.status, 200, await response.text()); return current();
  }
  async function action(name) {
    const e = await current(); return ownerRequest('action', { action: name, version: e.integration.eventVersion, preview: e });
  }

  await t.test('retained real Sony listening-party source reaches Needs Review without publication', async () => {
    await pollRadar(null, context, { env, adapters: [adapter], fetchImpl, now });
    const rows = await services.rows(); assert.equal(rows.size, 1); [id, row] = [...rows][0];
    assert.equal(row.reviewState, 'Needs Review'); assert.equal(row.integration.status, 'Needs Review');
    assert.equal(row.sourceUrl, official.source_url); assert.equal(row.originalDateTime, '2026-11-24');
    assert.equal(row.originalTimeZone, ''); assert.equal(row.utcTimestampMs, 0);
    assert.equal(approvalRequests, 0); assert.equal(count(), 0);
  });
  await t.test('standalone read-only diagnostic reports saved destination without enabling integration or changing records', () => {
    const { execFileSync } = require('node:child_process');
    const before = JSON.stringify(getDb().prepare('SELECT * FROM calendar_settings').all());
    const output = execFileSync(process.execPath, [path.join(__dirname, 'tracker-destination-readonly.cjs'), '--db', process.env.HARMONY_DB_PATH, '--context', context], { encoding: 'utf8' });
    const saved = JSON.parse(output);
    assert.equal(saved.channelId, calendarId); assert.equal(saved.guildId, target);
    assert.equal(saved.databaseReadOnly, true); assert.equal(saved.discordVerified, false);
    assert.equal(JSON.stringify(getDb().prepare('SELECT * FROM calendar_settings').all()), before);
    assert.equal(count(), 0); assert.equal(approvalRequests, 0);
  });

  // Render the real card without importing production Firebase initialization.
  const req = createRequire(path.join(root, 'package.json'));
  const esbuild = req('esbuild');
  function compile(code, filename) { const m = new Module(filename, module); m.filename = filename; m.paths = req.resolve.paths('react'); m._compile(code, filename); return m.exports; }
  const bundled = await esbuild.build({ entryPoints: [path.join(root, 'src/components/EventCard.tsx')], bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', packages: 'external', write: false,
    plugins: [{ name: 'no-production-firebase', setup(build) {
      build.onResolve({ filter: /services\/harmonyService$/ }, () => ({ path: 'owner-api-disabled-during-render', namespace: 'test-only' }));
      build.onLoad({ filter: /.*/, namespace: 'test-only' }, () => ({ contents: 'export async function trackerAction(){throw Error("render must not call an owner API")}' }));
    } }] });
  const { EventCard } = compile(bundled.outputFiles[0].text, path.join(root, 'rollout-card.cjs'));
  const React = req('react'), { renderToStaticMarkup } = req('react-dom/server');
  const noop = () => {};
  await t.test('real Tracker card renders Needs Review and preserves unknown time', async () => {
    const html = renderToStaticMarkup(React.createElement(EventCard, { event: { ...row, id }, canManage: true, isBusy: false,
      onVerify: noop, onApprove: noop, onIgnoreToggle: noop, onEdit: noop, onPrepareRadar: noop }));
    assert.match(html, /Needs Review/); assert.match(html, /Date only|Time needs verification|Time not set|needs verification/i);
  });
  await t.test('one website approval sends exactly one request and verifies the signed receipt', async () => {
    await edit({ title: 'Spotify x Stray Kids SUIATSU DEEP DIVE Listening Party', notes: 'Retained official excerpt, replayed only in local test services.' });
    const response = await action('approve'); assert.equal(response.status, 200, await response.text());
    row = await current(); assert.equal(row.integration.status, 'Published to Calendar');
    assert.equal(approvalRequests, 1); assert.equal(publisherCalls, 1); assert.equal(count(), 1);
    calendarEventId = row.integration.receipt.calendar_event_id;
    checkReceipt(row.integration.receipt, approvalBodies[0], config, JSON.parse(approvalBodies[0]));
    assert.equal(row.integration.receipt.destination.channelId, calendarId);
    assert.equal(calendar.getEvent(target, calendarEventId).all_day, 1);
    assert.equal(inbox.waiting(context).length, 0);
  });
  await t.test('exact duplicate imports and repeat approval create neither another request nor another event', async () => {
    const raw = imports[0];
    const response = await fetch(localTracker + '/api/harmony/discoveries', { method: 'POST', headers: protocol.headers(config.secret, 'POST', '/api/harmony/discoveries', raw), body: raw });
    assert.equal(response.status, 200); assert.equal((await services.rows()).size, 1);
    assert.equal((await action('approve')).status, 200); assert.equal(approvalRequests, 1); assert.equal(count(), 1);
  });
  await t.test('owner-edited synthetic reschedule and lost-response retry keep the same event and immutable request', async () => {
    // Fault scenario only: this is NOT a claim of a real Sony rescheduling.
    await edit({ originalDateTime: '2026-11-25T20:00', originalTimeZone: 'Asia/Seoul', status: 'Rescheduled', notes: 'Synthetic local owner-edit/failure scenario.' });
    loseNextReceipt = true; const failed = await action('approve'); assert.equal(failed.status, 409);
    row = await current(); assert.equal(row.integration.status, 'Delivery Failed'); assert.equal(count(), 1);
    assert.equal(calendar.getEvent(target, calendarEventId).event_at, '2026-11-25T11:00:00.000Z');
    const retried = await action('retry'); assert.equal(retried.status, 200, await retried.text());
    row = await current(); assert.equal(row.integration.receipt.calendar_event_id, calendarEventId);
    assert.equal(approvalBodies[1], approvalBodies[2]); assert.equal(count(), 1); assert.equal(publisherCalls, 2);
    assert.equal(row.integration.status, 'Published to Calendar');
  });
  await t.test('cancellation requires an explicit owner action and retains the same event identity', async () => {
    await edit({ status: 'Canceled', notes: 'Synthetic local cancellation scenario.' });
    const before = approvalRequests; const denied = await action('approve'); assert.equal(denied.status, 409); assert.equal(approvalRequests, before);
    const response = await action('cancel'); assert.equal(response.status, 200, await response.text());
    row = await current(); assert.equal(row.integration.status, 'Canceled on Calendar');
    assert.equal(row.integration.receipt.calendar_event_id, calendarEventId); assert.equal(count(), 1);
    assert.ok(getDb().prepare('SELECT cancelled_at FROM scheduled_events WHERE id=?').get(calendarEventId).cancelled_at);
  });
  await t.test('mirror mode retains real Radar Discord card delivery and blocks unproven cutover', async () => {
    assert.equal(service.suppressDiscord(radar.listDiscoveries(context)[0], env), false);
    await syncRadarChannel(client, context, { now }); assert.equal(radarChannel.messagesList.length, 1);
    const cutover = { ...env, HARMONY_VISUAL_TRACKER_MODE: 'tracker-only' };
    assert.equal(service.suppressDiscord(radar.listDiscoveries(context)[0], cutover), false);
  });
  await t.test('actual frontend timezone formatter displays Eastern winter/summer and date-only correctly', () => {
    const b = esbuild.buildSync({ entryPoints: [path.join(root, 'src/utils/timezone.ts')], bundle: true, platform: 'node', format: 'cjs', write: false });
    const ui = compile(b.outputFiles[0].text, path.join(root, 'rollout-timezone.cjs'));
    assert.equal(ui.formatInEasternTime(ui.zonedDateTimeToUtcMs('2026-11-25T20:00', 'Asia/Seoul')).timeLine, '6:00 AM EST');
    assert.equal(ui.formatInEasternTime(ui.zonedDateTimeToUtcMs('2026-07-20T20:00', 'Asia/Seoul')).timeLine, '7:00 AM EDT');
    assert.equal(ui.formatOriginalTimeDisplay('2026-11-24', ''), '2026-11-24 · Date only');
  });
});
