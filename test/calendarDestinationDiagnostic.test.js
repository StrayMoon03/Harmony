const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { Client, Guild, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const service = require('../src/services/calendarDestinationDiagnostic');
const command = require('../src/commands/calendarDiagnostic');
const { GUILD_ID: G, CHANNEL_ID: C, COOLDOWN_MS } = service;
const OWNER = '111111111111111111', BOT = '222222222222222222', OTHER = '333333333333333333', ROLE = '444444444444444444';
const NOW = Date.parse('2026-12-05T12:00:00Z');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-diagnostic-'));
let sequence = 0;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
function database(saved = C, { missingTable = false } = {}) {
  const filename = path.join(root, 'fixture-' + (++sequence) + '.sqlite');
  const db = new DatabaseSync(filename);
  db.exec('CREATE TABLE preserved_data (value TEXT); INSERT INTO preserved_data VALUES (\'unchanged\')');
  if (!missingTable) {
    db.exec('CREATE TABLE calendar_settings (guild_id TEXT PRIMARY KEY, stray_kids_channel_id TEXT)');
    if (saved !== undefined) db.prepare('INSERT INTO calendar_settings VALUES (?,?)').run(G, saved);
  }
  db.close(); return filename;
}
function fixture({ base = P.ViewChannel | P.SendMessages | P.EmbedLinks | P.ReadMessageHistory,
  roleBits = 0n, overwrites = [], timeout = null, channelType = 0 } = {}) {
  // Actual discord.js channel/member objects calculate the permission lattice.
  const discord = new Client({ intents: [] });
  const guild = new Guild(discord, { id: G, name: 'Youtiful STAY', owner_id: OWNER,
    roles: [{ id: G, name: '@everyone', permissions: String(base) }, { id: ROLE, name: 'bot-role', permissions: String(roleBits) }],
    members: [{ user: { id: BOT, username: 'Harmony', discriminator: '0000', avatar: null }, roles: [ROLE], communication_disabled_until: timeout }],
    channels: [{ id: C, type: channelType, name: 'skz-calendar', permission_overwrites: overwrites }] });
  const channel = guild.channels.cache.get(C), bot = guild.members.cache.get(BOT);
  const calls = [];
  guild.channels.fetch = async (id, options) => { calls.push(['channel', id, options]); return channel; };
  guild.members.fetchMe = async options => { calls.push(['member', options]); return bot; };
  guild.roles.fetch = async () => { calls.push(['roles']); return guild.roles.cache; };
  const client = { user: { id: BOT }, guilds: { cache: new Map([[G, guild]]), fetch: async options => { calls.push(['guild', options]); return guild; } } };
  const context = { client, guildId: G, actorId: OWNER };
  return { client, guild, channel, bot, calls, context };
}
const digest = filename => createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
const check = (f, filename = database()) => service.createDiagnostic({ dbPath: () => filename, now: () => NOW })(f.context);

test('owner authenticates against fresh Discord data; fixed saved destination and effective permissions pass', async () => {
  const f = fixture(), filename = database(), before = digest(filename);
  const result = await check(f, filename);
  assert.equal(result.status, 'PASS'); assert.equal(result.savedChannelId, C); assert.equal(result.savedDestinationMatches, true);
  assert.equal(result.serverId, G); assert.equal(result.channelIdentityMatches, true);
  assert.deepEqual(result.permissions, { viewChannel: true, sendMessages: true, embedLinks: true, readMessageHistory: true });
  assert.equal(digest(filename), before, 'read-only query leaves every database byte unchanged');
  assert.deepEqual(f.calls[0], ['guild', { guild: G, force: true }]);
  assert.ok(f.calls.some(c => c[0] === 'channel' && c[1] === C && c[2].force && c[2].cache === false));
  assert.ok(f.calls.some(c => c[0] === 'member' && c[1].force)); assert.ok(f.calls.some(c => c[0] === 'roles'));
  const db = new DatabaseSync(filename, { readOnly: true });
  assert.equal(db.prepare('SELECT value FROM preserved_data').get().value, 'unchanged');
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name), ['calendar_settings', 'preserved_data']); db.close();
});
for (const [name, guildId, actorId] of [
  ['DM', null, OWNER], ['different server', OTHER, OWNER], ['ordinary member', G, OTHER],
  ['admin is not owner', G, BOT], ['missing identity', G, null],
]) test('rejects ' + name + ' before database/channel reads', async () => {
  const f = fixture(); let reads = 0;
  const verify = service.createDiagnostic({ readSaved: () => { reads++; throw Error('must not read'); } });
  await assert.rejects(verify({ ...f.context, guildId, actorId }), service.DiagnosticError);
  assert.equal(reads, 0); assert.equal(f.calls.length, 0);
});
test('stale cached ownership cannot authorize the former owner', async () => {
  const f = fixture(); let reads = 0;
  f.client.guilds.fetch = async () => ({ id: G, ownerId: OTHER });
  await assert.rejects(service.createDiagnostic({ readSaved: () => { reads++; } })(f.context), { code: 'OWNER_REQUIRED' });
  assert.equal(reads, 0);
});
test('failed fresh owner check fails closed without leaking Discord error or reading SQLite', async () => {
  const f = fixture(); let reads = 0;
  f.client.guilds.fetch = async () => { throw Error('SECRET_TOKEN raw upstream response'); };
  await assert.rejects(service.createDiagnostic({ readSaved: () => { reads++; } })(f.context), e => e.code === 'OWNER_UNVERIFIED' && !e.message.includes('SECRET'));
  assert.equal(reads, 0);
});
test('missing file is never created; absent schema is never migrated', async () => {
  const f = fixture(), absent = path.join(root, 'must-not-create.sqlite');
  const result = await check(f, absent); assert.equal(result.status, 'INCOMPLETE'); assert.equal(result.databaseRead, 'UNAVAILABLE'); assert.equal(fs.existsSync(absent), false);
  const filename = database(null, { missingTable: true }), before = digest(filename);
  assert.equal((await check(f, filename)).databaseRead, 'UNAVAILABLE'); assert.equal(digest(filename), before);
});
test('read-only connection sees committed WAL state without checkpointing or changing the running writer', async () => {
  const filename = database(OTHER), writer = new DatabaseSync(filename);
  try {
    writer.exec('PRAGMA journal_mode=WAL');
    writer.prepare('UPDATE calendar_settings SET stray_kids_channel_id=? WHERE guild_id=?').run(C, G);
    const mainBefore = digest(filename), walBefore = digest(filename + '-wal');
    const changesBefore = writer.prepare('SELECT total_changes() n').get().n;
    const result = await check(fixture(), filename);
    assert.equal(result.savedChannelId, C); assert.equal(result.status, 'PASS');
    assert.equal(digest(filename), mainBefore); assert.equal(digest(filename + '-wal'), walBefore);
    assert.equal(writer.prepare('SELECT total_changes() n').get().n, changesBefore);
    assert.equal(writer.prepare('PRAGMA query_only').get().query_only, 0, 'writer connection is never placed in query-only mode');
  } finally { writer.close(); }
});
for (const saved of [null, OTHER]) test('missing/different saved channel is reported without correction: ' + saved, async () => {
  const filename = database(saved), before = digest(filename), result = await check(fixture(), filename);
  assert.equal(result.status, 'FAIL'); assert.equal(result.savedDestinationMatches, false); assert.equal(result.savedChannelId, saved); assert.equal(digest(filename), before);
});
test('corrupt stored text cannot expose secrets or SQL through output', async () => {
  const filename = database('SECRET_TOKEN; DROP TABLE calendar_settings'), before = digest(filename);
  const result = await check(fixture(), filename); assert.equal(result.databaseRead, 'UNAVAILABLE');
  assert.equal(result.savedChannelId, null); assert.doesNotMatch(JSON.stringify(result), /SECRET|DROP|sqlite/); assert.equal(digest(filename), before);
});
for (const [name, options, expected] of [
  ['everyone deny', { overwrites: [{ id: G, type: 0, deny: String(P.SendMessages), allow: '0' }] }, { viewChannel: true, sendMessages: false, embedLinks: false, readMessageHistory: true }],
  ['role allow overrides everyone deny', { overwrites: [{ id: G, type: 0, deny: String(P.SendMessages), allow: '0' }, { id: ROLE, type: 0, deny: '0', allow: String(P.SendMessages) }] }, { viewChannel: true, sendMessages: true, embedLinks: true, readMessageHistory: true }],
  ['member deny overrides role allow', { overwrites: [{ id: ROLE, type: 0, deny: '0', allow: String(P.SendMessages) }, { id: BOT, type: 1, deny: String(P.SendMessages), allow: '0' }] }, { viewChannel: true, sendMessages: false, embedLinks: false, readMessageHistory: true }],
  ['hidden channel cannot publish', { overwrites: [{ id: BOT, type: 1, deny: String(P.ViewChannel), allow: '0' }] }, { viewChannel: false, sendMessages: false, embedLinks: false, readMessageHistory: false }],
  ['missing Embed Links', { base: P.ViewChannel | P.SendMessages | P.ReadMessageHistory }, { viewChannel: true, sendMessages: true, embedLinks: false, readMessageHistory: true }],
  ['missing history', { base: P.ViewChannel | P.SendMessages | P.EmbedLinks }, { viewChannel: true, sendMessages: true, embedLinks: true, readMessageHistory: false }],
  ['Administrator bypass', { base: P.Administrator, overwrites: [{ id: BOT, type: 1, deny: String(P.ViewChannel | P.SendMessages), allow: '0' }] }, { viewChannel: true, sendMessages: true, embedLinks: true, readMessageHistory: true }],
  ['active timeout cannot publish', { timeout: new Date(NOW + 60000).toISOString() }, { viewChannel: true, sendMessages: false, embedLinks: false, readMessageHistory: true }],
]) test('effective permissions: ' + name, async () => {
  const result = await check(fixture(options)); assert.deepEqual(result.permissions, expected);
  assert.equal(result.status, Object.values(expected).every(Boolean) ? 'PASS' : 'FAIL');
});
test('announcement channel is accepted; different channel identity or type fails closed', async () => {
  assert.equal((await check(fixture({ channelType: 5 }))).status, 'PASS');
  for (const patch of [{ id: OTHER }, { guildId: OTHER }, { type: 2 }]) {
    const f = fixture(); f.guild.channels.fetch = async () => ({ ...patch, id: patch.id || C, guildId: patch.guildId || G, type: patch.type ?? 0 });
    const result = await check(f); assert.equal(result.status, 'INCOMPLETE'); assert.equal(result.channelIdentityMatches, false); assert.equal(result.permissions, null);
  }
});
test('Discord outage cannot report permission PASS or expose upstream secrets', async () => {
  const f = fixture(); f.guild.channels.fetch = async () => { throw Error('SECRET_TOKEN in upstream URL'); };
  const result = await check(f); assert.equal(result.status, 'INCOMPLETE'); assert.equal(result.savedDestinationMatches, true);
  assert.equal(result.permissions, null); assert.doesNotMatch(JSON.stringify(result), /SECRET|upstream/);
});
test('concurrent/repeated owner requests are bounded with in-memory state; retry after cooldown works', async () => {
  const f = fixture(); let at = NOW, reads = 0;
  const verify = service.createDiagnostic({ now: () => at, readSaved: () => { reads++; return C; } });
  const first = verify(f.context); await assert.rejects(verify(f.context), { code: 'RATE_LIMITED' });
  await first; assert.equal(reads, 1); at += COOLDOWN_MS;
  assert.equal((await verify(f.context)).status, 'PASS'); assert.equal(reads, 2);
});
test('command has no caller-controlled options, disables DMs and uses only ephemeral replies', async t => {
  const schema = command.data.toJSON(); assert.equal(schema.name, 'harmony-calendar-diagnostic');
  assert.equal(schema.dm_permission, false); assert.equal(schema.options?.length || 0, 0);
  const result = await check(fixture()), calls = [];
  t.mock.method(service, 'verify', async input => { assert.equal(input.guildId, G); assert.equal(input.actorId, OWNER); return result; });
  await command.execute({ client: {}, guildId: G, user: { id: OWNER }, deferReply: async p => calls.push(['defer', p]), editReply: async p => calls.push(['edit', p]) });
  assert.deepEqual(calls[0], ['defer', { flags: MessageFlags.Ephemeral }]);
  assert.deepEqual(calls[1][1].allowedMentions, { parse: [] }); assert.match(JSON.stringify(calls[1][1]), /PASS/);
});
test('command catches raw errors and returns no stack, credentials, paths or private config', async t => {
  t.mock.method(service, 'verify', async () => { throw Error('SECRET_TOKEN PRIVATE_KEY /app/private.sqlite'); });
  let reply;
  await command.execute({ guildId: G, user: { id: OWNER }, deferReply: async () => {}, editReply: async p => { reply = p; } });
  assert.equal(reply.content, 'UNVERIFIED: the diagnostic could not complete.'); assert.doesNotMatch(JSON.stringify(reply), /SECRET|PRIVATE|sqlite|stack/);
});
test('result has only the verification allowlist and no calls to application stores, publishing or audits', async () => {
  const f = fixture(), result = await check(f);
  assert.deepEqual(Object.keys(result).sort(), ['status','serverId','expectedChannelId','savedChannelId','savedDestinationMatches','serverName','channelName','channelIdentityMatches','permissions','databaseRead','discordRead'].sort());
  assert.ok(f.calls.every(c => ['guild','channel','member','roles'].includes(c[0])));
  const source = fs.readFileSync(require.resolve('../src/services/calendarDestinationDiagnostic'), 'utf8');
  assert.doesNotMatch(source, /require\(['"].*(?:stores|sqlite\.js|eventSchedulerService|operationsStatusService)/);
});
