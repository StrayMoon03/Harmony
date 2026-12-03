const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createHash, generateKeyPairSync } = require('node:crypto');
process.env.HARMONY_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-preflight-')), 'test.sqlite');
const { createPreflight, EXPECTED, BOUNDS } = require('../src/services/trackerBridgePreflight');
const { signerFromPem } = require('../src/services/trackerBridgeReceipt');
const calendar = require('../src/stores/eventSchedulerStore');
const { getDb, closeDb } = require('../src/db/sqlite');
const privateKey = generateKeyPairSync('ed25519').privateKey.export({ type:'pkcs8', format:'pem' });
const signer = signerFromPem(privateKey);
const expected = { ...EXPECTED, fingerprint: signer.fingerprint };
const forbidden = () => assert.fail('Preflight attempted a forbidden write');
function fixture() {
  const env = Object.freeze({ HARMONY_TRACKER_BRIDGE_ENABLED:'false', HARMONY_TRACKER_BRIDGE_REPO:EXPECTED.repo,
    HARMONY_TRACKER_CONTEXT_GUILD_ID:EXPECTED.guildId, HARMONY_TRACKER_BRIDGE_TOKEN:'TEST_SECRET_DO_NOT_LOG', HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM:privateKey });
  calendar.setOwnerWorkspace(EXPECTED.guildId, 'existing-room', 'existing-message');
  const calls = [], discordReads = [];
  const message = { id:'existing-message', author:{id:'harmony'}, embeds:[{title:'📅 OWNER EVENT WORKSPACE'}], edit:forbidden, delete:forbidden };
  const channel = { guildId:EXPECTED.guildId, isTextBased:()=>true, messages:{fetch:async query=>{discordReads.push(query);return message;}}, send:forbidden, edit:forbidden };
  const guild = { id:EXPECTED.guildId, name:'Harmony', channels:{fetch:async id=>{assert.equal(id,'existing-room');return channel;}} };
  const client = { user:{id:'harmony'}, guilds:{fetch:async id=>{assert.equal(id,EXPECTED.guildId);return guild;}} };
  const publicBytes = Buffer.from(signer.publicKey);
  const blobSha = createHash('sha1').update(Buffer.concat([Buffer.from('blob '+publicBytes.length+'\0'),publicBytes])).digest('hex');
  const fetchImpl = async(url,options)=>{
    calls.push({url,options});
    assert.equal(options.headers.Authorization,'Bearer '+env.HARMONY_TRACKER_BRIDGE_TOKEN);
    assert.ok(options.signal instanceof AbortSignal);
    if(url.endsWith('/git/blobs')) {
      assert.equal(options.method,'POST');
      assert.deepEqual(JSON.parse(options.body),{content:publicBytes.toString('base64'),encoding:'base64'});
      return Response.json({sha:blobSha});
    }
    assert.equal(options.method,'GET');
    if(url.includes('/contents/')) return Response.json({sha:blobSha,encoding:'base64',content:publicBytes.toString('base64')});
    return Response.json({id:EXPECTED.repoId,private:true});
  };
  return {env,calls,discordReads,message,channel,guild,client,fetchImpl,blobSha,run:(patch={})=>createPreflight({expected,fetchImpl,...patch})(client,env)};
}
test.after(()=>closeDb());
test('complete disabled configuration verifies actual credential read/write, guild, saved workspace and pinned Ed25519 key',async()=>{
  const f=fixture(),result=await f.run();
  assert.equal(result.status,'PASS');assert.equal(result.receiver_enabled,false);
  assert.deepEqual(result.checks,{configuration_complete:true,signing_key:true,context_guild:true,saved_workspace:true,token_authentication:true,private_repository:true,contents_read:true,contents_write:true});
  assert.equal(result.signing_fingerprint,signer.fingerprint);assert.equal(result.context_guild_id,EXPECTED.guildId);
  assert.equal(f.calls.length,3);assert.deepEqual(f.discordReads,[{message:'existing-message',force:true}]);
  assert.equal(f.env.HARMONY_TRACKER_BRIDGE_ENABLED,'false');
  assert.doesNotMatch(JSON.stringify(result),/TEST_SECRET|PRIVATE KEY|existing-room|existing-message/);
});
test('preflight leaves existing calendar history and saved workspace record byte-for-byte unchanged',async()=>{
  const f=fixture();calendar.createCalendarEvent({guildId:EXPECTED.guildId,calendarType:'stray_kids',title:'Historical event',eventDate:'2026-01-01',allDay:true,category:'content',createdBy:'owner'});
  const snapshot=()=>JSON.stringify({events:getDb().prepare('SELECT * FROM scheduled_events ORDER BY id').all(),candidates:getDb().prepare('SELECT * FROM calendar_candidates').all(),workspace:calendar.getOwnerWorkspace(EXPECTED.guildId),inbox:getDb().prepare('SELECT * FROM tracker_workspace_inbox').all(),receipts:getDb().prepare('SELECT * FROM tracker_bridge_receipts').all()});
  const before=snapshot();assert.equal((await f.run()).status,'PASS');assert.equal(snapshot(),before);
  assert.equal((await f.run()).status,'PASS');assert.equal(snapshot(),before);
  assert.equal(f.calls.filter(c=>c.options.method==='POST').length,2);
  assert.ok(f.calls.every(c=>!c.url.includes('/refs')&&!c.url.includes('/commits')&&!c.url.includes('/receipts')&&!c.url.includes('/envelopes')));
});
test('missing configuration and enabled receiver are skipped with ZERO requests and no flag mutation',async()=>{
  const f=fixture(),run=createPreflight({expected,fetchImpl:forbidden});
  const missing=await run(f.client,{});assert.equal(missing.status,'SKIPPED');
  const incomplete=await run(f.client,{...f.env,HARMONY_TRACKER_BRIDGE_TOKEN:''});assert.equal(incomplete.reason,'INCOMPLETE_CONFIGURATION');
  const enabled=Object.freeze({...f.env,HARMONY_TRACKER_BRIDGE_ENABLED:'true'});
  assert.equal((await run(f.client,enabled)).reason,'RECEIVER_MUST_BE_DISABLED');assert.equal(enabled.HARMONY_TRACKER_BRIDGE_ENABLED,'true');
});
for(const [name,patch,reason] of [
  ['wrong configured repository',{HARMONY_TRACKER_BRIDGE_REPO:'owner/other'},'WRONG_REPOSITORY_OR_CONTEXT'],
  ['wrong configured guild',{HARMONY_TRACKER_CONTEXT_GUILD_ID:'999'},'WRONG_REPOSITORY_OR_CONTEXT'],
  ['malformed private key',{HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM:'TEST_SECRET_MALFORMED_KEY'},'INVALID_SIGNING_CONFIGURATION'],
])test('rejects '+name+' without remote requests or secret disclosure',async()=>{
  const f=fixture(),r=await createPreflight({expected,fetchImpl:forbidden})(f.client,{...f.env,...patch});
  assert.equal(r.status,'FAIL');assert.equal(r.reason,reason);assert.doesNotMatch(JSON.stringify(r),/TEST_SECRET|PRIVATE KEY/);
});
test('unexpected receiver fingerprint fails before any GitHub or Discord request',async()=>{
  const f=fixture();f.client.guilds.fetch=forbidden;const r=await f.run({expected:EXPECTED});
  assert.equal(r.reason,'SIGNING_FINGERPRINT_MISMATCH');assert.equal(f.calls.length,0);
});
for(const [name,change,reason]of[
 ['wrong guild name',f=>f.guild.name='Another server','WRONG_GUILD'],
 ['wrong channel guild',f=>f.channel.guildId='other','WORKSPACE_CHANNEL_MISMATCH'],
 ['wrong message ID',f=>f.message.id='other','WORKSPACE_MESSAGE_MISMATCH'],
 ['another author',f=>f.message.author.id='other','WORKSPACE_MESSAGE_MISMATCH'],
 ['wrong message type',f=>f.message.embeds=[{title:'Ordinary calendar'}],'WORKSPACE_MESSAGE_MISMATCH'],
])test('workspace verification rejects '+name+' without sending/editing messages',async()=>{
  const f=fixture();change(f);const r=await f.run();assert.equal(r.reason,reason);assert.equal(f.calls.length,0);
});
test('unconfigured saved workspace is not created or replaced',async()=>{
  const f=fixture();const r=await f.run({getWorkspace:()=>null});assert.equal(r.reason,'WORKSPACE_NOT_CONFIGURED');assert.equal(f.calls.length,0);
});
test('bad credentials/read permissions fail safely with HTTP status only',async()=>{
 for(const status of [401,403,404]){const f=fixture();const r=await f.run({fetchImpl:async()=>new Response('TEST_SECRET_SERVER_BODY',{status})});
  assert.equal(r.status,'FAIL');assert.equal(r.http_status,status);assert.equal(r.failed_stage,'repository_read');assert.doesNotMatch(JSON.stringify(r),/TEST_SECRET|PRIVATE KEY/);}
});
test('read-only token fails the actual Contents write check; no false PASS',async()=>{
 const f=fixture(),r=await f.run({fetchImpl:(url,opts)=>url.endsWith('/git/blobs')?Promise.resolve(new Response('TEST_SECRET',{status:403})):f.fetchImpl(url,opts)});
 assert.equal(r.status,'FAIL');assert.equal(r.failed_stage,'contents_write');assert.equal(r.checks.contents_write,undefined);assert.equal(r.http_status,403);
});
for(const [name,body,reason]of[
 ['public repository',{id:EXPECTED.repoId,private:false},'WRONG_OR_PUBLIC_REPOSITORY'],
 ['wrong repository ID',{id:7,private:true},'WRONG_OR_PUBLIC_REPOSITORY'],
])test('rejects '+name,async()=>{const f=fixture();assert.equal((await f.run({fetchImpl:async()=>Response.json(body)})).reason,reason);});
test('a producer-supplied key cannot replace the independently pinned receiver public key',async()=>{
 const f=fixture();const r=await f.run({fetchImpl:(url,opts)=>url.includes('/contents/')?Promise.resolve(Response.json({encoding:'base64',content:Buffer.from('another key').toString('base64'),sha:f.blobSha})):f.fetchImpl(url,opts)});
 assert.equal(r.reason,'PUBLISHED_KEY_MISMATCH');assert.ok(!f.calls.some(c=>c.options.method==='POST'));
});
test('write acknowledgment must return the same existing content-addressed blob',async()=>{
 const f=fixture(),r=await f.run({fetchImpl:(url,opts)=>url.endsWith('/git/blobs')?Promise.resolve(Response.json({sha:'wrong'})):f.fetchImpl(url,opts)});
 assert.equal(r.reason,'CONTENTS_WRITE_NOT_CONFIRMED');assert.equal(r.status,'FAIL');
});
test('malformed or oversized GitHub responses are bounded and never echo provider body',async()=>{
 const f=fixture();assert.equal((await f.run({fetchImpl:async()=>new Response('TEST_SECRET_INVALID_JSON')})).reason,'GITHUB_INVALID_JSON');
 const r=await f.run({fetchImpl:async()=>new Response('x'.repeat(BOUNDS.responseBytes+1))});assert.equal(r.reason,'GITHUB_RESPONSE_TOO_LARGE');
});
test('raw adapter exceptions and spoofed error codes cannot leak tokens or private keys',async()=>{
 const f=fixture();f.client.guilds.fetch=async()=>{throw Object.assign(new Error(f.env.HARMONY_TRACKER_BRIDGE_TOKEN+privateKey),{preflightCode:privateKey});};
 const r=await f.run();assert.equal(r.reason,'PREFLIGHT_REQUEST_FAILED');assert.doesNotMatch(JSON.stringify(r),/TEST_SECRET|PRIVATE KEY/);
});
test('an unresponsive Discord read times out without blocking Harmony startup or initiating network writes',async()=>{
 const f=fixture();f.client.guilds.fetch=()=>new Promise(()=>{});
 const r=await f.run({bounds:{...BOUNDS,totalMs:15}});assert.equal(r.reason,'TIME_BUDGET_EXCEEDED');assert.equal(f.calls.length,0);
});
test('startup wiring initiates a nonblocking diagnostic separately from the unchanged receiver enable gate',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../src/index.js'),'utf8');
 assert.match(source,/client\.once\("clientReady", async \(\) => \{[\s\S]*?\n  startTrackerBridgePreflight\(client\);\n  startTrackerBridgeReceiver\(\);/);
 assert.doesNotMatch(source,/await startTrackerBridgePreflight/);
});
