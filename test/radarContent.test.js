const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomUUID } = require('node:crypto');
process.env.HARMONY_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'radar-content-')), 'isolated.sqlite');
process.env.HARMONY_RADAR_TRANSLATION_PROVIDER = 'disabled';
const { contentIdentity, contentLabel } = require('../src/services/radarContent');
const { classifyObservation } = require('../src/services/radarClassification');
const { eligibility } = require('../src/services/radarInboxEligibility');
const { calendarPrefill } = require('../src/services/radarCalendarPrefill');
const { compactTiming } = require('../src/services/radarChannelPresentation');
const store = require('../src/stores/radarStore');
const discord = require('../src/services/radarDiscord');
const owner = require('../src/services/ownerCalendarService');
const { pollSource } = require('../src/services/radarService');
const { getDb, closeDb } = require('../src/db/sqlite');
const facts = require('./fixtures/radar/sony-published-video-facts.json').items;
const now = new Date('2026-12-04T10:31:00Z');
const original = item => ({ ...item, provider: 'sony-info', canonical_url: item.url, published_at: item.publishedAt });
const visible = (source, discovery = {}, at = now) => eligibility({ review_state: 'Needs Review', ...discovery }, [source], { now: at }).visible;
test.after(() => closeDb());

for (const item of facts) test('official historical source facts: ' + item.id, t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('No translation/network needed'));
  const source = original(item), before = JSON.stringify(source);
  assert.equal(visible(source), false);
  assert.deepEqual(calendarPrefill({}, source), { date: '', time: '', timezone: '' });
  assert.equal(classifyObservation(source, item).eligibility, 'Unknown');
  assert.doesNotMatch(JSON.stringify(compactTiming({}, source)), /Nov 25/);
  assert.equal(JSON.stringify(source), before);
  if (item.id === '588831' || item.id === '588865') assert.equal(contentIdentity(source).label, 'Music Video Teaser');
  else assert.equal(contentIdentity(source).label, 'YouTube Short · Behind the Scenes / Making-of');
});
for (const [title, label] of [
  ['SUIATSU Music Video Teaser 2', 'Music Video Teaser'],
  ['SUIATSU Music Video', 'Music Video'],
  ['SUIATSU Music Video Making Movie', 'Behind the Scenes / Making-of'],
  ['RUN IT Behind-the-scenes', 'Behind the Scenes / Making-of'],
  ['RUN IT Dance Practice', 'Dance Practice'],
  ['RUN IT Performance Video', 'Performance Video'],
  ['Official livestream', 'Livestream'],
  ['TV appearance announcement', 'Television Appearance'],
  ['뮤직비디오 티저', 'Music Video Teaser'],
  ['ダンスプラクティス', 'Dance Practice'],
  ['An unexpected moment', 'Other Video / Unclassified Content'],
]) test('evidence-based content label: ' + title, () => {
  const source = { provider: 'youtube-uploads', title, canonical_url: 'https://www.youtube.com/watch?v=ABCDEFGHIJK' };
  assert.equal(contentIdentity(source).label, label);
});
test('Short requires explicit platform/source evidence, never duration, vertical image or casual title', () => {
  const base = { provider: 'youtube-uploads', title: 'We were like baby', canonical_url: 'https://www.youtube.com/watch?v=ABCDEFGHIJK', metadata: { duration: 15, width: 1080, height: 1920 } };
  assert.equal(contentIdentity(base).label, 'Other Video / Unclassified Content');
  assert.equal(contentIdentity({ ...base, canonical_url: 'https://www.youtube.com/shorts/ABCDEFGHIJK' }).label, 'YouTube Short');
  assert.equal(contentIdentity({ ...base, title: 'A new moment #Shorts' }).label, 'YouTube Short');
  assert.equal(contentIdentity({ ...base, canonical_url: 'https://youtube.com.evil.test/shorts/ABCDEFGHIJK', provider: 'sony-info' }).label, null);
  const links = ['https://youtube.com/shorts/ABCDEFGHIJK', 'https://youtu.be/LMNOPQRSTUV'];
  assert.equal(contentIdentity({ title: 'Official video', metadata: { links } }).label, 'Other Video / Unclassified Content');
  assert.equal(contentIdentity({ title: 'Fan meeting notice', metadata: { links: links.slice(0, 1) } }).label, null);
});
test('generic news never becomes video from a promotional footer; Official Announcement replaces internal broad label', () => {
  const source = { provider: 'sony-info', title: 'Official notice', summary: 'Please read this notice. Track list: Music Video Making Movie.' };
  assert.equal(contentLabel({ category: 'Announcement' }, source), 'Official Announcement');
  assert.equal(contentLabel({ category: 'Unknown' }, source), 'Unknown');
});
test('publication freshness is independent of ingestion time, future promotion and local restart', () => {
  const source = original(facts[0]);
  assert.equal(visible({ ...source, discovered_at: now.toISOString(), updated_at: now.toISOString() }), false);
  assert.equal(visible({ ...source, summary: 'The teaser is now available.' }), false);
  assert.equal(visible({ ...source, summary: 'Album release: January 5, 2027.' }), false);
  assert.equal(visible({ ...source, published_at: '2026-12-04' }), true);
  assert.equal(visible({ ...source, published_at: '2026-11-27' }), true); // full seven-day catch-up remains
  assert.equal(visible({ ...source, published_at: '2026-11-26' }), false);
  assert.equal(visible({ ...source, published_at: null }), true);
  assert.equal(visible({ ...source, published_at: 'not-a-date' }), true);
  assert.equal(visible(source, {}, new Date('2026-12-04T02:00:00Z')), false);
});
test('old source retains genuine future activity, uncertain scheduling and consequential change notices', () => {
  const source = original(facts[0]);
  for (const summary of ['Livestream: December 8, 2026 at 20:00 JST.',
    'Ticket sales: November 20, 2026 – December 13, 2026.',
    'Event details to follow.', 'The concert is rescheduled.', 'The broadcast is cancelled.',
    'Replay is now available.', 'Ticket application details to follow.', 'Video premiere in December 2026, exact date unconfirmed.', '公演は延期となりました。', '공연 취소 안내']) assert.equal(visible({ ...source, summary }), true, summary);
  const future = { ...source, summary: 'Livestream: December 8, 2026 at 20:00 JST.' };
  assert.deepEqual(calendarPrefill({}, future), { date: '2026-12-08', time: '20:00', timezone: 'Asia/Tokyo' });
  assert.equal(classifyObservation(future, { ...future, url: future.canonical_url }).eligibility, 'Potential');
  assert.equal(visible({ title: 'Official announcement', summary: 'More details later', published_at: '2020-01-01' }), true);
});
test('surprise Short stays reviewable without being suggested as an event; owner correction remains authoritative', () => {
  const source = { provider: 'youtube-uploads', title: 'A surprise #Shorts', canonical_url: 'https://youtube.com/shorts/ABCDEFGHIJK', published_at: '2026-12-04', summary: 'A new moment. Album release: November 25, 2026.' };
  assert.equal(visible(source), true);
  assert.equal(classifyObservation(source, { ...source, url: source.canonical_url }).eligibility, 'Unknown');
  assert.deepEqual(calendarPrefill({}, source), { date: '', time: '', timezone: '' });
  assert.deepEqual(calendarPrefill({ event_date: '2026-12-10' }, source), { date: '2026-12-10', time: '', timezone: '' });
});
test('owner Ignore, Watch and linked-event decisions survive historical-content handling', () => {
  const source = original(facts[0]);
  assert.equal(visible(source, { review_state: 'Ignored' }), false);
  assert.equal(visible(source, { review_state: 'Watching' }), true);
  assert.equal(visible(source, { handoff_result: '{"kind":"event","event_id":1}' }), true);
  assert.equal(visible({ ...source, summary: 'Event: November 25, 2026.' }, { review_state: 'Watching' }), false);
});

function fixture(item = facts[0]) {
  const guildId = randomUUID(), messages = [];
  store.saveSettings(guildId, 'radar');
  store.ensureSources(guildId, [{ key: 'sony-info', accountId: 'StrayKids', url: 'https://www.sonymusic.co.jp/' }]);
  const source = store.listSources(guildId)[0];
  let sends = 0, edits = 0;
  const channel = { id: 'radar', isTextBased: () => true, messages: { fetch: async q => {
    if (q.message) { const m = messages.find(m => m.id === q.message); if (!m) throw Object.assign(new Error('Gone'), { code: 10008 }); return m; }
    return new Map(messages.map(m => [m.id, m]));
  } }, send: async body => {
    const m = { id: String(++sends), author: { id: 'harmony' }, createdTimestamp: now.getTime(), body,
      get components() { return m.body.components; }, edit: async body => { edits++; m.body = body; return m; },
      delete: async () => messages.splice(messages.indexOf(m), 1) };
    messages.push(m); return m;
  } };
  const guild = { channels: { cache: new Map([['radar', channel]]) } };
  const client = { user: { id: 'harmony' }, guilds: { cache: new Map([[guildId, guild]]) } };
  const ingest = value => store.ingest(source, value, classifyObservation(source, value));
  return { guildId, source, item, messages, ingest, stats: () => ({ sends, edits }),
    sync: at => discord.syncRadarChannel(client, guildId, { now: at || now }) };
}
test('actual catch-up/poll → retention → eligibility suppresses historical content without losing evidence or calendar history', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('No external calls allowed'));
  const f = fixture();
  const adapter = { fetchItems: async () => ({ items: facts, continuation: true }) };
  await pollSource(f.source, adapter, { now });
  const before = store.listDiscoveries(f.guildId);
  assert.equal(before.length, 4);
  const observations = before.map(d => store.supportingSources(d.id));
  const events = getDb().prepare('SELECT * FROM scheduled_events').all();
  const bridge = getDb().prepare('SELECT * FROM tracker_workspace_inbox').all();
  await f.sync(); assert.equal(f.messages.length, 0);
  closeDb();
  await pollSource(store.listSources(f.guildId)[0], adapter, { now: new Date('2026-12-04T11:00:00Z') });
  await f.sync(); assert.equal(f.messages.length, 0);
  assert.deepEqual(store.listDiscoveries(f.guildId), before);
  assert.deepEqual(before.map(d => store.supportingSources(d.id)), observations);
  assert.deepEqual(getDb().prepare('SELECT * FROM scheduled_events').all(), events);
  assert.deepEqual(getDb().prepare('SELECT * FROM tracker_workspace_inbox').all(), bridge);
});
test('restart/repeated polling and classification edits reuse the same persisted delivery; aging deletes only the card', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('No translation calls'));
  const item = { ...facts[0], publishedAt: '2026-12-04' }, f = fixture(item);
  const { discovery } = f.ingest(item);
  await f.sync(); assert.equal(f.stats().sends, 1);
  const ref = store.existingDelivery(discovery.id, 'radar');
  const body = f.messages[0].body;
  assert.equal(body.embeds[0].toJSON().fields.find(x => x.name === 'Category').value, 'New Announcement · Unclassified');
  assert.ok(body.components[0].toJSON().components.some(b => b.label === 'Add to Calendar' && !b.disabled));
  closeDb(); await f.sync(); f.ingest(item); await f.sync();
  assert.equal(f.stats().sends, 1); assert.equal(store.existingDelivery(discovery.id, 'radar').message_id, ref.message_id);
  f.ingest({ ...item, title: 'SUIATSU Music Video Making Movie' }); await f.sync();
  assert.equal(f.stats().sends, 1); assert.ok(f.stats().edits >= 1);
  await f.sync(new Date('2026-12-12T17:00:00Z')); assert.equal(f.messages.length, 0);
  assert.equal(store.getDiscovery(f.guildId, discovery.id).id, discovery.id);
  assert.equal(store.supportingSources(discovery.id)[0].item_id, item.id);
});

test('explicit future video release/premiere remains useful; unscheduled performance is not a livestream', () => {
  for (const summary of ['Music video release: December 8, 2026 at 20:00 KST.', 'Premiere: December 8, 2026 at 20:00 KST.']) {
    const source = { ...original(facts[0]), summary };
    assert.equal(visible(source), true);
    assert.deepEqual(calendarPrefill({}, source), { date: '2026-12-08', time: '20:00', timezone: 'Asia/Seoul' });
  }
  assert.equal(contentIdentity({ title: 'RUN IT live Performance Video' }).label, 'Performance Video');
});
test('late retained cancellation evidence is inspected beyond the short classification context', () => {
  const source = { ...original(facts[0]), metadata: { timingText: 'Neutral source details. '.repeat(800) + 'The event is cancelled.' } };
  assert.equal(visible(source), true);
});
test('freshness cutoff uses the owner civil day across UTC midnight', () => {
  const source = { ...original(facts[0]), published_at: '2026-11-26' };
  assert.equal(visible(source, {}, new Date('2026-12-04T02:00:00Z')), true); // still December 3 Eastern
  assert.equal(visible(source, {}, new Date('2026-12-04T05:00:00Z')), false);
});

test('Calendar Manager excludes unscheduled content from suggestions while Radar/manual Add remain available', async () => {
  const item = { ...facts[0], title: 'A surprise YouTube Short', publishedAt: '2026-12-04', summary: 'Album release: January 5, 2027.' };
  const f = fixture(item), { discovery } = f.ingest(item);
  await f.sync(); assert.equal(f.messages.length, 1);
  assert.equal(owner.suggestions(f.guildId, { now }).length, 0);
  const body = f.messages[0].body;
  assert.ok(body.components[0].toJSON().components.some(b => b.label === 'Add to Calendar' && !b.disabled));
  f.ingest({ ...item, summary: 'Premiere: December 8, 2026 at 20:00 KST.' });
  assert.equal(owner.suggestions(f.guildId, { now })[0].id, discovery.id);
  store.setReviewState(f.guildId, discovery.id, 'Ignored');
  assert.equal(owner.suggestions(f.guildId, { now }).length, 0);
});
