const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomUUID } = require('node:crypto');
process.env.HARMONY_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'radar-past-')), 'isolated.sqlite');
process.env.HARMONY_RADAR_TRANSLATION_PROVIDER = 'disabled';
const { eligibility } = require('../src/services/radarInboxEligibility');
const store = require('../src/stores/radarStore');
const calendar = require('../src/stores/eventSchedulerStore');
const discord = require('../src/services/radarDiscord');
const owner = require('../src/services/ownerCalendarService');
const { classifyObservation } = require('../src/services/radarClassification');
const { getDb, closeDb } = require('../src/db/sqlite');
const NOW = new Date('2026-12-01T17:00:00Z');
function result(summary, discovery = {}, sources = []) {
  return eligibility({ review_state: 'Needs Review', ...discovery }, [{ title: 'Official announcement', summary, published_at: '2026-11-20', ...sources[0] }, ...sources.slice(1)], { now: NOW });
}
for (const [name, summary, visible] of [
  ['announcement date is not event date', 'The event was announced November 20, 2026.', true],
  ['negated date', 'The event is not on November 30, 2026.', true],
  ['timed ended window', 'Ticket sales: November 20, 2026 at 10:00 KST – November 30, 2026 at 23:59 KST.', false],
  ['timed open window', 'Ticket sales: November 20, 2026 at 10:00 KST – December 13, 2026 at 23:59 KST.', true],
  ['numbered title is not unresolved timing', 'Stray Kids 4th album release. Release: November 30, 2026.', false],
  ['postponed event needs a new date', 'Event: November 30, 2026. The event is postponed.', true],
  ['another event still undated', 'Event: November 30, 2026. Another event will be announced.', true],
  ['historical reference is not current event timing', 'The previous album release was November 30, 2026. New details soon.', true],
  ['yesterday event', 'Event date: November 30, 2026.', false],
  ['today event', 'Event date: December 1, 2026 at 01:00 KST.', true],
  ['future broadcast', 'Broadcast date: December 2, 2026 at 20:00 KST.', true],
  ['past appearance', 'Appearance: November 30, 2026.', false],
  ['past livestream', 'Livestream: November 30, 2026.', false],
  ['old publication and future event', 'Published November 20, 2026. Event date: December 5, 2026.', true],
  ['old publication and unknown event', 'Published November 20, 2026. Event details will follow.', true],
  ['ended ticket window', 'Ticket sales: November 20, 2026 – November 30, 2026.', false],
  ['open ticket window', 'Ticket sales: November 20, 2026 – December 13, 2026.', true],
  ['future application window', 'Applications: December 2, 2026 to December 13, 2026.', true],
  ['ended application window', 'Applications: November 20, 2026 to November 30, 2026.', false],
  ['today deadline', 'Application deadline: December 1, 2026 at 00:01 KST.', true],
  ['past opening without closing', 'Ticket sales open November 20, 2026.', true],
  ['unspecified ticket end', 'Ticket sales: November 20, 2026.', true],
  ['separate opening and deadline', 'Applications open November 20, 2026. Application deadline: November 30, 2026.', false],
  ['shared explicit window year', 'Ticket sales: November 20 – December 13, 2026.', true],
  ['shared explicit ended year', 'Ticket sales: November 20 – November 30, 2026.', false],
  ['compact ISO range', 'Ticket sales: 2026-11-20–2026-11-30.', false],
  ['past + future events', 'Event dates: November 30, 2026 and December 5, 2026.', true],
  ['all event dates past', 'Event dates: November 20, 2026 and November 30, 2026.', false],
  ['more than three dates', 'Event: November 20, 2026. Event: November 21, 2026. Event: November 22, 2026. Event: December 5, 2026.', true],
  ['past release + future event', 'Release: November 20, 2026. Event: December 5, 2026.', true],
  ['Japanese ended window', 'チケット受付：2026年11月20日～2026年11月30日。', false],
  ['Korean future broadcast', '방송: 2026년12월5일.', true],
  ['invalid date', 'Event date: 2026-02-30.', true],
  ['yearless date', 'Event date: November 30.', true],
  ['partial date', 'Event date: 2026-11.', true],
  ['same-month abbreviated endpoint', 'Applications: November 20, 2026 – 30.', false],
  ['year-crossing shared year unclear', 'Applications: December 20 – January 5, 2027.', true],
  ['reverse range', 'Ticket sales: December 20, 2026 – November 30, 2026.', true],
  ['mixed publication and activity', 'Published November 20, 2026 with an event announcement.', true],
  ['multiple date meanings unknown', 'Event: November 30, 2026. New event date to be announced.', true],
  ['unlabelled second date', 'Event: November 30, 2026; December 5, 2026.', true],
]) test('eligibility: ' + name, () => assert.equal(result(summary).visible, visible));

test('Watching keeps preliminary timing, but a definitive ended event expires without changing the Watch decision', () => {
  assert.equal(result('Preliminary event date: November 30, 2026.', { review_state: 'Watching' }).visible, true);
  assert.equal(result('Event date: November 30, 2026. The event has concluded.', { review_state: 'Watching' }).visible, false);
  assert.equal(result('Event date: November 30, 2026. Additional event dates to be announced.', { review_state: 'Watching' }).visible, true);
});

test('owner operating day reuses Eastern presentation timezone and Today remains eligible across UTC midnight and DST seasons', t => {
  const previous = process.env.TZ; t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  process.env.TZ = 'UTC';
  for (const [now, date] of [['2026-12-01T02:00:00Z', '2026-11-30'], ['2026-07-01T02:00:00Z', '2026-06-30']]) {
    const d = { review_state: 'Needs Review', event_date: date };
    const before = { ...d };
    const r = eligibility(d, [], { now: new Date(now) });
    assert.equal(r.today, date); assert.equal(r.visible, true); assert.deepEqual(d, before);
  }
  assert.equal(eligibility({ event_date: '2026-11-30' }, [], { now: new Date('2026-12-01T05:00:00Z') }).visible, false);
  process.env.TZ = 'Asia/Tokyo';
  assert.equal(eligibility({ event_date: '2026-11-30' }, [], { now: new Date('2026-12-01T02:00:00Z') }).visible, true);
});

test('published/discovered timestamps and translation-like metadata never provide action dates; canonical official zone stays unchanged', () => {
  const d = { review_state: 'Needs Review', created_at: '2026-01-01', summary: 'Details to follow' };
  assert.equal(eligibility(d, [{ title: 'Update', summary: 'Details soon', published_at: '2026-01-01', metadata: '{"translated_summary":"Event: November 30, 2026"}' }], { now: NOW }).visible, true);
  const timed = { event_at: '2026-11-30T16:00:00Z', event_timezone: 'Asia/Tokyo' }; // December 1 in official zone
  assert.equal(eligibility(timed, [], { now: NOW }).visible, true); assert.equal(timed.event_timezone, 'Asia/Tokyo');
});

test('supporting current future action prevents suppression; retired source snapshots do not override current evidence', () => {
  assert.equal(result('Event: November 30, 2026.', {}, [{}, { title: 'Event', summary: 'Event: December 5, 2026.', active: 1 }]).visible, true);
  assert.equal(result('Event: November 30, 2026.', {}, [{ active: 1 }, { title: 'Event', summary: 'Event: December 5, 2026.', active: 0 }]).visible, false);
});

test('oversized/incomplete inspection stays reviewable instead of hiding a later future action', () => {
  assert.equal(result('Event: November 30, 2026. ' + 'Source text '.repeat(6000) + 'Event: December 5, 2026.').visible, true);
});

function fixture(summary = 'Event: November 30, 2026.') {
  const guildId = randomUUID(), messages = [], deleted = [];
  store.saveSettings(guildId, 'radar');
  store.ensureSources(guildId, [{ key: 'jype-notice', accountId: 'official', url: 'https://straykids.jype.com/' }]);
  const source = store.listSources(guildId)[0];
  const item = { id: 'notice', title: 'Official announcement', summary, url: 'https://straykids.jype.com/notice/123', publishedAt: '2026-11-20' };
  const { discovery } = store.ingest(source, item, classifyObservation(source, item));
  let next = 0;
  const channel = { id: 'radar', isTextBased: () => true, messages: { fetch: async q => {
    if (q.message) { const m = messages.find(m => m.id === q.message); if (!m) throw Object.assign(new Error('Gone'), { code: 10008 }); return m; }
    return new Map(messages.slice().reverse().map(m => [m.id, m]));
  } }, send: async body => {
    const m = { id: String(++next), author: { id: 'harmony' }, body, createdTimestamp: Date.now(),
      get components() { return m.body.components; }, edit: async body => { m.body = body; return m; },
      delete: async () => { deleted.push(m.id); messages.splice(messages.indexOf(m), 1); } };
    messages.push(m); return m;
  } };
  const guild = { id: guildId, channels: { cache: new Map([['radar', channel]]) } };
  const client = { user: { id: 'harmony' }, guilds: { cache: new Map([[guildId, guild]]) } };
  const sync = date => discord.syncRadarChannel(client, guildId, { now: new Date(date || NOW) });
  return { source, item, discovery, guildId, channel, client, messages, deleted, sync };
}

test('yesterday discovery is persisted/deduplicated but never delivered; today and future discovery are delivered without translation', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Eligibility must never call any provider'));
  for (const [summary, expected] of [['Event: November 30, 2026.', 0], ['Event: December 1, 2026.', 1], ['Event: December 5, 2026.', 1], ['Details soon.', 1]]) {
    const f = fixture(summary); const before = store.supportingSources(f.discovery.id);
    await f.sync(); assert.equal(f.messages.length, expected);
    const same = store.ingest(f.source, f.item, classifyObservation(f.source, f.item)); assert.equal(same.discovery.id, f.discovery.id);
    assert.deepEqual(store.supportingSources(f.discovery.id), before);
    assert.equal(store.getDiscovery(f.guildId, f.discovery.id).review_state, 'Needs Review');
  }
});

test('normal bounded sync expires old cards without changing observations, Watch, Ignore, translation cache or calendar history', async () => {
  const f = fixture(); store.setReviewState(f.guildId, f.discovery.id, 'Watching');
  const eventId = calendar.createCalendarEvent({ guildId: f.guildId, calendarType: 'stray_kids', title: 'Historical event', eventDate: '2026-11-30', allDay: true, category: 'content', createdBy: 'owner' });
  await f.sync('2026-11-30T17:00:00Z'); assert.equal(f.messages.length, 1);
  const before = { discovery: store.getDiscovery(f.guildId, f.discovery.id), source: store.supportingSources(f.discovery.id), event: calendar.getEvent(f.guildId, eventId), cache: getDb().prepare('SELECT * FROM radar_translations').all() };
  closeDb(); await f.sync(); assert.equal(f.messages.length, 0); assert.equal(f.deleted.length, 1); await f.sync(); assert.equal(f.messages.length, 0);
  assert.deepEqual(store.getDiscovery(f.guildId, f.discovery.id), before.discovery);
  assert.deepEqual(store.supportingSources(f.discovery.id), before.source); assert.deepEqual(calendar.getEvent(f.guildId, eventId), before.event);
  assert.deepEqual(getDb().prepare('SELECT * FROM radar_translations').all(), before.cache);
  assert.equal(store.existingDelivery(f.discovery.id, 'radar'), null);
  store.setReviewState(f.guildId, f.discovery.id, 'Ignored');
  store.ingest(f.source, { ...f.item, summary: 'Event: December 5, 2026.' }, classifyObservation(f.source, f.item));
  await f.sync(); assert.equal(f.messages.length, 0); assert.equal(store.getDiscovery(f.guildId, f.discovery.id).review_state, 'Ignored');
});

test('source edit can restore a suppressed Watching item with the same discovery identity and future evidence', async () => {
  const f = fixture(); store.setReviewState(f.guildId, f.discovery.id, 'Watching'); await f.sync(); assert.equal(f.messages.length, 0);
  const updated = store.ingest(f.source, { ...f.item, summary: 'Event date: December 5, 2026.' }, classifyObservation(f.source, { ...f.item, summary: 'Event date: December 5, 2026.' }));
  assert.equal(updated.discovery.id, f.discovery.id); await f.sync(); assert.equal(f.messages.length, 1);
  assert.equal(store.getDiscovery(f.guildId, f.discovery.id).review_state, 'Watching');
});

test('Calendar Manager Suggestions uses identical read-only eligibility without creating another queue', () => {
  const f = fixture(); const before = store.listDiscoveries(f.guildId);
  assert.equal(owner.suggestions(f.guildId, { now: NOW }).length, 0);
  assert.equal(owner.suggestions(f.guildId, { now: new Date('2026-11-30T17:00:00Z') }).length, 1);
  assert.deepEqual(store.listDiscoveries(f.guildId), before);
});

test('expired message cleanup is bounded and resumes on the next normal sync', async () => {
  const f = fixture();
  for (let n = 0; n < 24; n++) {
    const item = { ...f.item, id: 'notice-' + n, url: f.item.url + '/' + n };
    store.ingest(f.source, item, classifyObservation(f.source, item));
  }
  await f.sync('2026-11-30T17:00:00Z'); await f.sync('2026-11-30T17:00:00Z'); assert.equal(f.messages.length, 25);
  await f.sync(); assert.equal(f.messages.length, 5); await f.sync(); assert.equal(f.messages.length, 0);
  assert.equal(store.listDiscoveries(f.guildId).length, 25);
});

test.after(() => closeDb());

test('Watching preliminary item stays visible until confirmed past evidence, then can reappear on an actual future-date edit', async () => {
  const f = fixture('Preliminary event date: November 30, 2026.');
  store.setReviewState(f.guildId, f.discovery.id, 'Watching'); await f.sync(); assert.equal(f.messages.length, 1);
  for (const [summary, expected] of [['Event date: November 30, 2026. The event has concluded.', 0], ['Event date: December 5, 2026.', 1]]) {
    const item = { ...f.item, summary }; const result = store.ingest(f.source, item, classifyObservation(f.source, item));
    assert.equal(result.discovery.id, f.discovery.id); await f.sync(); assert.equal(f.messages.length, expected);
    assert.equal(store.getDiscovery(f.guildId, f.discovery.id).review_state, 'Watching');
  }
});

test('failed past-card deletion retries while future deliveries continue, without marking it Ignored', async () => {
  const f = fixture(); await f.sync('2026-11-30T17:00:00Z');
  const m = f.messages[0], remove = m.delete;
  m.delete = async () => { throw Object.assign(new Error('Permission denied'), { code: 50013 }); };
  const item = { ...f.item, id: 'future', url: f.item.url + '/future', summary: 'Event: December 5, 2026.' };
  const future = store.ingest(f.source, item, classifyObservation(f.source, item)).discovery;
  await f.sync(); assert.equal(f.messages.length, 2); assert.ok(store.existingDelivery(future.id, 'radar')?.message_id);
  assert.equal(store.getDiscovery(f.guildId, f.discovery.id).review_state, 'Needs Review');
  m.delete = remove; await f.sync(); assert.equal(f.messages.length, 1); assert.equal(f.messages.includes(m), false);
});
