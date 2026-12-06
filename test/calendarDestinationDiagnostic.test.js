const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { Client, Guild, GuildMember, Role, Collection, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const service = require('../src/services/calendarDestinationDiagnostic');
const command = require('../src/commands/calendarDiagnostic');
const { GUILD_ID: G, CHANNEL_ID: C, COOLDOWN_MS } = service;
const OWNER = '111111111111111111', BOT = '222222222222222222', OTHER = '333333333333333333', ROLE = '444444444444444444';
const ADMIN = '555555555555555555', ACTOR_ROLE = '666666666666666666';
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
  roleBits = 0n, overwrites = [], timeout = null, channelType = 0, actorId = ADMIN, actorRoleBits = P.Administrator } = {}) {
  // Actual discord.js channel/member objects calculate the permission lattice.
  const discord = new Client({ intents: [] });
  const guild = new Guild(discord, { id: G, name: 'Youtiful STAY', owner_id: OWNER,
    roles: [{ id: G, name: '@everyone', permissions: String(base) }, { id: ROLE, name: 'bot-role', permissions: String(roleBits) }, { id: ACTOR_ROLE, name: 'administrator-role', permissions: String(actorRoleBits) }],
    members: [{ user: { id: BOT, username: 'Harmony', discriminator: '0000', avatar: null }, roles: [ROLE], communication_disabled_until: timeout }, ...[OWNER, OTHER, ADMIN].map(id => ({ user: {id,username:'member-'+id,discriminator:'0000'}, roles:id === ADMIN ? [ACTOR_ROLE] : [] }))],
    channels: [{ id: C, type: channelType, name: 'skz-calendar', permission_overwrites: overwrites }] });
  const channel = guild.channels.cache.get(C), bot = guild.members.cache.get(BOT);
  const calls = [];
  guild.channels.fetch = async (id, options) => { calls.push(['channel', id, options]); return channel; };
  guild.members.fetch = async options => { calls.push(['actor', options]); return guild.members.cache.get(options.user); };
  guild.members.fetchMe = async options => { calls.push(['member', options]); return bot; };
  guild.roles.fetch = async () => { calls.push(['roles']); return guild.roles.cache; };
  const client = { user: { id: BOT }, guilds: { cache: new Map([[G, guild]]), fetch: async options => { calls.push(['guild', options]); return guild; } } };
  const context = { client, guildId: G, actorId };
  return { client, guild, channel, bot, calls, context };
}
const digest = filename => createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
const check = (f, filename = database()) => service.createDiagnostic({ dbPath: () => filename, now: () => NOW })(f.context);

test('non-owner administrator authenticates against fresh membership/roles; fixed saved destination and effective permissions pass', async () => {
  const f = fixture(), filename = database(), before = digest(filename);
  const result = await check(f, filename);
  assert.equal(result.status, 'PASS'); assert.equal(result.savedChannelId, C); assert.equal(result.savedDestinationMatches, true);
  assert.equal(result.serverId, G); assert.equal(result.channelIdentityMatches, true);
  assert.deepEqual(result.permissions, { viewChannel: true, sendMessages: true, embedLinks: true, readMessageHistory: true });
  assert.equal(digest(filename), before, 'read-only query leaves every database byte unchanged');
  assert.deepEqual(f.calls[0], ['guild', { guild: G, force: true }]);
  assert.ok(f.calls.some(c => c[0] === 'channel' && c[1] === C && c[2].force && c[2].cache === false));
  assert.ok(f.calls.some(c => c[0] === 'actor' && c[1].user === ADMIN && c[1].force && c[1].cache === false));
  assert.ok(f.calls.some(c => c[0] === 'member' && c[1].force)); assert.ok(f.calls.some(c => c[0] === 'roles'));
  const db = new DatabaseSync(filename, { readOnly: true });
  assert.equal(db.prepare('SELECT value FROM preserved_data').get().value, 'unchanged');
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name), ['calendar_settings', 'preserved_data']); db.close();
});
for (const [name, guildId, actorId] of [
  ['DM', null, ADMIN], ['different server', OTHER, ADMIN], ['missing identity', G, null],
]) test('rejects ' + name + ' before any reads', async () => {
  const f = fixture(); let reads = 0;
  const verify = service.createDiagnostic({ readSaved: () => { reads++; throw Error('must not read'); } });
  await assert.rejects(verify({ ...f.context, guildId, actorId }), service.DiagnosticError);
  assert.equal(reads, 0); assert.equal(f.calls.length, 0);
});
for (const [name, actorId, actorRoleBits] of [
  ['ordinary member', OTHER, 0n], ['Manage Guild only', ADMIN, P.ManageGuild],
  ['moderator without Administrator', ADMIN, P.ManageEvents | P.ModerateMembers | P.ManageMessages],
]) test('rejects ' + name + ' after fresh authorization but before database/channel reads', async () => {
  const f = fixture({actorId, actorRoleBits}); let reads = 0;
  await assert.rejects(service.createDiagnostic({ readSaved: () => { reads++; } })(f.context), {code:'ADMIN_REQUIRED'});
  assert.equal(reads, 0); assert.ok(f.calls.some(c=>c[0]==='actor')); assert.ok(f.calls.some(c=>c[0]==='roles'));
  assert.ok(f.calls.every(c=>['guild','actor','roles'].includes(c[0])));
});
test('revoked member role is denied despite cached Administrator membership', async () => {
  const f = fixture(); let reads = 0;
  const fresh = new GuildMember(f.guild.client, {user:{id:ADMIN,username:'fresh'},roles:[]}, f.guild);
  assert.equal(f.guild.members.cache.get(ADMIN).permissions.has(P.Administrator),true);
  f.guild.members.fetch = async()=>fresh;
  await assert.rejects(service.createDiagnostic({readSaved:()=>{reads++;}})(f.context), {code:'ADMIN_REQUIRED'});
  assert.equal(reads,0);
});
test('failed fresh guild check fails closed without leaking Discord error or reading SQLite', async () => {
  const f = fixture(); let reads = 0;
  f.client.guilds.fetch = async () => { throw Error('SECRET_TOKEN raw upstream response'); };
  await assert.rejects(service.createDiagnostic({ readSaved: () => { reads++; } })(f.context), e => e.code === 'ADMIN_UNVERIFIED' && !e.message.includes('SECRET'));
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
test('concurrent/repeated administrator requests are bounded with in-memory state; retry after cooldown works', async () => {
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
  t.mock.method(service, 'verify', async input => { assert.equal(input.guildId, G); assert.equal(input.actorId, ADMIN); return result; });
  await command.execute({ client: {}, guildId: G, user: { id: ADMIN }, deferReply: async p => calls.push(['defer', p]), editReply: async p => calls.push(['edit', p]) });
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
  assert.ok(f.calls.every(c => ['guild','actor','channel','member','roles'].includes(c[0])));
  const source = fs.readFileSync(require.resolve('../src/services/calendarDestinationDiagnostic'), 'utf8');
  assert.doesNotMatch(source, /require\(['"].*(?:stores|sqlite\.js|eventSchedulerService|operationsStatusService)/);
});

test('current guild owner keeps effective Administrator access without an Administrator role', async()=>{
  const result=await check(fixture({actorId:OWNER,actorRoleBits:0n})); assert.equal(result.status,'PASS');
});
test('authorization does not depend on a cached guild or matching the guild owner', async()=>{
  const f=fixture(); f.client.guilds.cache.clear(); assert.equal(f.guild.ownerId,OWNER);
  assert.equal((await check(f)).status,'PASS');
});
test('new role assignment from the fresh membership is accepted despite cached non-admin membership', async()=>{
  const f=fixture({actorId:OTHER}); assert.equal(f.guild.members.cache.get(OTHER).permissions.has(P.Administrator),false);
  const member=new GuildMember(f.guild.client,{user:{id:OTHER,username:'fresh'},roles:[ACTOR_ROLE]},f.guild);
  f.guild.members.fetch=async()=>member; assert.equal((await check(f)).status,'PASS');
});
function freshRoleResponse(f,bits,{omitActor=false}={}) {
  const roles=new Collection(f.guild.roles.cache);
  if(omitActor) roles.delete(ACTOR_ROLE);
  else roles.set(ACTOR_ROLE,new Role(f.guild.client,{id:ACTOR_ROLE,name:'fresh-role',permissions:String(bits)},f.guild));
  return roles;
}
test('new Administrator role permission from the fresh role response overrides stale non-admin cache', async()=>{
  const f=fixture({actorRoleBits:P.ManageGuild}); assert.equal(f.guild.members.cache.get(ADMIN).permissions.has(P.Administrator),false);
  f.guild.roles.fetch=async()=>freshRoleResponse(f,P.Administrator);
  assert.equal((await check(f)).databaseRead,'VERIFIED');
});
for(const deleted of [false,true]) test('revoked/deleted Administrator role fails closed despite stale cached role: '+deleted,async()=>{
  const f=fixture(); let reads=0;
  assert.equal(f.guild.members.cache.get(ADMIN).permissions.has(P.Administrator),true);
  f.guild.roles.fetch=async()=>freshRoleResponse(f,P.ManageGuild,{omitActor:deleted});
  await assert.rejects(service.createDiagnostic({readSaved:()=>{reads++;return C;}})(f.context),{code:'ADMIN_REQUIRED'});
  assert.equal(reads,0); assert.ok(!f.calls.some(c=>c[0]==='channel'));
});
test('all current roles including everyone contribute to Administrator permission',async()=>{
  const f=fixture({actorId:OTHER,base:P.Administrator}); assert.equal((await check(f)).status,'PASS');
});
for(const boundary of ['member','roles']) test('failed fresh '+boundary+' fetch denies without protected reads or raw errors',async()=>{
  const f=fixture(); let reads=0;
  if(boundary==='member') f.guild.members.fetch=async()=>{throw Error('SECRET membership response');};
  else f.guild.roles.fetch=async()=>{throw Error('SECRET roles response');};
  await assert.rejects(service.createDiagnostic({readSaved:()=>{reads++;}})(f.context),e=>e.code==='ADMIN_UNVERIFIED'&&!e.message.includes('SECRET'));
  assert.equal(reads,0); assert.ok(!f.calls.some(c=>c[0]==='channel'));
});
for(const failure of ['wrong member','wrong member guild','wrong role guild','missing everyone','wrong guild']) test('fresh authorization identity mismatch fails closed: '+failure,async()=>{
  const f=fixture(); let reads=0;
  if(failure==='wrong member') f.guild.members.fetch=async()=>f.guild.members.cache.get(OWNER);
  if(failure==='wrong member guild') f.guild.members.fetch=async()=>({id:ADMIN,guild:{id:OTHER}});
  if(failure==='wrong role guild') {const roles=freshRoleResponse(f,P.Administrator);roles.set(ACTOR_ROLE,{id:ACTOR_ROLE,guild:{id:OTHER},permissions:{bitfield:P.Administrator}});f.guild.roles.fetch=async()=>roles;}
  if(failure==='missing everyone') {const roles=freshRoleResponse(f,P.Administrator);roles.delete(G);f.guild.roles.fetch=async()=>roles;}
  if(failure==='wrong guild') f.client.guilds.fetch=async()=>({id:OTHER});
  await assert.rejects(service.createDiagnostic({readSaved:()=>{reads++;}})(f.context),{code:'ADMIN_UNVERIFIED'});
  assert.equal(reads,0); assert.ok(!f.calls.some(c=>c[0]==='channel'));
});
test('command advertises Administrator permission and sanitizes authorization denials',async t=>{
  const schema=command.data.toJSON(); assert.equal(schema.default_member_permissions,String(P.Administrator));
  assert.match(schema.description,/Administrator-only/);
  for(const code of ['ADMIN_REQUIRED','ADMIN_UNVERIFIED']) {
    const mock=t.mock.method(service,'verify',async()=>{throw new service.DiagnosticError(code);});
    let reply;await command.execute({guildId:G,user:{id:ADMIN},deferReply:async p=>assert.equal(p.flags,MessageFlags.Ephemeral),editReply:async p=>{reply=p;}});
    assert.match(reply.content,/administrator/i); assert.doesNotMatch(reply.content,/owner|SECRET|stack/);
    assert.deepEqual(reply.allowedMentions,{parse:[]});mock.mock.restore();
  }
});

test('Administrator from any currently assigned role is accepted without Manage Guild on the primary role',async()=>{
  const f=fixture({actorRoleBits:P.ManageMessages,roleBits:P.Administrator});
  const fresh=new GuildMember(f.guild.client,{user:{id:ADMIN,username:'fresh'},roles:[ACTOR_ROLE,ROLE]},f.guild);
  f.guild.members.fetch=async()=>fresh;
  assert.equal((await check(f)).status,'PASS');
});
test('permission revocation is rechecked on the same diagnostic instance after cooldown',async()=>{
  const f=fixture();let at=NOW,reads=0;
  const verify=service.createDiagnostic({now:()=>at,readSaved:()=>{reads++;return C;}});
  assert.equal((await verify(f.context)).status,'PASS'); assert.equal(reads,1);
  at+=COOLDOWN_MS;
  f.guild.roles.fetch=async()=>freshRoleResponse(f,0n);
  await assert.rejects(verify(f.context),{code:'ADMIN_REQUIRED'});assert.equal(reads,1);
});
