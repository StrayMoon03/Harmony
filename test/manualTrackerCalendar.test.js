const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const http=require('node:http'),{once}=require('node:events'),{pathToFileURL}=require('node:url');
const {generateKeyPairSync}=require('node:crypto');
process.env.HARMONY_DB_PATH=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'manual-tracker-')),'test.sqlite');
process.env.HARMONY_RADAR_TRANSLATION_PROVIDER='disabled';
const service=require('../src/services/visualTrackerService'),protocol=require('../src/services/visualTrackerProtocol');
const calendar=require('../src/stores/eventSchedulerStore'),radar=require('../src/stores/radarStore');
const {getDb,closeDb}=require('../src/db/sqlite');
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const context='1523195553662636072',target='1516896083358253338',actor='1060717660175863869',channelId='1537014114230997002';
const env={HARMONY_MANUAL_TRACKER_ENABLED:'true',HARMONY_VISUAL_TRACKER_ENABLED:'false',HARMONY_VISUAL_TRACKER_ENVIRONMENT:'test',HARMONY_VISUAL_TRACKER_SECRET:'s'.repeat(32),HARMONY_TRACKER_CONTEXT_GUILD_ID:context,HARMONY_VISUAL_TRACKER_OWNER_UID:'owner',HARMONY_VISUAL_TRACKER_OWNER_DISCORD_ID:actor,HARMONY_VISUAL_TRACKER_CALENDAR_CHANNEL_ID:channelId,HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM:privateKey.export({type:'pkcs8',format:'pem'})};
test.after(()=>closeDb());
function fixture(){
 const messages=[];let permitted=true;
 const channel={id:channelId,guildId:target,isTextBased:()=>true,messages:{fetch:async id=>messages.find(m=>m.id===id)},send:async body=>{const m={id:String(1579041421292470342n+BigInt(messages.length)),body,edit:async b=>{m.body=b;return m;},delete:async()=>{}};messages.push(m);return m;}};
 const guild=id=>({id,ownerId:'other',members:{fetch:async()=>({permissions:{has:()=>permitted}})},channels:{cache:new Map([[channelId,channel]]),fetch:async()=>channel}});
 const client={user:{id:'bot'},guilds:{cache:new Map([[context,guild(context)],[target,guild(target)]])}};
 radar.saveSettings(context,'radar',target);calendar.setCalendarChannels(target,channelId,null);
 return {client,messages,deny:()=>{permitted=false;}};
}
test('manual switch enables only receiving; Radar export remains disabled with no Hub import URL',async()=>{
 assert.equal(service.config(env),null);assert.equal(service.config(env,{publication:true}).manualOnly,true);
 assert.equal(service.suppressDiscord({guild_id:context},env),false);
 let calls=0;await service.exportRadar(context,{env,fetchImpl:async()=>{calls++;}});assert.equal(calls,0);
 const f=fixture(),c=service.config(env,{publication:true});
 await assert.rejects(service.approve(f.client,JSON.stringify({environment:'test',schema_version:protocol.VERSION,record_type:'tracker_calendar_approval',ownerUid:'owner',discovery_id:'web-radar-denied',revision:1,action:'publish',radarGuildId:context,draft:{}}),c),/manual_publication_only/);
});
test('manual owner request still requires existing authorization in both guilds',async()=>{
 const f=fixture();f.deny();await assert.rejects(service.destination(f.client,service.config(env,{publication:true})),/permission|admin|authorized|owner/i);
});
test('actual HTTP manual Tracker → Harmony → temporary SQLite/fake Discord: publish, lost acknowledgment, update and cancel',{skip:!process.env.MANUAL_TRACKER_SOURCE_DIR},async t=>{
 const root=process.env.MANUAL_TRACKER_SOURCE_DIR;
 assert.ok(root,'Set MANUAL_TRACKER_SOURCE_DIR to the reviewed Phase 1 Tracker checkout.');
 const {createManualCalendar}=await import(pathToFileURL(path.join(root,'server/manualCalendar.mjs')));
 const {createApi}=await import(pathToFileURL(path.join(root,'server/http.mjs')));
 const f=fixture(),handler=service.handler(f.client,{env});
 const receiver=http.createServer(async(req,res)=>{if(!await handler(req,res)){res.writeHead(404);res.end();}});receiver.listen(0,'127.0.0.1');await once(receiver,'listening');
 t.after(()=>new Promise(resolve=>receiver.close(resolve)));
 const receiverUrl=`http://127.0.0.1:${receiver.address().port}`;
 const rows=new Map();let tail=Promise.resolve(),loseAck=true;
 const repo={transact(id,fn){const p=tail.then(async()=>{const next=await fn(structuredClone(rows.get(id)));rows.set(id,structuredClone(next));return next;});tail=p.catch(()=>{});return p;}};
 const input={title:'Synthetic manual test',eventType:'Scheduled Event',originalDateTime:'2027-01-20T19:30',originalTimeZone:'America/New_York',status:'Confirmed',confirmationLevel:'Official Confirmed',reviewState:'Needs Review',sourceName:'',sourceUrl:'',sourcePublishedDate:'',viewingUrl:'',notes:'Synthetic only',ownerId:'owner'};
 rows.set('synthetic-manual',input);
 const c={environment:'test',uid:'owner',channel:channelId,url:'https://harmony.test',secret:env.HARMONY_VISUAL_TRACKER_SECRET,key:publicKey,fingerprint:protocol.hash(publicKey.export({type:'spki',format:'pem'}))};
 const bridge=createManualCalendar({repo,configuration:()=>c,authenticate:async token=>({uid:token,email_verified:true}),post:async(_url,raw,secret)=>{
   const response=await fetch(receiverUrl+'/tracker-calendar/approve',{method:'POST',headers:protocol.headers(secret,'POST','/tracker-calendar/approve',raw),body:raw});
   assert.equal(response.status,200);const result=await response.json();if(loseAck){loseAck=false;throw Error('Lost response after Discord success');}return result;
 }});
 const hub=http.createServer(createApi(bridge,{TRACKER_PUBLIC_ORIGIN:'https://tracker.test'}));hub.listen(0,'127.0.0.1');await once(hub,'listening');t.after(()=>new Promise(resolve=>hub.close(resolve)));
 async function action(action,version=0,token='owner') {return fetch(`http://127.0.0.1:${hub.address().port}/api/tracker/events/synthetic-manual/action`,{method:'POST',headers:{Origin:'https://tracker.test',Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({version,action,preview:rows.get('synthetic-manual')})});}
 const before=getDb().prepare('SELECT COUNT(*) n FROM scheduled_events').get().n;
 assert.equal((await action('approve',0,'stranger')).status,403);
 assert.equal((await action('approve')).status,409);
 assert.equal(getDb().prepare('SELECT COUNT(*) n FROM scheduled_events').get().n,before+1);
 assert.equal((await action('retry')).status,200);
 const first=rows.get('synthetic-manual').integration.receipt;
 assert.match(first.calendar_reference.url,new RegExp('https://discord.com/channels/'+target+'/'+channelId+'/'));
 assert.equal(f.messages.length,1);
 await action('approve');assert.equal(f.messages.length,1);
 await bridge.edit('synthetic-manual',{...input,title:'Corrected title',originalDateTime:'2027-02-20T19:30'},0,'owner');
 assert.equal((await action('approve',1)).status,200);
 const second=rows.get('synthetic-manual').integration.receipt;assert.equal(second.calendar_event_id,first.calendar_event_id);
 assert.equal(calendar.getEvent(target,first.calendar_event_id).event_at,'2027-02-21T00:30:00.000Z');
 assert.equal((await action('cancel',1)).status,200);
 assert.ok(getDb().prepare('SELECT cancelled_at FROM scheduled_events WHERE id=?').get(first.calendar_event_id).cancelled_at);
 assert.equal(getDb().prepare('SELECT COUNT(*) n FROM scheduled_events').get().n,before+1);
 assert.equal(rows.get('synthetic-manual').integration.status,'Canceled on Calendar');
});
