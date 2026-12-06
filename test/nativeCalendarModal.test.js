const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-modal-'));
process.env.HARMONY_DB_PATH = path.join(root, 'test.sqlite');
const { getDb } = require('../src/db/sqlite');
const { saveMemberCountStaffRole } = require('../src/stores/memberCountStore');
const store = require('../src/stores/eventSchedulerStore');
const scheduler = require('../src/services/eventSchedulerService');
const command = require('../src/commands/eventSchedule');
const auth = require('../src/services/communityEventAuthorization');
test.after(() => { getDb().close(); fs.rmSync(root, { recursive: true, force: true }); });
let sequence = 0;
function fixture(actor = 'mod', role = 'mod') {
  const guildId = 'ownership-' + ++sequence, responses = [], sent = [], edited = [], native = new Map();
  saveMemberCountStaffRole(guildId, 'moderator', 'mod-role'); saveMemberCountStaffRole(guildId, 'admin', 'admin-role');
  const message = { id: 'existing-calendar-message', channelId: 'existing-calendar', edit: async p => { edited.push(p); return message; } };
  const channel = { id: 'existing-calendar', isTextBased: () => true, isSendable: () => true, permissionsFor: () => ({has:()=>true}), send: async p => { sent.push(p); return message; }, messages: { fetch: async () => message } };
  const guild = { id: guildId, ownerId: 'owner', members: {me:{}}, roles: { cache: new Map([['mod-role', { id: 'mod-role', name: 'Skijigi' }], ['admin-role', { id: 'admin-role', name: 'Topline' }]]) }, channels: { cache: new Map([[channel.id, channel]]), fetch: async id => id === channel.id ? channel : null }, scheduledEvents: { fetch: async id => id ? native.get(typeof id === 'object' ? id.guildScheduledEvent : id) : native } };
  channel.guild = guild;
  const i = { guildId, channelId: 'test-control', guild, user: { id: actor }, member: { roles: { cache: new Map(role === 'none' ? [] : [[role + '-role', {}]]) } }, memberPermissions: { has: () => false }, client: { user: { id: 'bot' }, guilds: { cache: new Map([[guildId, guild]]) } }, values: [], customId: '',
    isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false, isChannelSelectMenu: () => false,
    reply: async p => responses.push(p), update: async p => responses.push(p), editReply: async p => responses.push(p), followUp: async p => responses.push(p), deferReply: async () => {}, showModal: async p => responses.push(p.toJSON()) };
  return { i, responses, native, sent, edited, channel };
}
function event(f, creator = 'mod', extra = {}) {
  const id = store.createCalendarEvent({ guildId: f.i.guildId, calendarChannelId: f.channel.id, title: 'Watch party', eventDate: '2099-07-01', eventAt: '2099-07-01T20:00:00.000Z', eventTimezone: 'America/New_York', timezone: 'America/New_York', calendarType: 'community', category: 'other', createdBy: creator, ...extra });
  return store.getEvent(f.i.guildId, id);
}
function select(i, values) { i.values = values; i.isButton = () => false; i.isStringSelectMenu = () => true; }
function modal(i, fields) { i.isButton = () => false; i.isStringSelectMenu = () => false; i.isModalSubmit = () => true; i.fields = { getTextInputValue: n => fields[n] || '' }; }
function options(i, action, id, values = {}) { i.options = { getSubcommand: () => action, getInteger: () => id, getString: n => values[n] ?? null, getBoolean: n => values[n] ?? null, getChannel: n => values[n] ?? null }; }
function native(f, id, creatorId = 'mod') { const n = { id, guildId: f.i.guildId, creatorId, name: 'Native watch party', scheduledStartAt: new Date('2099-07-01T20:00:00Z'), scheduledEndAt: new Date('2099-07-01T21:00:00Z'), status: 1 }; f.native.set(id, n); return n; }

function submission(f, action = 'nativeaddsinglemodal', id = 'native') {
  modal(f.i, { description: 'test' });
  f.i.customId = `harmony-manager:community:${action}:${id}`;
  const calls = [];
  f.i.deferReply = async payload => { assert.equal(f.i.deferred, undefined); f.i.deferred = true; calls.push(['defer', payload]); };
  f.i.editReply = async payload => { assert.equal(f.i.deferred, true); assert.equal(payload.flags, undefined); calls.push(['edit', payload]); f.responses.push(payload); };
  f.i.reply = async () => { throw Error('An acknowledged modal must use editReply'); };
  return calls;
}
function pending() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function saved(f) { return store.getEventByDiscordId(f.i.guildId, 'native'); }
function state(f) { return store.getDiscordEventReconciliation(f.i.guildId, 'native')?.status; }
function prepare(f) { native(f, 'native'); store.saveDiscordEventReconciliation(f.i.guildId, 'native', 'notice', 'open'); }

test('moderator modal defers privately before a stalled authorization fetch, then preserves Central Time and announcement controls', async () => {
  const f = fixture(); prepare(f);
  f.i.customId = 'harmony-manager:community:nativeaddtimezone:native:this'; select(f.i, ['America/Chicago']);
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.match(f.responses.at(-1).custom_id, /nativeaddsinglemodal/);
  f.responses.length = 0;
  const calls = submission(f), gate = pending(), entered = pending();
  const fetch = f.i.guild.scheduledEvents.fetch;
  f.i.guild.scheduledEvents.fetch = async id => { assert.equal(calls[0][0], 'defer'); entered.resolve(); await gate.promise; return fetch(id); };
  const work = scheduler.handleEventSchedulerInteraction(f.i);
  await entered.promise;
  assert.deepEqual(calls, [['defer', { flags: 64 }]]);
  assert.equal(saved(f), null);
  gate.resolve(); await work;
  assert.equal(saved(f).created_by, 'mod'); assert.equal(saved(f).description, 'test');
  assert.equal(saved(f).event_timezone, 'America/Chicago'); assert.equal(saved(f).event_at, '2099-07-01T20:00:00.000Z');
  assert.equal(state(f), 'added'); assert.match(f.responses.at(-1).content, /Would you like to schedule announcements/);
  assert.ok(f.responses.at(-1).components.length);
});

test('failed final response never reopens a saved event and retry cannot duplicate or replace its description', async () => {
  const f = fixture(); prepare(f); submission(f);
  let edits = 0;
  f.i.editReply = async () => { edits++; throw Object.assign(Error('private callback credential'), {code:10062}); };
  const logs = [], original = console.error; console.error = (...args) => logs.push(args.join(' '));
  try { await scheduler.handleEventSchedulerInteraction(f.i); } finally { console.error = original; }
  assert.equal(edits, 1); assert.equal(state(f), 'added'); assert.ok(saved(f));
  assert.ok(logs.length); assert.doesNotMatch(logs.join(' '), /private callback credential/);
  const id = saved(f).id; f.i.deferred = undefined; submission(f);
  f.i.fields.getTextInputValue = () => 'duplicate overwrite';
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(saved(f).id, id); assert.equal(saved(f).description, 'test'); assert.equal(state(f), 'added');
  assert.match(f.responses.at(-1).content, /already been reviewed/);
});

test('notification failure does not roll back persistence or hide the announcement prompt', async () => {
  const f = fixture(); prepare(f); submission(f);
  store.setManagerChannel(f.i.guildId, f.channel.id);
  f.i.client.guilds.cache.get = () => { throw Error('channel unavailable'); };
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(state(f), 'added'); assert.ok(saved(f));
  assert.match(f.responses.at(-1).content, /Would you like to schedule announcements/);
});

test('concurrent duplicate modal cannot reopen the winning processing claim', async () => {
  const f = fixture(); prepare(f); submission(f);
  const gate = pending(), entered = pending(), fetch = f.i.guild.scheduledEvents.fetch;
  let count = 0;
  f.i.guild.scheduledEvents.fetch = async id => { if (++count === 2) { entered.resolve(); await gate.promise; } return fetch(id); };
  const first = scheduler.handleEventSchedulerInteraction(f.i); await entered.promise;
  assert.equal(state(f), 'processing');
  const i2 = {...f.i, deferred:undefined};
  i2.deferReply = async () => { i2.deferred = true; }; const results=[];
  i2.editReply = async p => results.push(p);
  await scheduler.handleEventSchedulerInteraction(i2);
  assert.match(results[0].content, /already been reviewed/); assert.equal(state(f), 'processing');
  gate.resolve(); await first; assert.equal(state(f), 'added');
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM scheduled_events WHERE guild_id=?').get(f.i.guildId).n, 1);
});

for (const scenario of ['ordinary member', 'another creator', 'role revoked']) test(`${scenario} is denied after deferral without claiming or creating`, async () => {
  const f = fixture(); prepare(f); const calls = submission(f);
  if (scenario === 'ordinary member') f.i.member.roles.cache.clear();
  if (scenario === 'another creator') f.native.get('native').creatorId = 'other';
  if (scenario === 'role revoked') f.i.guild.scheduledEvents.fetch = async id => { f.i.member.roles.cache.clear(); return f.native.get(typeof id === 'object' ? id.guildScheduledEvent : id); };
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(calls[0][0], 'defer'); assert.equal(saved(f), null); assert.equal(state(f), 'open');
  assert.match(f.responses.at(-1).content, /only|admin/i);
});

test('database insert failure reopens only the failed claim and permits a safe retry', async () => {
  const f = fixture(); prepare(f); submission(f);
  const db = getDb();
  db.exec(`CREATE TEMP TRIGGER modal_insert_failure BEFORE INSERT ON scheduled_events BEGIN SELECT RAISE(ABORT, 'simulated persistence failure'); END;`);
  try { await scheduler.handleEventSchedulerInteraction(f.i); } finally { db.exec('DROP TRIGGER modal_insert_failure'); }
  assert.equal(saved(f), null); assert.equal(state(f), 'open'); assert.match(f.responses.at(-1).content, /persistence failure/);
  f.i.deferred = undefined; submission(f); await scheduler.handleEventSchedulerInteraction(f.i);
  assert.ok(saved(f)); assert.equal(state(f), 'added');
});

for (const action of ['nativeaddsinglemodal', 'nativeaddmodal']) test(`${action} preserves administrator access with the same deferred completion`, async () => {
  const f = fixture('admin', 'admin'); prepare(f); const calls = submission(f, action);
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(calls[0][0], 'defer'); assert.equal(saved(f).created_by, 'mod'); assert.equal(state(f), 'added');
});

test('link modal preserves the existing event and terminal state when its final response fails', async () => {
  const f = fixture(); prepare(f); const target = event(f);
  submission(f, 'nativelinkmodal', `${target.id}:native:this`);
  f.i.editReply = async () => { throw Object.assign(Error('lost receipt'), {code:10062}); };
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(saved(f).id, target.id); assert.equal(state(f), 'linked'); assert.equal(saved(f).description, 'test');
});

test('a duplicate link submission cannot reopen another in-flight claim', async () => {
  const f = fixture(); prepare(f); const target = event(f);
  store.claimDiscordEventReconciliation(f.i.guildId, 'native');
  submission(f, 'nativelinkmodal', `${target.id}:native:this`);
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(state(f), 'processing'); assert.equal(saved(f), null);
});

for (const action of ['nativeaddsinglemodal','nativeaddmodal','nativeaddseriesmodal','nativeaddcutoff','nativelinkmodal','nativelinkseriesmodal','nativelinkcutoff']) test(`${action} acknowledges before denying an unauthorized member`, async () => {
  const f = fixture('outsider', 'none'); prepare(f); const calls = submission(f, action);
  f.i.guild.scheduledEvents.fetch = async () => { throw Error('Unauthorized users must not fetch native events'); };
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.deepEqual(calls[0], ['defer', { flags:64 }]); assert.equal(calls[1][0], 'edit');
  assert.match(calls[1][1].content, /Only server admins/); assert.equal(state(f), 'open'); assert.equal(saved(f), null);
});

test('a failure after an insert preserves the persisted native identity instead of reopening it', async () => {
  const f = fixture(); prepare(f); submission(f);
  const create = store.createCalendarEvent;
  store.createCalendarEvent = args => { create(args); throw Error('failure after insert'); };
  try { await scheduler.handleEventSchedulerInteraction(f.i); } finally { store.createCalendarEvent = create; }
  assert.ok(saved(f)); assert.equal(state(f), 'added');
  f.i.deferred = undefined; submission(f); await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM scheduled_events WHERE guild_id=?').get(f.i.guildId).n, 1);
});

for (const link of [false, true]) test(`${link ? 'link' : 'add'} series retains terminal state and descriptions after a failed final response`, async () => {
  const f = fixture(); prepare(f);
  const n = f.native.get('native'); n.scheduledStartAt = new Date('2099-12-04T23:00:00Z'); n.scheduledEndAt = new Date('2099-12-05T00:00:00Z');
  n.recurrenceRule = { startAt:n.scheduledStartAt, frequency:2, interval:1, byWeekday:[4], count:3 };
  const target = link ? event(f, 'mod', {title:n.name,eventAt:n.scheduledStartAt.toISOString(),eventDate:'2099-12-04'}) : null;
  const prefix = link ? `nativelink` : 'nativeadd'; const ids = link ? `${target.id}:native` : 'native';
  f.i.customId = `harmony-manager:community:${prefix}timezone:${ids}:series`; select(f.i, ['America/Chicago']);
  await scheduler.handleEventSchedulerInteraction(f.i);
  submission(f, `${prefix}cutoff`, ids); f.i.fields.getTextInputValue = () => '2099-12-31';
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.match(f.responses.at(-1).content, /Continue to enter/);
  f.i.isModalSubmit=()=>false; f.i.isButton=()=>true; f.i.customId=`harmony-manager:community:${prefix}cutoffcontinue:${ids}`;
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.match(f.responses.at(-1).custom_id, /seriesmodal/);
  f.i.deferred=undefined; submission(f, `${prefix}seriesmodal`, `${ids}:0`);
  f.i.fields.getTextInputValue = name => name === 'calendar-generic' ? 'Shared details' : 'Episode details';
  f.i.editReply = async () => { throw Object.assign(Error('lost series receipt'), {code:10062}); };
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.ok(saved(f)); assert.equal(state(f), link ? 'linked' : 'added');
  const events = store.listSeriesEvents(f.i.guildId, saved(f).recurrence_series_id);
  assert.equal(events.length,3); assert.ok(events.every(e=>e.event_timezone==='America/Chicago'));
  assert.ok(events.every(e=>e.description==='Episode details')); assert.ok(events.every(e=>e.created_by==='mod'));
});

test('link persistence failure reopens its own claim and leaves the existing calendar event intact', async () => {
  const f = fixture(); prepare(f); const target = event(f); const before = store.getEvent(f.i.guildId, target.id);
  submission(f,'nativelinkmodal',`${target.id}:native:this`);
  getDb().exec("CREATE TEMP TRIGGER modal_link_failure BEFORE UPDATE ON scheduled_events BEGIN SELECT RAISE(ABORT, 'simulated link failure'); END;");
  try { await scheduler.handleEventSchedulerInteraction(f.i); } finally { getDb().exec('DROP TRIGGER modal_link_failure'); }
  assert.equal(state(f),'open'); assert.equal(saved(f),null); assert.deepEqual(store.getEvent(f.i.guildId,target.id),before);
  assert.match(f.responses.at(-1).content,/simulated link failure/);
});
