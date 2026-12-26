const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-monthly-filter-'));
process.env.HARMONY_DB_PATH = path.join(root, 'test.sqlite');
const { getDb, closeDb } = require('../src/db/sqlite');
const store = require('../src/stores/eventSchedulerStore');
const scheduler = require('../src/services/eventSchedulerService');
const { saveMemberCountStaffRole } = require('../src/stores/memberCountStore');
test.after(() => { closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

let serial = 0;
const components = body => (body.components || []).flatMap(row => row.toJSON().components);
const menuOf = body => components(body).find(c => c.type === 3);
function fixture(actor = 'owner') {
  const guildId = 'monthly-' + ++serial, replies = [];
  saveMemberCountStaffRole(guildId, 'moderator', 'mod-role');
  const channel = { id: 'calendar', isTextBased: () => true, messages: { fetch: async () => null }, send: async () => ({ id: 'sent' }) };
  const guild = { id: guildId, ownerId: 'owner', members: { me: {} },
    roles: { cache: new Map([['mod-role', { id: 'mod-role', name: 'Skijigi' }]]) },
    channels: { cache: new Map([[channel.id, channel]]), fetch: async () => null },
    scheduledEvents: { cache: new Map(), fetch: async () => null } };
  const client = { user: { id: 'bot' }, guilds: { cache: new Map([[guildId, guild]]) } };
  const i = { guildId, guild, client, user: { id: actor }, memberPermissions: { has: () => false },
    member: { roles: { cache: new Map(actor === 'mod' ? [['mod-role', {}]] : []) } },
    customId: '', values: [], isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false,
    deferReply: async body => { replies.push(['deferReply', body]); i.deferred = true; },
    deferUpdate: async () => { replies.push(['deferUpdate']); i.deferred = true; },
    reply: async body => { i.replied = true; replies.push(['reply', body]); },
    update: async body => { i.replied = true; replies.push(['update', body]); },
    editReply: async body => { replies.push(['editReply', body]); },
    followUp: async body => replies.push(['followUp', body]), showModal: async body => replies.push(['modal', body]) };
  store.setCalendarChannels(guildId, channel.id, channel.id);
  return { i, guild, replies, channel };
}
function event(f, calendarType, title, eventDate, patch = {}) {
  const id = store.createCalendarEvent({ guildId: f.guild.id, calendarChannelId: f.channel.id, calendarType,
    title, eventDate, allDay: true, category: 'other', createdBy: 'owner', ...patch });
  return store.getEvent(f.guild.id, id);
}
async function click(f, calendarType, action, id = '') {
  f.i.customId = 'harmony-manager:' + calendarType + ':' + action + (id === '' ? '' : ':' + id);
  f.i.values = []; f.i.deferred = false; f.i.replied = false;
  f.i.isButton = () => true; f.i.isStringSelectMenu = () => false;
  const before = f.replies.length;
  await scheduler.handleEventSchedulerInteraction(f.i);
  return f.replies.slice(before).filter(c => c[1] && !['deferReply', 'deferUpdate'].includes(c[0])).at(-1)?.[1];
}
const pad = n => String(n).padStart(2, '0');
function monthContext() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const [y, m] = today.split('-').map(Number);
  const prev = m === 1 ? [y - 1, 12] : [y, m - 1];
  const next = m === 12 ? [y + 1, 1] : [y, m + 1];
  return {
    today,
    first: y + '-' + pad(m) + '-01',
    prevLast: prev[0] + '-' + pad(prev[1]) + '-' + new Date(Date.UTC(prev[0], prev[1], 0)).getUTCDate(),
    prevMid: prev[0] + '-' + pad(prev[1]) + '-15',
    nextFirst: next[0] + '-' + pad(next[1]) + '-01',
  };
}

for (const calendarType of ['stray_kids', 'community']) {
  for (const action of ['edit', 'cancel']) {
    test(calendarType + ' ' + action + ' lists events from the 1st of the current month onward and hides earlier months', async () => {
      const f = fixture(), c = monthContext();
      const old = event(f, calendarType, 'Old year event', '2020-01-15');
      const prevMonth = event(f, calendarType, 'Previous month event', c.prevMid);
      const prevLast = event(f, calendarType, 'Last day of previous month', c.prevLast);
      const first = event(f, calendarType, 'First of this month', c.first);
      // A day earlier in this month than today (for example Dec 24 when today is Dec 26), or the 1st on the 1st.
      const earlierThisMonth = event(f, calendarType, 'Earlier day this month', c.today > c.first ? c.first.slice(0, 8) + String(Number(c.today.slice(8)) - 1).padStart(2, '0') : c.first);
      const todayEvent = event(f, calendarType, 'Today event', c.today);
      const nextMonth = event(f, calendarType, 'Next month event', c.nextFirst);
      const farFuture = event(f, calendarType, 'Far future event', '2099-01-01');
      const cancelled = event(f, calendarType, 'Cancelled this month', c.first); store.cancelOneOffEvent(f.guild.id, cancelled.id, 'owner');
      const otherType = event(f, calendarType === 'stray_kids' ? 'community' : 'stray_kids', 'Other calendar', c.first);
      const before = getDb().prepare('SELECT COUNT(*) n FROM scheduled_events WHERE guild_id = ?').get(f.guild.id).n;

      const body = await click(f, calendarType, action);
      const ids = menuOf(body).options.map(o => o.value);
      for (const hidden of [old, prevMonth, prevLast, cancelled, otherType]) assert.ok(!ids.includes(String(hidden.id)), hidden.title + ' should be hidden');
      for (const shown of [first, earlierThisMonth, todayEvent, nextMonth, farFuture]) assert.ok(ids.includes(String(shown.id)), shown.title + ' should be listed');
      assert.doesNotMatch(body.content, /Page \d+ of \d+/);
      assert.equal(components(body).some(x => x.label === 'Next'), false);
      // Nothing is deleted: hiding is only a picker filter.
      assert.equal(getDb().prepare('SELECT COUNT(*) n FROM scheduled_events WHERE guild_id = ?').get(f.guild.id).n, before);
      assert.equal(getDb().prepare('SELECT cancelled_at FROM scheduled_events WHERE id = ?').get(prevMonth.id).cancelled_at, null);
    });

    test(calendarType + ' ' + action + ' pages through this month and later with a Page X of Y label', async () => {
      const f = fixture(), c = monthContext();
      const hidden = Array.from({ length: 5 }, (_, n) => event(f, calendarType, 'Earlier month ' + n, c.prevMid));
      const shown = Array.from({ length: 30 }, (_, n) => event(f, calendarType, 'Current or later ' + n, n < 10 ? c.first : n < 20 ? c.today : c.nextFirst));
      const firstPage = await click(f, calendarType, action);
      assert.match(firstPage.content, /Page 1 of 2/);
      const menu = menuOf(firstPage);
      assert.equal(menu.options.length, 25);
      const next = components(firstPage).find(x => x.label === 'Next');
      assert.ok(next); assert.equal(next.disabled, false);
      const secondPage = await click(f, calendarType, action + 'page', next.custom_id.split(':').at(-1));
      assert.match(secondPage.content, /Page 2 of 2/);
      const menu2 = menuOf(secondPage);
      assert.equal(menu2.options.length, 5);
      assert.equal(components(secondPage).find(x => x.label === 'Next').disabled, true);
      const all = [...menu.options, ...menu2.options].map(o => o.value);
      assert.deepEqual(all, shown.map(e => String(e.id)));
      for (const h of hidden) assert.ok(!all.includes(String(h.id)));
      const back = components(secondPage).find(x => x.label === 'Previous');
      const again = await click(f, calendarType, action + 'page', back.custom_id.split(':').at(-1));
      assert.match(again.content, /Page 1 of 2/);
    });
  }

  test(calendarType + ' edit and cancel say so when nothing from this month onward exists', async () => {
    const f = fixture(), c = monthContext();
    event(f, calendarType, 'Old only', c.prevMid);
    for (const action of ['edit', 'cancel']) {
      const body = await click(f, calendarType, action);
      assert.match(body.content, /no active events in this calendar from this month onward/);
      assert.equal(menuOf(body), undefined);
    }
  });
}

test('community moderator paging stays limited to their own events', async () => {
  const f = fixture('mod'), c = monthContext();
  const own = Array.from({ length: 27 }, (_, n) => event(f, 'community', 'Mine ' + n, c.first, { createdBy: 'mod' }));
  const others = Array.from({ length: 3 }, (_, n) => event(f, 'community', 'Someone else ' + n, c.first, { createdBy: 'other' }));
  const firstPage = await click(f, 'community', 'edit');
  assert.match(firstPage.content, /Page 1 of 2/);
  const next = components(firstPage).find(x => x.label === 'Next');
  const secondPage = await click(f, 'community', 'editpage', next.custom_id.split(':').at(-1));
  const all = [...menuOf(firstPage).options, ...menuOf(secondPage).options].map(o => o.value);
  assert.deepEqual(all, own.map(e => String(e.id)));
  for (const o of others) assert.ok(!all.includes(String(o.id)));
});

test('the monthly cutoff follows Eastern Time at a month boundary', async (t) => {
  // 2027-01-01 02:00 UTC is still 2026-12-31 21:00 in New York, so December stays the current month.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T02:00:00Z') });
  const f = fixture();
  const dec = event(f, 'stray_kids', 'December event', '2026-12-24');
  const nov = event(f, 'stray_kids', 'November event', '2026-11-30');
  const ids = menuOf(await click(f, 'stray_kids', 'edit')).options.map(o => o.value);
  assert.ok(ids.includes(String(dec.id))); assert.ok(!ids.includes(String(nov.id)));
});
