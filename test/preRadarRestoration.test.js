const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-restoration-'));
process.env.HARMONY_DB_PATH = path.join(root, 'test.sqlite');
const { getDb, closeDb } = require('../src/db/sqlite');
const store = require('../src/stores/eventSchedulerStore');
const scheduler = require('../src/services/eventSchedulerService');
const { saveMemberCountStaffRole } = require('../src/stores/memberCountStore');
const { GuildScheduledEventStatus } = require('discord.js');
const { startWelcomePassServer } = require('../src/services/welcomePassServer');
test.after(() => { closeDb(); fs.rmSync(root, { recursive: true, force: true }); });
let serial = 0;
const components = body => (body.components || []).flatMap(row => row.toJSON().components);
function fixture(actor = 'owner') {
  const guildId = 'restore-' + ++serial, replies = [], edits = [], natives = new Map(), messages = new Map();
  const channel = { id: 'existing-skz', isTextBased: () => true, messages: { fetch: async id => messages.get(id) },
    send: async () => { throw new Error('Existing calendar messages must be edited'); } };
  const guild = { id: guildId, ownerId: 'owner', members: { me: {} }, channels: { cache: new Map([[channel.id, channel]]), fetch: async () => null },
    scheduledEvents: { cache: natives, fetch: async id => natives.get(id) } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  const i = { guildId, guild, client, user: { id: actor }, memberPermissions: { has: () => false }, member: { roles: [] },
    customId: '', values: [], isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false,
    deferReply: async body => { replies.push(['deferReply', body]); i.deferred = true; },
    deferUpdate: async () => { replies.push(['deferUpdate']); i.deferred = true; },
    reply: async body => { i.replied = true; replies.push(['reply', body]); },
    update: async body => { i.replied = true; replies.push(['update', body]); },
    editReply: async body => { assert.ok(i.deferred || i.replied); replies.push(['editReply', body]); },
    followUp: async body => replies.push(['followUp', body]), showModal: async body => replies.push(['modal', body]) };
  store.setCalendarChannels(guildId, channel.id, 'existing-community');
  return { i, guild, replies, edits, natives, messages, channel,
    publish(month, id = month) {
      const m = { id, edit: async body => { edits.push({ id, body }); return m; } }; messages.set(id, m);
      store.savePublishedCalendar(guildId, 'stray_kids', month, 0, channel.id, id);
    } };
}
function event(f, title = 'Old event', patch = {}) {
  const id = store.createCalendarEvent({ guildId: f.guild.id, calendarChannelId: f.channel.id, calendarType: 'stray_kids',
    title, eventDate: '2020-01-15', allDay: true, category: 'other', createdBy: 'owner', ...patch });
  return store.getEvent(f.guild.id, id);
}
function raw(f, id) { return getDb().prepare('SELECT * FROM scheduled_events WHERE guild_id = ? AND id = ?').get(f.guild.id, id); }
async function click(f, action, id = '', values = [], fields = null) {
  f.i.customId = `harmony-manager:stray_kids:${action}${id === '' ? '' : ':' + id}`;
  f.i.values = values; f.i.deferred = false; f.i.replied = false;
  f.i.isButton = () => !values.length && !fields;
  f.i.isStringSelectMenu = () => !!values.length;
  f.i.isModalSubmit = () => !!fields;
  f.i.fields = { getTextInputValue: key => fields?.[key] || '' };
  await scheduler.handleEventSchedulerInteraction(f.i);
  return f.replies.filter(c => c[1] && c[0] !== 'deferReply').at(-1)?.[1];
}

test('startup source cannot load or start retired discovery, Tracker or workspace modules', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8');
  assert.doesNotMatch(source, /radarCommand|startRadar|handleRadarInteraction|startTrackerBridge|visualTrackerService|refreshConfiguredOwnerEventWorkspace/);
  const server = fs.readFileSync(path.join(__dirname, '../src/services/welcomePassServer.js'), 'utf8');
  assert.doesNotMatch(server, /visualTracker|handleTrackerCalendar/);
  assert.equal(getDb().prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name IN ('radar_discoveries','tracker_workspace_inbox')").get().n, 0);
});

test('original dashboard retains adding, viewing, editing, cancellation and DM Link controls', () => {
  const f = fixture(), body = scheduler.managerPanelPayload('stray_kids', f.guild.id), ids = components(body).map(c => c.custom_id);
  for (const action of ['add', 'view', 'edit', 'cancel']) assert.ok(ids.includes('harmony-manager:stray_kids:' + action));
  assert.ok(ids.some(id => id.startsWith('harmony-room-links:')));
  assert.ok(!ids.some(id => /owner:|radar:|tracker:/.test(id)));
  assert.ok(body.components.every(row => row.components.length <= 5));
});

for (const action of ['edit', 'cancel']) test(`${action} reaches every active SKZ entry from this month onward through bounded existing menus`, async () => {
  const f = fixture();
  // Entries from earlier months stay stored but are hidden from the Edit/Cancel pickers.
  const earlierMonth = Array.from({ length: 3 }, (_, n) => event(f, 'Earlier month event ' + n));
  const rows = Array.from({ length: 27 }, (_, n) => event(f, 'Later event ' + n, { eventDate: '2098-06-15' }));
  rows.push(event(f, 'Distant future', { eventDate: '2099-01-01' }));
  const other = event(f, 'Community untouched', { calendarType: 'community' });
  const cancelled = event(f, 'Already cancelled'); store.cancelOneOffEvent(f.guild.id, cancelled.id, 'owner');
  const first = await click(f, action), menu = components(first).find(c => c.type === 3);
  assert.equal(menu.options.length, 25); assert.equal(f.replies[0][1].flags, 64);
  const next = components(first).find(c => c.label === 'Next').custom_id.split(':').at(-1);
  const second = await click(f, action + 'page', next);
  const all = [...menu.options, ...components(second).find(c => c.type === 3).options].map(o => o.value);
  assert.deepEqual(all, rows.map(e => String(e.id)));
  assert.ok(!all.includes(String(other.id))); assert.ok(!all.includes(String(cancelled.id)));
  for (const e of earlierMonth) assert.ok(!all.includes(String(e.id)));
  assert.equal(components(second).find(c => c.label === 'Next').disabled, true);
});

test('selected historical entry uses original editor and reschedules the same row across published months', async () => {
  const f = fixture(), e = event(f); f.publish('2020-01'); f.publish('2020-02');
  const modal = await click(f, 'editselect', '', [String(e.id)]);
  assert.equal(modal.toJSON().custom_id, `harmony-manager:stray_kids:editmodal:${e.id}`);
  await click(f, 'editmodal', e.id, [], { title: 'Corrected event', 'event-date': '2020-02-15', 'event-time': '', description: 'Preserve owner correction' });
  // The existing SKZ editor explicitly confirms its presentation timezone.
  await click(f, 'skzedittimezone', e.id, ['none']);
  const after = store.getEvent(f.guild.id, e.id);
  assert.equal(after.title, 'Corrected event'); assert.equal(after.event_date, '2020-02-15');
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM scheduled_events WHERE guild_id = ?').get(f.guild.id).n, 1);
  assert.ok(f.edits.some(m => m.id === '2020-01')); assert.ok(f.edits.some(m => m.id === '2020-02'));
});

test('individual deletion confirms before writes, updates only its calendar and preserves audit/announcement history', async () => {
  const f = fixture(), e = event(f), keep = event(f, 'Keep this event'); f.publish('2020-01', 'existing-calendar');
  store.addAnnouncement(f.guild.id, e.id, '2099-01-01T12:00:00Z', 'Target pending');
  store.addAnnouncement(f.guild.id, e.id, '2099-01-02T12:00:00Z', 'Target sent');
  getDb().prepare("UPDATE scheduled_announcements SET status='sent' WHERE event_id=? AND message='Target sent'").run(e.id);
  store.addAnnouncement(f.guild.id, keep.id, '2099-01-01T12:00:00Z', 'Unrelated pending');
  const settings = { ...store.getCalendarChannels(f.guild.id) };
  const confirmation = await click(f, 'cancelselect', '', [String(e.id)]);
  assert.equal(components(confirmation)[0].label, 'Delete Event'); assert.equal(raw(f, e.id).cancelled_at, null);
  const body = await click(f, 'cancelconfirm', e.id);
  assert.match(body.content, /Cancelled calendar event/); assert.ok(raw(f, e.id).cancelled_at);
  assert.equal(raw(f, e.id).cancelled_by, 'owner'); assert.equal(raw(f, e.id).title, e.title);
  assert.equal(store.getEvent(f.guild.id, e.id), undefined); assert.ok(store.getEvent(f.guild.id, keep.id));
  assert.deepEqual(getDb().prepare('SELECT status FROM scheduled_announcements WHERE event_id=? ORDER BY id').all(e.id).map(a => a.status), ['cancelled','sent']);
  assert.equal(store.listAnnouncements(keep.id)[0].status, 'pending');
  assert.equal(f.edits[0].id, 'existing-calendar'); assert.doesNotMatch(JSON.stringify(f.edits[0].body), /Old event/);
  assert.match(JSON.stringify(f.edits[0].body), /Keep this event/);
  assert.deepEqual({ ...store.getCalendarChannels(f.guild.id) }, settings);
  await click(f, 'cancelconfirm', e.id); assert.equal(f.edits.length, 1);
  closeDb(); assert.ok(raw(f, e.id).cancelled_at);
  assert.equal(store.listCalendarEvents(f.guild.id, 'stray_kids', '2020-01-01', '2020-02-01').some(row => row.id === e.id), false);
});

test('only the selected linked native event is cancelled; its Discord reference remains in audit history', async () => {
  const f = fixture(), e = event(f, 'Linked event', { discordEventId: 'selected' }), changed = [];
  f.natives.set('selected', { edit: async body => { assert.ok(f.i.deferred); changed.push(['selected', body]); } });
  f.natives.set('unrelated', { edit: async body => changed.push(['unrelated', body]) });
  await click(f, 'cancelconfirm', e.id);
  assert.deepEqual(changed, [['selected', { status: GuildScheduledEventStatus.Canceled }]]);
  assert.equal(raw(f, e.id).discord_event_id, 'selected');
});

for (const actor of ['moderator', 'member']) test(`${actor} cannot gain SKZ calendar authority through original or forged controls`, async () => {
  const f = fixture(actor), e = event(f); saveMemberCountStaffRole(f.guild.id, 'moderator', 'skijigi'); f.i.member.roles = ['skijigi'];
  for (const [action,id] of [['edit',''],['cancel',''],['editpage',1],['cancelpage',1],['cancelconfirm',e.id]]) {
    assert.match((await click(f, action, id)).content, /Only server admins/);
  }
  assert.equal(raw(f, e.id).cancelled_at, null);
});

test('a forged SKZ confirmation cannot delete a community-calendar entry', async () => {
  const f = fixture(), e = event(f, 'Unrelated community entry', { calendarType: 'community' });
  assert.match((await click(f, 'cancelconfirm', e.id)).content, /does not belong/);
  assert.equal(raw(f, e.id).cancelled_at, null);
});

test('existing manager messages recover by edit without duplicate dashboards or publication changes', async () => {
  const f = fixture(); f.publish('2020-01', 'published-calendar');
  f.messages.set('existing-manager', { edit: async body => f.edits.push({ id: 'existing-manager', body }) });
  store.saveManagerPanel(f.guild.id, 'stray_kids', f.channel.id, 'existing-manager');
  await scheduler.refreshConfiguredScheduleManagers(f.guild);
  assert.equal(f.edits.length, 1); assert.equal(f.edits[0].id, 'existing-manager');
  assert.equal(store.getManagerPanel(f.guild.id, 'stray_kids').message_id, 'existing-manager');
  assert.equal(store.listPublishedCalendars(f.guild.id, 'stray_kids', '2020-01')[0].message_id, 'published-calendar');
});

test('retired integration records, saved workspace columns and existing events survive reopening unchanged', () => {
  const f = fixture(), e = event(f, 'Preserved previously published event');
  const db = getDb();
  db.exec("CREATE TABLE radar_discoveries(id INTEGER PRIMARY KEY, evidence TEXT); INSERT INTO radar_discoveries VALUES(1,'original evidence'); CREATE TABLE tracker_workspace_inbox(id INTEGER PRIMARY KEY, receipt TEXT); INSERT INTO tracker_workspace_inbox VALUES(1,'original receipt'); ALTER TABLE calendar_settings ADD COLUMN owner_workspace_channel_id TEXT;");
  db.prepare("UPDATE calendar_settings SET owner_workspace_channel_id='legacy-workspace' WHERE guild_id=?").run(f.guild.id);
  const before = { ...raw(f,e.id) }; closeDb();
  assert.deepEqual({ ...raw(f,e.id) }, before);
  assert.equal(getDb().prepare('SELECT evidence FROM radar_discoveries').get().evidence, 'original evidence');
  assert.equal(getDb().prepare('SELECT receipt FROM tracker_workspace_inbox').get().receipt, 'original receipt');
  assert.equal(store.getCalendarChannels(f.guild.id).owner_workspace_channel_id, 'legacy-workspace');
  assert.equal(store.getCalendarChannels(f.guild.id).stray_kids_channel_id, f.channel.id);
});

test('retired Tracker routes cannot publish even when old integration flags remain enabled; health still works', async () => {
  const prior = { PORT: process.env.PORT, HARMONY_VISUAL_TRACKER_ENABLED: process.env.HARMONY_VISUAL_TRACKER_ENABLED };
  process.env.PORT = '0'; process.env.HARMONY_VISUAL_TRACKER_ENABLED = 'true';
  const server = startWelcomePassServer({});
  try {
    await once(server, 'listening');
    const request = (method, route) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path: route }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject); req.end();
    });
    assert.equal(await request('GET','/health'), 200);
    for (const route of ['/tracker-calendar/approve','/tracker-calendar/destination']) assert.equal(await request('POST', route), 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    for (const [key,value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test('preserved Countdown readers still reject private, insecure and unrelated source destinations', async () => {
  const { requestText } = require('../src/services/concertCountdownSources/common');
  let requests = 0;
  for (const url of ['http://straykids.jype.com/notice/1','https://127.0.0.1/','https://example.org/notice/1','https://user:password@straykids.jype.com/notice/1']) {
    await assert.rejects(requestText(url, { fetchImpl: async () => { requests++; } }), /blocked_source_destination/);
  }
  assert.equal(requests, 0);
});

test('preserved Countdown readers validate redirect destinations before another request', async () => {
  const { requestText } = require('../src/services/concertCountdownSources/common');
  let requests = 0;
  await assert.rejects(requestText('https://straykids.jype.com/notice/1', { fetchImpl: async () => { requests++; return new Response('', { status: 302, headers: { location: 'https://127.0.0.1/' } }); } }), /blocked_source_destination/);
  assert.equal(requests, 1);
});
