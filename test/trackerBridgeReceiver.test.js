const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { generateKeyPairSync, verify, createHash } = require('node:crypto');
process.env.HARMONY_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-production-receiver-')), 'test.sqlite');
const inbox = require('../src/stores/trackerWorkspaceStore');
const receiver = require('../src/services/trackerBridgeReceiver');
const { signerFromPem } = require('../src/services/trackerBridgeReceipt');
const { getDb, closeDb } = require('../src/db/sqlite');
const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
function approved(id = 'receiver-1', revision = 1) {
  return { schema_version:'1.0',record_type:'discovery_envelope',discovery_id:id,revision,synthetic:false,
    origin:'youtiful_stay_tracker',tracker_page_id:'page-test',research_state:'ready_for_import',
    event:{title:'Receiver event',status:'confirmed',original_timing:{date:'2099-12-20',start_time:'20:00',timezone:'Asia/Seoul'}},verification:{status:'verified'} };
}
let next = 0;
function fixture(values = [approved()]) {
  const context = 'context-' + ++next;
  const env = { HARMONY_TRACKER_BRIDGE_ENABLED:'true',HARMONY_TRACKER_BRIDGE_REPO:'owner/private-bridge',HARMONY_TRACKER_BRIDGE_TOKEN:'test-token',HARMONY_TRACKER_CONTEXT_GUILD_ID:context,HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM:key };
  const raw = values.map(e => Buffer.from(JSON.stringify(e,null,2)+'\r\n'));
  const blobs = new Map(raw.map((b,i) => ['blob-' + i,b]));
  const receipts = new Map(), requests = [];
  let uploadFailure = false, privateRepo = true, truncated = false, interruptAfterPut = false;
  const fetchImpl = async (url, options) => {
    requests.push({ url, method:options.method });
    const route = new URL(url).pathname.replace('/repos/owner/private-bridge','');
    const json = value => new Response(JSON.stringify(value),{status:200});
    if (!route) return json({ private:privateRepo });
    if (route==='/git/trees/main') return json({tree:[{path:'envelopes',type:'tree',sha:'envelope-tree'}]});
    if (route==='/git/trees/envelope-tree') return json({truncated,tree:[...new Set(values.map(e=>e.discovery_id))].map(id=>({path:id,type:'tree',sha:'dir-'+id}))});
    if (route.startsWith('/git/trees/dir-')) {
      const id = route.slice('/git/trees/dir-'.length);
      return json({tree:values.map((e,i)=>({path:e.revision+'.json',type:'blob',sha:'blob-'+i,id:e.discovery_id})).filter(e=>e.id===id)});
    }
    if (route.startsWith('/git/blobs/')) return new Response(blobs.get(route.slice('/git/blobs/'.length)),{status:200});
    if (route.startsWith('/contents/receipts/harmony/')) {
      if (options.method==='PUT') {
        if (uploadFailure) return new Response('',{status:503});
        const content=JSON.parse(options.body).content; receipts.set(route,content);
        if (interruptAfterPut) { interruptAfterPut=false; throw new Error('Lost response after durable GitHub PUT'); }
        return json({content:{sha:'acknowledged-git-blob'}});
      }
      return receipts.has(route)?json({encoding:'base64',content:receipts.get(route)}):new Response('',{status:404});
    }
    throw new Error('Unexpected test route '+route);
  };
  return { context,env,raw,blobs,receipts,requests,fetchImpl,poll:()=>receiver.pollOnce({env,fetchImpl}),
    failUploads:v=>uploadFailure=v,privateRepo:v=>privateRepo=v,truncated:v=>truncated=v,interruptPut:()=>interruptAfterPut=true };
}
function verifyReceipt(receipt,pem) {
  const {signature,...unsigned}=receipt;
  return verify(null,Buffer.from(JSON.stringify(unsigned)),pem,Buffer.from(signature.value_base64url,'base64url'));
}
test.after(()=>closeDb());
test('disabled/missing/invalid signing configuration cannot initiate any network request',async()=>{
  for(const env of [{},{HARMONY_TRACKER_BRIDGE_ENABLED:'true'},{...fixture().env,HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM:''}]) {
    assert.equal((await receiver.pollOnce({env,fetchImpl:()=>assert.fail('Disabled receiver must not fetch')})).configured,false);
  }
  assert.throws(()=>receiver.config({...fixture().env,HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM:'bad-private-key'}),/invalid/);
  const rsa=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'});
  assert.throws(()=>signerFromPem(rsa),/Ed25519/);
});
test('genuine exact-byte inbox processing precedes signed receipt upload and never publishes calendar',async()=>{
  const f=fixture(),r=await f.poll();assert.equal(r.imported,1);assert.equal(r.acknowledged,1);assert.deepEqual(r.errors,[]);
  const row=inbox.get(f.context,'receiver-1');assert.equal(row.envelope_json,f.raw[0].toString());
  const saved=inbox.receipt(f.context,'receiver-1',1), receipt=JSON.parse(saved.receipt_json),signer=signerFromPem(key);
  assert.equal(receipt.envelope_sha256,createHash('sha256').update(f.raw[0]).digest('hex'));
  assert.equal(receipt.environment,'production');assert.equal(receipt.outcome,'imported');assert.equal(receipt.calendar_published,false);
  assert.equal(verifyReceipt(receipt,signer.publicKey),true);assert.equal(receipt.signature.key_id,signer.fingerprint);
  assert.ok(saved.uploaded_at);assert.equal(f.receipts.size,1);assert.equal(getDb().prepare('SELECT COUNT(*) n FROM scheduled_events').get().n,0);
});
test('restart-equivalent replay preserves exact logical receipt; old conflicting revisions never overwrite newer inbox state',()=>{
  const f=fixture(),signer=signerFromPem(key),a=inbox.importApprovedRaw(f.context,f.raw[0],{signReceipt:signer.signReceipt});
  closeDb();const again=inbox.importApprovedRaw(f.context,f.raw[0],{signReceipt:signer.signReceipt});
  assert.equal(again.outcome,'matched');assert.equal(again.receipt.receipt_json,a.receipt.receipt_json);
  inbox.importApprovedRaw(f.context,JSON.stringify(approved('receiver-1',2)),{signReceipt:signer.signReceipt});closeDb();
  assert.equal(inbox.importApprovedRaw(f.context,f.raw[0],{signReceipt:signer.signReceipt}).receipt.receipt_json,a.receipt.receipt_json);
  assert.throws(()=>inbox.importApprovedRaw(f.context,Buffer.concat([f.raw[0],Buffer.from('\n')]),{signReceipt:signer.signReceipt}),/conflict/);
  assert.equal(inbox.get(f.context,'receiver-1').revision,2);
});
test('failed uploads remain durable and recover on restart without duplicate inbox/calendar',async()=>{
  const f=fixture();f.failUploads(true);await f.poll();const before=inbox.receipt(f.context,'receiver-1',1).receipt_json;
  assert.equal(inbox.receipt(f.context,'receiver-1',1).uploaded_at,null);closeDb();f.failUploads(false);
  await f.poll();assert.equal(inbox.receipt(f.context,'receiver-1',1).receipt_json,before);assert.equal(f.receipts.size,1);
  assert.equal(inbox.waiting(f.context).length,1);assert.equal(getDb().prepare('SELECT COUNT(*) n FROM scheduled_events').get().n,0);
});
test('lost GitHub PUT response reuses matching remote receipt instead of overwriting',async()=>{
  const f=fixture();f.interruptPut();await f.poll();closeDb();await f.poll();
  assert.ok(inbox.receipt(f.context,'receiver-1',1).uploaded_at);
  assert.equal(f.requests.filter(r=>r.method==='PUT').length,1);
});
test('conflicting remote receipt is preserved and not marked delivered',async()=>{
  const f=fixture();f.receipts.set('/contents/receipts/harmony/receiver-1/1.json',Buffer.from('different receipt').toString('base64'));
  const r=await f.poll();assert.match(r.errors.join(' '),/conflict/);assert.equal(inbox.receipt(f.context,'receiver-1',1).uploaded_at,null);
  assert.equal(f.requests.filter(r=>r.method==='PUT').length,0);
});
test('synthetic and unfinished envelopes get no production acknowledgment',async()=>{
  const f=fixture([{...approved('probe'),synthetic:true},{...approved('draft'),research_state:'needs_verification'}]);
  const r=await f.poll();assert.equal(r.skipped,2);assert.equal(inbox.waiting(f.context).length,0);assert.equal(f.receipts.size,0);
});
test('public/truncated repositories fail closed with explicit limitation',async()=>{
  const f=fixture();f.privateRepo(false);assert.match((await f.poll()).errors[0],/private/);assert.equal(inbox.waiting(f.context).length,0);
  f.privateRepo(true);f.truncated(true);assert.match((await f.poll()).errors[0],/bounds/);
});
test('bounded traversal persists continuation over restart and eventually visits later directories',async()=>{
  const f=fixture(Array.from({length:9},(_,n)=>approved('event-'+n)));
  for(let n=0;n<8;n++){const before=f.requests.length;const r=await f.poll();assert.ok(f.requests.length-before<=receiver.LIMITS.requests);assert.ok(r.imported+r.matched<=receiver.LIMITS.envelopes);closeDb();}
  assert.equal(inbox.waiting(f.context).length,9);
});
test('same directory with many revisions resumes without replaying its entire history each cycle',async()=>{
  const f=fixture(Array.from({length:7},(_,n)=>approved('many-revisions',n+1)));
  const first=await f.poll();assert.ok(first.imported+first.matched<=4);closeDb();await f.poll();
  assert.equal(inbox.get(f.context,'many-revisions').revision,7);
  assert.equal(f.requests.filter(r=>r.url.includes('/git/blobs/')).length,7);
});
test('signing failure rolls back inbox and receipt together; no false processing acknowledgment',()=>{
  const f=fixture();assert.throws(()=>inbox.importApprovedRaw(f.context,f.raw[0],{signReceipt:()=>{throw new Error('signing failure');}}),/signing failure/);
  assert.equal(inbox.get(f.context,'receiver-1'),null);assert.equal(inbox.receipt(f.context,'receiver-1',1),null);
});
test('conflicting envelope bytes after restart get no success acknowledgment or remote rewrite',async()=>{
  const f=fixture();await f.poll();const receipt=inbox.receipt(f.context,'receiver-1',1).receipt_json;
  closeDb();f.blobs.set('blob-0',Buffer.concat([f.raw[0],Buffer.from('\n')]));
  const r=await f.poll();assert.match(r.errors.join(' '),/conflict/);assert.equal(r.imported,0);
  assert.equal(inbox.receipt(f.context,'receiver-1',1).receipt_json,receipt);assert.equal(f.requests.filter(r=>r.method==='PUT').length,1);
});
test('numeric revision traversal handles revision 10 after 9 and resumes within directory budget',async()=>{
  const f=fixture(Array.from({length:12},(_,n)=>approved('numeric-revisions',n+1)));
  for(let n=0;n<3;n++){const r=await f.poll();assert.ok(r.requests<=12);closeDb();}
  assert.equal(inbox.get(f.context,'numeric-revisions').revision,12);
  for(let revision=1;revision<=12;revision++)assert.ok(inbox.receipt(f.context,'numeric-revisions',revision));
});
test('production key is receiver-owned; producer signature/key claims do not choose it and key reuse survives restart',()=>{
  const f=fixture(),e=approved();e.signature={key_id:'producer-chosen'};e.public_key_pem='untrusted';
  const signer=signerFromPem(key),first=inbox.importApprovedRaw(f.context,JSON.stringify(e),{signReceipt:signer.signReceipt});
  closeDb();const again=inbox.importApprovedRaw(f.context,JSON.stringify(e),{signReceipt:signerFromPem(key).signReceipt});
  const r=JSON.parse(again.receipt.receipt_json);assert.equal(r.signature.key_id,signer.fingerprint);assert.equal(first.receipt.receipt_json,again.receipt.receipt_json);
});
test('GitHub authentication failure never creates an inbox row or success receipt',async()=>{
  const f=fixture();const r=await receiver.pollOnce({env:f.env,fetchImpl:async()=>new Response('',{status:401})});
  assert.match(r.errors.join(' '),/HTTP 401/);assert.equal(inbox.waiting(f.context).length,0);assert.equal(inbox.pendingReceipts(f.context).length,0);
});
test('oversized GitHub metadata response stops within byte/request bounds without import',async()=>{
  const f=fixture();let count=0;const r=await receiver.pollOnce({env:f.env,fetchImpl:async()=>++count===1?new Response(JSON.stringify({private:true})):new Response('x'.repeat(1048577))});
  assert.match(r.errors.join(' '),/safety limit/);assert.equal(count,2);assert.equal(inbox.waiting(f.context).length,0);
});
