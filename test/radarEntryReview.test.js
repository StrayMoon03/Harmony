const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomUUID } = require('node:crypto');
process.env.HARMONY_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'radar-entry-')), 'test.sqlite');
process.env.HARMONY_RADAR_TRANSLATION_PROVIDER = 'disabled';
const store = require('../src/stores/radarStore');
const calendar = require('../src/stores/eventSchedulerStore');
const discord = require('../src/services/radarDiscord');
const scheduler = require('../src/services/eventSchedulerService');
const owner = require('../src/services/ownerCalendarService');
const translation = require('../src/services/radarTranslationService');
const { getDb, closeDb } = require('../src/db/sqlite');
function fixture(patch = {}, provider = 'sony-info') {
  const guildId = randomUUID(), targetId = randomUUID(), messages = [];
  const member = { permissions: { has: () => true } };
  const channel = { id: 'radar', isTextBased: () => true, messages: { fetch: async query => query.message ? messages.find(m => m.id === query.message) : new Map() },
    send: async body => { const m = { id: String(messages.length + 1), author: { id: 'bot' }, body, edit: async body => { m.body = body; return m; }, delete: async () => { messages.splice(messages.indexOf(m), 1); } }; messages.push(m); return m; } };
  const guild = { id: guildId, ownerId: 'owner', members: { fetch: async () => member }, channels: { cache: new Map([['radar', channel]]) } };
  const target = { id: targetId, ownerId: 'owner', members: { fetch: async () => member }, channels: { cache: new Map(), fetch: async () => null } };
  const client = { user: { id: 'bot' }, guilds: { cache: new Map([[guildId, guild], [targetId, target]]) } };
  store.saveSettings(guildId, 'radar', targetId);
  store.ensureSources(guildId, [{ key: provider, accountId: 'official', url: 'https://www.sonymusic.co.jp/' }]);
  const source = store.listSources(guildId)[0];
  const item = { id: 'item', title: 'Stray Kids JAPAN 4th Mini Album SUIATSU リリース記念グッズ 通信販売スタート！',
    summary: '記念グッズの通信販売が始まります。' + '詳細情報を確認してください。'.repeat(150), url: 'https://www.sonymusic.co.jp/artist/StrayKids/info/123', publishedAt: '2026-11-20', metadata: { images: ['https://cdn.example.org/poster.jpg'] }, ...patch };
  const { discovery } = store.ingest(source, item, { category: 'Release', confidence: 'rule-based', eligibility: 'Potential', members: [], reason: 'Review', correlationKey: null });
  return { guild, target, client, discovery, source, item, messages };
}
const components = body => body.components.flatMap(row => row.toJSON().components);
const control = (body, action) => components(body).find(c => c.custom_id?.includes(':' + action + ':')).custom_id;
const fields = body => Object.fromEntries(body.embeds[0].toJSON().fields.map(f => [f.name, f.value]));
async function interact(f, customId, extra = {}) {
  const calls = [];
  const i = { customId, guildId: f.guild.id, guild: f.guild, client: f.client, channelId: extra.channelId || 'radar',
    user: { id: extra.actor || 'owner' }, member: { permissions: { has: () => !extra.deny } },
    isModalSubmit: () => !!extra.modal, values: extra.values,
    fields: { getTextInputValue: key => extra.fields?.[key] || '' },
    deferReply: async () => { i.deferred = true; }, deferUpdate: async () => { i.deferred = true; },
    editReply: async p => calls.push(p), update: async p => calls.push(p), reply: async p => calls.push(p),
    followUp: async p => calls.push(p), showModal: async p => { i.modal = p; } };
  if (customId.startsWith('harmony-manager:owner:')) await owner.handle(i); else await discord.handleRadarInteraction(i);
  for (const p of calls.filter(p => typeof p === 'object' && p.embeds)) {
    assert.ok(p.embeds.reduce((n, e) => n + e.length, 0) <= 6000);
    assert.ok(p.components.length <= 5);
    for (const row of p.components) assert.ok(row.toJSON().components.length <= 5);
    for (const c of components(p)) {
      assert.ok((c.custom_id || '').length <= 100);
      if (c.custom_id) assert.ok(/^harmony-(radar|manager|room-links):/.test(c.custom_id), 'existing interactionCreate gateway must route every review action');
    }
  }
  return { body: calls.at(-1), calls, modal: i.modal };
}
async function open(f) { return (await interact(f, 'harmony-radar:calendar:' + f.discovery.id)).body; }
async function edit(f, body, values) {
  const modal = (await interact(f, control(body, 'edit'))).modal.toJSON();
  assert.equal(modal.components.length, 5);
  return (await interact(f, modal.custom_id, { modal: true, fields: values })).body;
}
const entry = { title: 'SUIATSU — Commemorative Merchandise Online Sales', date: '2026-11-20', time: '13:00', timezone: 'Asia/Tokyo', description: 'Online sales begin for SUIATSU release commemorative merchandise.' };
test.after(async () => { await translation.whenIdle(); closeDb(); });

test('Schedule Manager panels do not contain legacy Owner Event Workspace buttons', () => {
  const f = fixture();
  for (const calendarType of ['stray_kids', 'community']) {
    const ids = scheduler.managerPanelComponents(calendarType, f.guild.id).flatMap(row => row.toJSON().components).map(component => component.custom_id);
    assert.ok(!ids.some(id => id?.startsWith('harmony-manager:owner:open:')));
  }
});


test('standalone Harmony workspace reads the configured cross-server Stray Kids calendar without publishing', () => {
  const f = fixture();
  calendar.createCalendarEvent({
    guildId: f.target.id, calendarType: 'stray_kids', title: 'Cross-server event',
    eventDate: '2027-01-15', allDay: true, category: 'stream', createdBy: 'owner'
  });
  const body = owner.workspaceHome(f.guild.id, f.target.id, { now: new Date('2026-12-02T12:00:00Z') });
  assert.match(body.embeds[0].toJSON().title, /OWNER EVENT WORKSPACE/);
  assert.match(body.embeds[0].toJSON().description, /Cross-server event/);
  assert.ok(components(body).some(button => button.custom_id === 'harmony-manager:owner:add:stray_kids'));
  assert.ok(components(body).some(button => button.custom_id === `harmony-manager:owner:view:${f.target.id}`));
  assert.equal(count(f.guild.id), 0, 'workspace does not create a shadow Harmony-server event');
});

test('Owner Event Workspace persistence columns migrate independently of Schedule Manager panels', () => {
  const columns = new Set(getDb().prepare('PRAGMA table_info(calendar_settings)').all().map(row => row.name));
  assert.ok(columns.has('owner_workspace_channel_id'));
  assert.ok(columns.has('owner_workspace_message_id'));
  const f = fixture();
  calendar.setOwnerWorkspace(f.guild.id, 'owner-room', 'owner-message');
  assert.deepEqual(calendar.getOwnerWorkspace(f.guild.id), {
    owner_workspace_channel_id: 'owner-room', owner_workspace_message_id: 'owner-message'
  });
  assert.equal(calendar.getManagerPanel(f.guild.id, 'stray_kids'), null);
});

const count = guildId => getDb().prepare('SELECT COUNT(*) n FROM scheduled_events WHERE guild_id=? AND cancelled_at IS NULL').get(guildId).n;
const send = (f, body) => interact(f, control(body, 'send'));

test('compact Radar has only title, date, time, category and source; no article, technical metadata or render requests', t => {
  const f = fixture(); t.mock.method(globalThis, 'fetch', () => assert.fail('No external call on rendering'));
  const source = store.supportingSources(f.discovery.id), before = JSON.stringify(source);
  const body = discord.payload(f.discovery, source), e = body.embeds[0].toJSON();
  assert.deepEqual(e.fields.map(f => f.name), ['Date', 'Time', 'Category', 'Source']);
  assert.equal(e.description, undefined); assert.equal(e.footer, undefined);
  assert.equal(e.fields[0].value, 'Date needed'); assert.equal(e.fields[1].value, 'Not known');
  assert.equal(components(body).find(b => b.label === 'Original Source').url, f.item.url);
  assert.equal(JSON.stringify(store.supportingSources(f.discovery.id)), before);
  assert.ok(body.embeds[0].length < 800);
});

test('destination chooser defaults to Youtiful STAY, exposes Harmony and explicitly names final action', async () => {
  const f = fixture(); const body = await open(f), cs = components(body);
  const options = cs.find(c => c.custom_id?.includes(':destination:')).options;
  assert.deepEqual(options.map(o => [o.label, o.default]), [['Stray Kids Calendar — Youtiful STAY Discord', true], ['Community Calendar — Harmony Discord', false]]);
  assert.ok(cs.some(c => c.label === 'Add to Stray Kids Calendar — Youtiful STAY Discord'));
  const harmony = (await interact(f, control(body, 'destination'), { values: ['harmony'] })).body;
  assert.ok(components(harmony).some(c => c.label === 'Add to Community Calendar — Harmony Discord'));
});

test('opening, editing, refreshing and reopening a draft never creates events, receipts or translations', async t => {
  const f = fixture(); t.mock.method(globalThis, 'fetch', () => assert.fail('No translation on open'));
  const before = store.supportingSources(f.discovery.id);
  let body = await open(f); body = await edit(f, body, entry);
  assert.equal(fields((await open(f))).Title, entry.title);
  assert.equal(fields((await interact(f, components(body).find(c => c.custom_id?.includes(':type:')).custom_id, { values: ['content'] })).body).Title, entry.title);
  assert.equal(count(f.target.id), 0); assert.equal(calendar.listCalendarCandidates(f.target.id).length, 0);
  assert.deepEqual(store.supportingSources(f.discovery.id), before);
});

test('complete official date/time preserves original timezone; publication and ambiguous partial dates do not prefill', async () => {
  const f = fixture({ title: 'Release', summary: 'Release: January 15, 2027 at 20:00 KST.' });
  const b = await open(f); assert.equal(fields(b).Date, 'Jan 15, 2027'); assert.equal(fields(b).Time, '20:00 · Asia/Seoul');
  for (const summary of ['Details soon.', 'Published November 20, 2026.', 'Release: 2026.', 'Release: 2026-11.', 'Release: January 15, 2027. Event date: December 20, 2026.']) {
    const f = fixture({ title: 'Details', summary }); const b = await open(f);
    assert.equal(fields(b).Date, 'Date needed');
  }
});

test('final explicit Add creates a real calendar event and resolved receipt atomically; no second approval or public message', async () => {
  const f = fixture(); let body = await edit(f, await open(f), entry);
  body = (await interact(f, control(body, 'type'), { values: ['shopping'] })).body;
  const source = store.supportingSources(f.discovery.id);
  const result = (await send(f, body)).body;
  assert.match(result.embeds[0].toJSON().title, /Added to Stray Kids Calendar — Youtiful STAY Discord/);
  const d = store.getDiscovery(f.guild.id, f.discovery.id), outcome = JSON.parse(d.handoff_result);
  const e = calendar.getEvent(f.target.id, outcome.record.id);
  assert.equal(e.title, entry.title); assert.equal(e.event_date, entry.date); assert.equal(e.event_at, '2026-11-20T04:00:00.000Z');
  assert.equal(e.event_timezone, 'Asia/Tokyo'); assert.equal(e.all_day, 0); assert.equal(e.category, 'shopping'); assert.equal(e.link, f.item.url);
  assert.equal(e.discord_event_id, null); assert.equal(count(f.target.id), 1); assert.equal(d.review_state, 'Resolved');
  const receipts = calendar.listCalendarCandidates(f.target.id); assert.equal(receipts.length, 1); assert.equal(receipts[0].status, 'added');
  assert.match(receipts[0].source_provenance, /Sony|sony/); assert.deepEqual(store.supportingSources(f.discovery.id), source);
  for (const label of ['View Calendar Event', 'Edit Event', 'Remove from Radar']) assert.ok(components(result).some(c => c.label === label));
});

test('date-only final submission needs no timezone or invented instant', async () => {
  const f = fixture(); const body = await edit(f, await open(f), { ...entry, time: '', timezone: '' });
  await send(f, body); const e = JSON.parse(store.getDiscovery(f.guild.id, f.discovery.id).handoff_result).record;
  assert.equal(e.event_at, null); assert.equal(e.event_timezone, null); assert.equal(e.all_day, 1);
});

test('owner correction overrides prefill; exact time requires zone; missing date and invalid local DST time are rejected', async () => {
  const f = fixture({ title: 'Release', summary: 'Release: January 15, 2027 at 20:00 KST.' });
  let b = await edit(f, await open(f), { ...entry, date: '', time: '', timezone: '' });
  assert.match((await send(f, b)).body.content, /complete date/);
  b = await edit(f, b, { ...entry, timezone: '' }); assert.match((await send(f, b)).body.content, /requires a timezone/);
  b = await edit(f, b, { ...entry, date: '2027-03-14', time: '02:30', timezone: 'America/New_York' });
  assert.match((await send(f, b)).body.embeds[0].toJSON().footer.text, /does not exist/);
  assert.equal(count(f.target.id), 0);
  b = await edit(f, b, entry); await send(f, b);
  assert.equal(JSON.parse(store.getDiscovery(f.guild.id, f.discovery.id).handoff_result).record.event_date, entry.date);
});

test('repeated/concurrent/stale final submissions and restart reuse the same event and original destination', async () => {
  const f = fixture(); const body = await edit(f, await open(f), entry);
  await Promise.all([send(f, body), send(f, body)]); assert.equal(count(f.target.id), 1);
  closeDb();
  const result = await owner.publish(f.client, f.guild.id, 'owner', { ...entry, sourceUrl: f.item.url, date: '2028-01-01' }, 'harmony', f.guild.id, f.discovery.id);
  assert.equal(result.record.event_date, entry.date); assert.equal(result.guildId, f.target.id);
  assert.equal(count(f.target.id), 1); assert.equal(count(f.guild.id), 0);
});

test('transaction failure rolls back receipt/event/Radar result together and retry resumes frozen exact values', async t => {
  const f = fixture(); const body = await edit(f, await open(f), entry);
  const save = store.saveHandoff;
  const mock = t.mock.method(store, 'saveHandoff', () => { throw new Error('simulated write failure'); });
  const failed = (await send(f, body)).body;
  assert.match(failed.embeds[0].toJSON().footer.text, /simulated write failure/);
  assert.equal(count(f.target.id), 0); assert.equal(calendar.listCalendarCandidates(f.target.id).length, 0);
  assert.equal(store.getDiscovery(f.guild.id, f.discovery.id).handoff_result, null);
  assert.ok(store.getDiscovery(f.guild.id, f.discovery.id).handoff_request);
  mock.mock.restore(); assert.equal(store.saveHandoff, save);
  await send(f, failed); assert.equal(count(f.target.id), 1);
});

test('Harmony destination uses its existing community calendar only and leaves existing events intact', async () => {
  const f = fixture(); const old = calendar.createCalendarEvent({ guildId: f.target.id, calendarType: 'stray_kids', title: 'Keep me', eventDate: '2026-12-01', allDay: true, category: 'content', createdBy: 'owner' });
  const before = calendar.getEvent(f.target.id, old);
  let b = await edit(f, await open(f), entry); b = (await interact(f, control(b, 'destination'), { values: ['harmony'] })).body;
  const done = (await send(f, b)).body;
  assert.match(done.embeds[0].toJSON().title, /Community Calendar — Harmony Discord/);
  const result = JSON.parse(store.getDiscovery(f.guild.id, f.discovery.id).handoff_result);
  assert.equal(result.guildId, f.guild.id); assert.equal(result.record.calendar_type, 'community');
  assert.deepEqual(calendar.getEvent(f.target.id, old), before);
});

test('Ignore immediately deletes same card, remains absent after restart/sync/source edit; Watch remains visible', async () => {
  const f = fixture(); await discord.syncRadarChannel(f.client, f.guild.id); assert.equal(f.messages.length, 1);
  await interact(f, 'harmony-radar:watch:' + f.discovery.id); assert.equal(f.messages.length, 1);
  await interact(f, 'harmony-radar:ignore:' + f.discovery.id); assert.equal(f.messages.length, 0);
  closeDb(); await discord.syncRadarChannel(f.client, f.guild.id); assert.equal(f.messages.length, 0);
  store.ingest(f.source, { ...f.item, summary: 'Updated content' }, { category: 'Unknown', confidence: 'uncertain', eligibility: 'Unknown' });
  await discord.syncRadarChannel(f.client, f.guild.id); assert.equal(f.messages.length, 0);
  await interact(f, 'harmony-radar:watch:' + f.discovery.id); assert.equal(store.getDiscovery(f.guild.id, f.discovery.id).review_state, 'Ignored');
});

test('Remove from Radar deletes only its delivery; the created calendar event survives', async () => {
  const f = fixture(); const b = await edit(f, await open(f), { ...entry, date: '2027-01-15' }), done = (await send(f, b)).body;
  assert.equal(f.messages.length, 1); await interact(f, control(done, 'remove')); assert.equal(f.messages.length, 0);
  assert.equal(count(f.target.id), 1); assert.equal(store.getDiscovery(f.guild.id, f.discovery.id).review_state, 'Ignored');
  await discord.syncRadarChannel(f.client, f.guild.id); assert.equal(f.messages.length, 0);
});

test('manual + Add Event works without Radar, shares editor, exact duplicate final submission reuses event', async () => {
  const f = fixture(); store.setEnabled(f.guild.id, false);
  const b = (await interact(f, 'harmony-manager:owner:add:stray_kids')).body;
  assert.equal(fields(b).Date, 'Date needed');
  const edited = await edit(f, b, { ...entry, time: '', timezone: '' });
  const done = (await send(f, edited)).body; assert.match(done.embeds[0].toJSON().title, /Added to/);
  assert.equal(count(f.guild.id), 1); assert.equal(store.getDiscovery(f.guild.id, f.discovery.id).handoff_result, null);
  const again = (await interact(f, 'harmony-manager:owner:add:stray_kids')).body;
  await send(f, await edit(f, again, { ...entry, time: '', timezone: '' })); assert.equal(count(f.guild.id), 1);
});

test('manual optional source/notes, category and destination persist without requiring an announcement', async () => {
  const f = fixture(); let b = (await interact(f, 'harmony-manager:owner:add:community')).body;
  b = await edit(f, b, entry);
  const modal = (await interact(f, control(b, 'source'))).modal.toJSON();
  b = (await interact(f, modal.custom_id, { modal: true, fields: { sourceUrl: 'https://example.org/official', description: 'Owner note' } })).body;
  await send(f, b); const e = calendar.listCalendarEvents(f.guild.id, 'community', '2026-01-01', '2027-01-01')[0];
  assert.equal(e.link, 'https://example.org/official'); assert.equal(e.description, 'Owner note'); assert.equal(e.event_timezone, 'Asia/Tokyo');
});

test('server-side checks reject cross-actor/channel, stale modal and revoked destination access', async () => {
  const f = fixture(); let b = await open(f);
  const modal = (await interact(f, control(b, 'edit'))).modal.toJSON();
  b = (await interact(f, control(b, 'type'), { values: ['content'] })).body;
  assert.match((await interact(f, modal.custom_id, { modal: true, fields: entry })).body.content, /entry changed/);
  assert.match((await interact(f, control(b, 'edit'), { actor: 'another' })).body.content, /expired/);
  assert.match((await interact(f, control(b, 'edit'), { channelId: 'other' })).body.content, /expired/);
  b = await edit(f, b, entry);
  f.target.members.fetch = async () => ({ permissions: { has: () => false } }); f.target.ownerId = 'other';
  assert.match((await send(f, b)).body.embeds[0].toJSON().footer.text, /Admin access/); assert.equal(count(f.target.id), 0);
});

test('cancel/expired editor cannot create anything; legacy open candidates retain the old Settings approval workflow', async t => {
  const f = fixture(); let b = await open(f); await interact(f, control(b, 'cancel'));
  assert.match((await send(f, b)).body.content, /expired/); assert.equal(count(f.target.id), 0);
  const outcome = await discord.handoff(f.client, f.guild.id, f.discovery.id, 'owner', entry);
  assert.equal(outcome.kind, 'candidate'); assert.equal(outcome.record.status, 'open');
  const settings = (await interact(f, 'harmony-manager:owner:settings:stray_kids')).body;
  assert.ok(components(settings).some(c => /Review Discovered Events/.test(c.label)));
});

test('calendar home prioritizes Today/Tomorrow/Upcoming, paginates, and same Radar rows supply Suggestions count', () => {
  const f = fixture();
  for (const [date, title] of [['2026-12-01', 'Today show'], ['2026-12-02', 'Tomorrow show'], ['2026-12-03', 'Later show']])
    calendar.createCalendarEvent({ guildId: f.target.id, calendarType: 'stray_kids', title, eventDate: date, allDay: true, category: 'content', createdBy: 'owner' });
  const before = store.listDiscoveries(f.guild.id);
  const b = owner.home('stray_kids', f.target.id, { now: new Date('2026-12-01T17:00:00Z') });
  assert.match(b.embeds[0].toJSON().description, /TODAY[\s\S]*Today show[\s\S]*TOMORROW[\s\S]*Tomorrow show[\s\S]*UPCOMING[\s\S]*Later show/);
  assert.ok(components(b).some(c => c.label === 'Radar Suggestions (1)'));
  assert.deepEqual(store.listDiscoveries(f.guild.id), before);
  store.dismissDiscovery(f.guild.id, f.discovery.id);
  assert.ok(components(owner.home('stray_kids', f.target.id)).some(c => c.label === 'Radar Suggestions'));
});

test('translation is explicit only, cache service reused, same Radar message updates and owner edits do not change', async t => {
  const f = fixture(); let b = await edit(f, await open(f), entry); await discord.syncRadarChannel(f.client, f.guild.id);
  let calls = 0; const saved = store.supportingSources(f.discovery.id);
  t.mock.method(translation, 'request', async () => { calls++; return { status: 'ready' }; });
  t.mock.method(translation, 'current', () => ({ status: 'ready', translated_title: 'English translated title', translated_summary: 'English summary' }));
  const before = fields(b); b = (await interact(f, control(b, 'translate'))).body;
  assert.equal(calls, 1); assert.deepEqual(fields(b), before);
  assert.equal(f.messages.length, 1); assert.equal(f.messages[0].body.embeds[0].toJSON().title, 'English translated title');
  assert.deepEqual(store.supportingSources(f.discovery.id), saved);
});

test('created event can be viewed, edited safely and explicitly deleted using existing scheduler cancellation', async () => {
  const f = fixture(); const done = (await send(f, await edit(f, await open(f), entry))).body;
  const view = components(done).find(c => c.label === 'View Calendar Event').custom_id;
  const viewed = (await interact(f, view)).body; assert.equal(viewed.embeds[0].toJSON().title, entry.title);
  const editId = components(done).find(c => c.label === 'Edit Event').custom_id;
  const editor = (await interact(f, editId)).body;
  const edited = await edit(f, editor, { ...entry, title: 'Owner correction', time: '', timezone: '' });
  const updated = (await send(f, edited)).body; assert.match(updated.embeds[0].toJSON().title, /Updated/);
  const e = calendar.listCalendarEvents(f.target.id, 'stray_kids', '2026-01-01', '2027-01-01')[0]; assert.equal(e.title, 'Owner correction'); assert.equal(e.event_at, null);
  const deletion = components(owner.eventPayload(e)).find(c => c.label === 'Delete Event').custom_id;
  const confirmation = (await interact(f, deletion)).body;
  await interact(f, components(confirmation)[0].custom_id); assert.equal(count(f.target.id), 0);
});

test('Ignore during an in-flight send removes the returned card and cannot recreate its delivery', async () => {
  const f = fixture(); const channel = f.guild.channels.cache.get('radar'), originalSend = channel.send;
  let release, entered; const started = new Promise(resolve => { entered = resolve; });
  channel.send = async body => { entered(); await new Promise(resolve => { release = resolve; }); return originalSend(body); };
  const sync = discord.syncRadarChannel(f.client, f.guild.id); await started;
  await discord.removeRadarCard(f.client, f.guild.id, f.discovery.id);
  release(); await sync;
  assert.equal(f.messages.length, 0); assert.equal(store.existingDelivery(f.discovery.id, 'radar'), null);
  await discord.syncRadarChannel(f.client, f.guild.id); assert.equal(f.messages.length, 0);
});

test('Discord deletion failure preserves Ignore and retries deletion without blocking other inbox deliveries', async () => {
  const f = fixture(); await discord.syncRadarChannel(f.client, f.guild.id);
  const message = f.messages[0], originalDelete = message.delete;
  message.delete = async () => { throw Object.assign(new Error('Missing permission'), { code: 50013 }); };
  await assert.rejects(discord.removeRadarCard(f.client, f.guild.id, f.discovery.id));
  assert.equal(store.getDiscovery(f.guild.id, f.discovery.id).review_state, 'Ignored');
  const second = store.ingest(f.source, { ...f.item, id: 'second', url: 'https://example.org/second' }, { category: 'Unknown', confidence: 'uncertain', eligibility: 'Unknown', reason: 'Needs review' }).discovery;
  await discord.syncRadarChannel(f.client, f.guild.id);
  assert.ok(store.existingDelivery(second.id, 'radar')?.message_id);
  message.delete = originalDelete; await discord.syncRadarChannel(f.client, f.guild.id);
  assert.equal(f.messages.includes(message), false); assert.equal(f.messages.length, 1);
});

test('separately opened manual drafts link an exact existing event without overwriting its notes/category', async () => {
  const f = fixture(); const draft = { ...entry, sourceUrl: f.item.url, category: 'content' };
  const first = await owner.publish(f.client, f.guild.id, 'owner', draft, 'stay');
  const second = await owner.publish(f.client, f.guild.id, 'owner', { ...draft, description: 'Changed note', category: 'other' }, 'stay');
  assert.equal(first.record.id, second.record.id); assert.equal(second.record.description, entry.description);
  assert.equal(second.record.category, 'content'); assert.equal(count(f.target.id), 1);
  assert.equal(calendar.listCalendarCandidates(f.target.id).filter(c => c.status === 'open').length, 0);
});

test('removed linked event is not silently recreated by a completed Radar replay', async () => {
  const f = fixture(); await send(f, await edit(f, await open(f), entry));
  const outcome = JSON.parse(store.getDiscovery(f.guild.id, f.discovery.id).handoff_result);
  calendar.cancelEvent(f.target.id, outcome.record.id, 'owner');
  await assert.rejects(owner.publish(f.client, f.guild.id, 'owner', entry, 'stay', f.guild.id, f.discovery.id), /not recreated/);
  assert.equal(count(f.target.id), 0);
});

test('Radar Suggestions opens the same source discovery with source-server authorization and creates no queue copy', async () => {
  const f = fixture(); const before = store.listDiscoveries(f.guild.id);
  const list = (await interact(f, 'harmony-manager:owner:suggestions:stray_kids')).body;
  const selector = components(list).find(c => c.custom_id?.includes(':suggestion:'));
  assert.equal(selector.options[0].value, String(f.discovery.id));
  const entry = (await interact(f, selector.custom_id, { values: [String(f.discovery.id)] })).body;
  assert.equal(fields(entry).Title, f.item.title.slice(0, 120));
  assert.deepEqual(store.listDiscoveries(f.guild.id), before);
  f.guild.ownerId = 'different'; f.guild.members.fetch = async () => ({ permissions: { has: () => false } });
  const denied = (await interact(f, control(entry, 'edit'))).body; assert.match(denied.content, /Admin access/);
});

test('calendar home paging and past view retain all events and their exact timezone labels', () => {
  const f = fixture();
  for (let n = 1; n <= 12; n++) calendar.createCalendarEvent({ guildId: f.target.id, calendarType: 'stray_kids',
    title: `Event ${n}`, eventDate: `2026-12-${String(n).padStart(2, '0')}`, eventAt: `2026-12-${String(n).padStart(2, '0')}T11:00:00Z`,
    eventTimezone: 'Asia/Seoul', category: 'content', createdBy: 'owner' });
  const options = { now: new Date('2026-12-01T17:00:00Z') };
  assert.equal(components(owner.home('stray_kids', f.target.id, options)).find(c => c.type === 3).options.length, 10);
  const second = owner.home('stray_kids', f.target.id, { ...options, page: 1 });
  assert.equal(components(second).find(c => c.type === 3).options.length, 2);
  assert.match(second.embeds[0].toJSON().description, /Asia\/Seoul/);
  const past = owner.home('stray_kids', f.target.id, { now: new Date('2027-01-01T12:00:00Z'), past: true });
  assert.match(past.embeds[0].toJSON().description, /PAST EVENTS/);
  assert.equal(count(f.target.id), 12);
});

test('Ignore refreshes existing Schedule Manager references without changing their panel type', async () => {
  const f = fixture(); const refreshed = [];
  for (const guild of [f.guild, f.target]) {
    const channel = { id: 'manager', isTextBased: () => true, messages: { fetch: async () => ({ edit: async body => refreshed.push([guild.id, body]) }) } };
    guild.channels.cache.set('manager', channel); calendar.saveManagerPanel(guild.id, 'stray_kids', 'manager', 'panel');
  }
  await discord.syncRadarChannel(f.client, f.guild.id); await discord.removeRadarCard(f.client, f.guild.id, f.discovery.id);
  assert.equal(refreshed.length, 2);
  for (const [, body] of refreshed) {
    assert.match(body.content, /STRAY KIDS SCHEDULE MANAGER/);
    assert.ok(components(body).some(c => c.custom_id === 'harmony-manager:owner:open:stray_kids'));
    assert.ok(components(body).some(c => c.custom_id === 'harmony-manager:stray_kids:candidate-inbox'));
    assert.deepEqual(body.embeds, []);
  }
});

const trackerInbox = require('../src/stores/trackerWorkspaceStore');
function trackerEnvelope(id, revision=1, event={}) {
  return { schema_version:'1.0',record_type:'discovery_envelope',discovery_id:id,revision,synthetic:false,origin:'youtiful_stay_tracker',tracker_page_id:'page-test',research_state:'ready_for_import',verification:{status:'verified'},
    event:{title:'Tracker broadcast',type:'livestream',status:'confirmed',original_timing:{date:'2099-12-20',start_time:'20:00',timezone:'Asia/Seoul'},...event},evidence:[],community:{},change:{kind:'initial'} };
}
const trackerOpen = (f,id) => interact(f, `harmony-manager:owner:tracker:${f.target.id}`, {values:[id]});
test('Tracker revision 2 uses owner editor and updates SAME event; duplicate/stale clicks do not publish twice',async()=>{
  const f=fixture(),id='tracker-update';trackerInbox.importApproved(f.guild.id,trackerEnvelope(id));
  let body=(await trackerOpen(f,id)).body;body=(await send(f,body)).body;
  const first=trackerInbox.get(f.guild.id,id), eventId=first.calendar_event_id;assert.equal(count(f.target.id),1);assert.equal(first.status,'published');
  trackerInbox.importApproved(f.guild.id,trackerEnvelope(id,2,{title:'Rescheduled official broadcast',original_timing:{date:'2099-12-21',start_time:'21:00',timezone:'Asia/Seoul'}}));
  body=(await trackerOpen(f,id)).body;assert.ok(components(body).some(c=>c.label==='Save Event Changes'));
  body=await edit(f,body,{title:'Owner corrected title',date:'2099-12-22',time:'22:00',timezone:'Asia/Seoul',description:'Reviewed'});
  const button=control(body,'send');await interact(f,button);await interact(f,button);
  assert.equal(trackerInbox.get(f.guild.id,id).calendar_event_id,eventId);assert.equal(count(f.target.id),1);
  const event=calendar.getEvent(f.target.id,eventId);assert.equal(event.title,'Owner corrected title');assert.equal(event.event_date,'2099-12-22');assert.equal(event.event_at,'2099-12-22T13:00:00.000Z');
});
test('Tracker publication linkage failure rolls back event creation and retry creates exactly one event',async t=>{
  const f=fixture(),id='tracker-rollback';trackerInbox.importApproved(f.guild.id,trackerEnvelope(id));
  let fail=true;const original=trackerInbox.markPublished;t.mock.method(trackerInbox,'markPublished',(...args)=>{if(fail){fail=false;throw new Error('Injected linkage failure');}return original(...args);});
  const body=(await trackerOpen(f,id)).body;const first=await send(f,body);assert.match(first.body.embeds[0].toJSON().footer.text,/linkage failure/);
  assert.equal(count(f.target.id),0);assert.equal(trackerInbox.get(f.guild.id,id).status,'waiting');
  await send(f,first.body);assert.equal(count(f.target.id),1);assert.ok(trackerInbox.get(f.guild.id,id).calendar_event_id);
});
test('commit succeeded but response interrupted: edited retry/restart reuses durable Tracker relationship',async t=>{
  const f=fixture(),id='tracker-after-commit';trackerInbox.importApproved(f.guild.id,trackerEnvelope(id));
  let fail=true;const original=calendar.publishOwnerEntry;t.mock.method(calendar,'publishOwnerEntry',args=>{const r=original(args);if(fail){fail=false;throw new Error('Response interrupted after commit');}return r;});
  const body=(await trackerOpen(f,id)).body;const first=await send(f,body);assert.equal(count(f.target.id),1);
  const row=trackerInbox.get(f.guild.id,id);assert.equal(row.status,'published');
  closeDb();await owner.publishTracker(f.client,f.guild.id,'owner',{title:'Changed retry'},'harmony',{discoveryId:id,revision:1});
  assert.equal(count(f.target.id),1);assert.equal(trackerInbox.get(f.guild.id,id).calendar_event_id,row.calendar_event_id);
  assert.match(first.body.embeds[0].toJSON().footer.text,/interrupted/);
});
test('cancellation-like revision remains visible; only second explicit confirmation cancels SAME calendar event',async()=>{
  const f=fixture(),id='tracker-cancel';trackerInbox.importApproved(f.guild.id,trackerEnvelope(id));await send(f,(await trackerOpen(f,id)).body);
  const eventId=trackerInbox.get(f.guild.id,id).calendar_event_id;
  const cancelled=trackerEnvelope(id,2,{status:'confirmed',original_timing:{}});cancelled.change={kind:'cancellation'};
  trackerInbox.importApproved(f.guild.id,cancelled);assert.ok(trackerInbox.waiting(f.guild.id).some(r=>r.discovery_id===id));
  assert.match(JSON.stringify(owner.workspaceHome(f.guild.id,f.target.id)),/CANCELLED/);
  let body=(await trackerOpen(f,id)).body;assert.match(body.embeds[0].toJSON().description,/CANCELLED/);assert.equal(calendar.getEvent(f.target.id,eventId).cancelled_at,null);
  assert.ok(!components(body).some(c=>c.custom_id?.includes(':send:')));
  body=(await interact(f,control(body,'reviewcancel'))).body;assert.equal(calendar.getEvent(f.target.id,eventId).cancelled_at,null);
  await interact(f,control(body,'confirmcancel'));assert.ok(getDb().prepare('SELECT cancelled_at FROM scheduled_events WHERE id=?').get(eventId).cancelled_at);
  assert.equal(trackerInbox.get(f.guild.id,id).calendar_event_id,eventId);assert.equal(trackerInbox.get(f.guild.id,id).status,'published');
});
test('owner can keep existing calendar event after cancellation; stale revision cannot overwrite newer revision',async()=>{
  const f=fixture(),id='tracker-keep';trackerInbox.importApproved(f.guild.id,trackerEnvelope(id));await send(f,(await trackerOpen(f,id)).body);
  trackerInbox.importApproved(f.guild.id,trackerEnvelope(id,2,{status:'cancelled'}));let body=(await trackerOpen(f,id)).body;
  const before=calendar.getEvent(f.target.id,trackerInbox.get(f.guild.id,id).calendar_event_id);
  await interact(f,control(body,'keeptracker'));assert.deepEqual(calendar.getEvent(f.target.id,before.id),before);
  trackerInbox.importApproved(f.guild.id,trackerEnvelope(id,3));body=(await trackerOpen(f,id)).body;
  trackerInbox.importApproved(f.guild.id,trackerEnvelope(id,4));const r=await send(f,body);assert.match(r.body.embeds[0].toJSON().footer.text,/revision changed/i);
  assert.equal(trackerInbox.get(f.guild.id,id).revision,4);assert.deepEqual(calendar.getEvent(f.target.id,before.id),before);
});
test('Tracker editor detects an external calendar edit during authorization and cannot overwrite it',async()=>{
  const f=fixture(),id='tracker-concurrent';trackerInbox.importApproved(f.guild.id,trackerEnvelope(id));await send(f,(await trackerOpen(f,id)).body);
  trackerInbox.importApproved(f.guild.id,trackerEnvelope(id,2));const body=(await trackerOpen(f,id)).body;
  const row=trackerInbox.get(f.guild.id,id);
  calendar.updateEvent(f.target.id,row.calendar_event_id,{title:'Concurrent owner correction'});
  const r=await send(f,body);assert.match(r.body.embeds[0].toJSON().footer.text,/event changed/i);
  assert.equal(calendar.getEvent(f.target.id,row.calendar_event_id).title,'Concurrent owner correction');assert.equal(trackerInbox.get(f.guild.id,id).status,'waiting');
});
