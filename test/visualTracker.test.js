const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {generateKeyPairSync,createHash,verify}=require('node:crypto');
process.env.HARMONY_DB_PATH=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'visual-tracker-')),'isolated.sqlite');
process.env.HARMONY_RADAR_TRANSLATION_PROVIDER='disabled';
const radar=require('../src/stores/radarStore'),calendar=require('../src/stores/eventSchedulerStore'),inbox=require('../src/stores/trackerWorkspaceStore');
const service=require('../src/services/visualTrackerService'),protocol=require('../src/services/visualTrackerProtocol');
const {getDb,closeDb}=require('../src/db/sqlite');
const {privateKey,publicKey}=generateKeyPairSync('ed25519'),pem=privateKey.export({type:'pkcs8',format:'pem'});
const approve=(client,raw,c)=>service.approve(client,raw,c,{now:new Date('2026-12-04T17:00Z')});
function fixture(tag='fixture'){
 const context='1523195553662636072',target='222222222222222222',actor='333333333333333333',channelId='444444444444444444';
 const messages=[],member={permissions:{has:()=>true}};
 const channel={id:channelId,guildId:target,isTextBased:()=>true,messages:{fetch:async id=>messages.find(m=>m.id===id)},
 send:async body=>{const m={id:String(messages.length+1),body,edit:async b=>{m.body=b;return m;},delete:async()=>{}};messages.push(m);return m;}};
 const guild=id=>({id,ownerId:actor,members:{fetch:async()=>member},channels:{cache:new Map([[channelId,channel]]),fetch:async()=>channel}});
 const client={user:{id:'bot'},guilds:{cache:new Map([[context,guild(context)],[target,guild(target)]])}};
 radar.saveSettings(context,'radar',target);calendar.setCalendarChannels(target,channelId,null);
 radar.ensureSources(context,[{key:'sony-info',accountId:'official',url:'https://www.sonymusic.co.jp/'}]);
 const source=radar.listSources(context)[0];
 const item={id:'visual-livestream-'+tag,title:'Official livestream '+tag,summary:'Livestream: December 20, 2026 at 20:00 KST.',publishedAt:'2026-12-04',url:'https://www.sonymusic.co.jp/artist/StrayKids/info/991-'+tag};
 const d=radar.ingest(source,item,{category:'Event',members:[],eligibility:'Potential',confidence:'rule-based',reason:'Owner review required'}).discovery;
 const env={HARMONY_VISUAL_TRACKER_ENABLED:'true',HARMONY_VISUAL_TRACKER_ENVIRONMENT:'test',HARMONY_VISUAL_TRACKER_SECRET:'s'.repeat(32),HARMONY_VISUAL_TRACKER_IMPORT_URL:'https://tracker.test/api/harmony/discoveries',HARMONY_VISUAL_TRACKER_HUB_URL:'https://tracker.test/',
 HARMONY_TRACKER_CONTEXT_GUILD_ID:context,HARMONY_VISUAL_TRACKER_OWNER_UID:'owner',HARMONY_VISUAL_TRACKER_OWNER_DISCORD_ID:actor,
 HARMONY_VISUAL_TRACKER_CALENDAR_CHANNEL_ID:channelId,HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM:pem};
 const config=service.config(env),body={environment:'test',schema_version:protocol.VERSION,record_type:'tracker_calendar_approval',ownerUid:'owner',discovery_id:'web-fixture',revision:1,
 action:'publish',draft:{title:item.title,date:'2026-12-20',time:'20:00',timezone:'Asia/Seoul',category:'stream',description:'',sourceUrl:item.url}};
 return {context,target,client,messages,env,config,body,d,source,item};
}
const count=()=>getDb().prepare('SELECT COUNT(*) n FROM scheduled_events').get().n;
test.after(()=>closeDb());
test('combined cleanup/integration preserves genuine video releases and owner-confirmed schedules',()=>{
 const {calendarPrefill}=require('../src/services/radarCalendarPrefill');
 for(const provider of ['sony-info','youtube-uploads']) for(const summary of ['Music video release: December 8, 2026 at 20:00 KST.','Premiere: December 8, 2026 at 20:00 KST.']) {
  const s={provider,title:'Official Music Video Teaser',summary,canonical_url:'https://www.youtube.com/watch?v=ABCDEFGHIJK'};
  const d={title:s.title,category:'New Content',members:'[]'};
  const p=service.proposal(d,[s]),timing=calendarPrefill(d,s);
  assert.equal(p.originalDateTime,timing.date+'T'+timing.time,provider+' '+summary);
  assert.equal(p.originalTimeZone,timing.timezone);assert.equal(p.calendarEligible,true);
  assert.equal(p.timingCandidates.length,1);
 }
 const s={provider:'sony-info',title:'Official Music Video Teaser',summary:'Album release: January 5, 2027.'};
 const p=service.proposal({title:s.title,category:'Announcement',members:'[]',event_date:'2026-12-10'},[s]);
 assert.equal(p.originalDateTime,'2026-12-10');assert.equal(p.calendarEligible,true);
});
test('combined cleanup/integration excludes incidental album timing from every Tracker scheduling field',()=>{
 const s={provider:'sony-info',title:'Official Music Video Teaser',summary:'Album release: January 5, 2027.'};
 for(const category of ['New Content','Announcement','Release']) {
  const p=service.proposal({title:s.title,category,members:'[]'},[s]);
  assert.equal(p.originalDateTime,'');assert.equal(p.originalTimeZone,'');assert.equal(p.calendarEligible,false);
  assert.deepEqual(p.timingCandidates,[]);assert.equal(p.eastern,null);
 }
 s.summary+='\nLivestream: December 8, 2026 at 20:00 KST.';
 const p=service.proposal({title:s.title,category:'New Content',members:'[]'},[s]);
 assert.equal(p.originalDateTime,'2026-12-08T20:00');assert.equal(p.calendarEligible,true);
 assert.deepEqual(p.timingCandidates.map(e=>e.subject),['Livestream']);
});
test('HMAC binds exact bytes, path, time; disabled/malformed configuration fails closed',()=>{
 const raw='{"x":1}',secret='s'.repeat(32),headers=protocol.headers(secret,'POST','/path',raw);
 assert.equal(protocol.verify(secret,'POST','/path',raw,headers),true);assert.equal(protocol.verify(secret,'POST','/other',raw,headers),false);
 assert.equal(protocol.verify(secret,'POST','/path',raw+' ',headers),false);assert.equal(protocol.verify(secret,'POST','/path',raw,headers,Date.now()+400000),false);
 assert.throws(()=>inbox.validateReadyEnvelope({publication_authority:'visual_tracker_owner'}),/Reserved/);
 assert.equal(service.config({}),null);assert.throws(()=>service.config({HARMONY_VISUAL_TRACKER_ENABLED:'true'}));
});
test('original multilingual evidence/timing maps to partial safe tracker fields without publication',()=>{
 const f=fixture(),p=service.proposal(f.d,radar.supportingSources(f.d.id));assert.equal(p.originalDateTime,'2026-12-20T20:00');assert.equal(p.originalTimeZone,'Asia/Seoul');assert.equal(p.eastern.time,'06:00');assert.equal(p.reviewState,'Needs Review');assert.equal(count(),0);
 assert.equal(service.proposal({...f.d,title:'Livestream cancelled'},[{title:'Livestream cancelled',summary:'',provider:'sony-info'}]).status,'Canceled');
 assert.equal(service.proposal({...f.d,title:'Ticket application cancellation notice'},[{title:'Ticket application cancellation notice',summary:'',provider:'sony-info'}]).status,'Announced');
 const partial={...f.d,title:'영상 공개',summary:'',category:'New Content'};
 assert.equal(service.proposal(partial,[{title:'영상 공개',summary:'',provider:'sony-info'}]).originalDateTime,'');
});
test('bounded export retries identical bytes, restart keeps acknowledgment, verified cutover only suppresses acknowledged revisions',async()=>{
 const f=fixture();let calls=0;
 const fetchImpl=async(_url,options)=>{calls++;const b=JSON.parse(options.body);return new Response(JSON.stringify({outcome:'stored',discovery_id:b.discovery_id,revision:b.revision,envelope_sha256:protocol.hash(options.body)}));};
 await service.exportRadar(f.context,{env:f.env,fetchImpl,now:new Date('2026-12-04T17:00Z')});
 closeDb();await service.exportRadar(f.context,{env:f.env,fetchImpl,now:new Date('2026-12-04T17:00Z')});assert.equal(calls,1);
 assert.equal(service.suppressDiscord(f.d,f.env),false);
 const cutover={...f.env,HARMONY_VISUAL_TRACKER_MODE:'tracker-only',HARMONY_VISUAL_TRACKER_CUTOVER_VERIFIED:'true'};
 assert.equal(service.suppressDiscord(f.d,cutover),true);
 radar.ingest(f.source,{...f.item,summary:'Livestream: December 21, 2026 at 20:00 KST.'},{category:'Event',members:[],eligibility:'Potential',confidence:'rule-based',reason:'Owner review required'});
 assert.equal(service.suppressDiscord(f.d,cutover),false);
});
test('website approval creates one existing-calendar event; retry/restart returns identical signed receipt; next revision updates same event',async()=>{
 const f=fixture(),raw=JSON.stringify(f.body);const result=await approve(f.client,raw,f.config);
 assert.equal(result.calendar_published,true);assert.equal(result.destination.channelId,f.config.channel);const first=count();
 const {signature,...unsigned}=result;assert.equal(verify(null,Buffer.from(JSON.stringify(unsigned)),publicKey,Buffer.from(signature.value_base64url,'base64url')),true);
 closeDb();assert.deepEqual(await approve(f.client,raw,f.config),result);assert.equal(count(),first);
 await assert.rejects(approve(f.client,raw+' ',f.config),/conflict/);
 const updated=await approve(f.client,JSON.stringify({...f.body,revision:2,expectedEventHash:result.calendar_event_hash,draft:{...f.body.draft,date:'2026-12-21'}}),f.config);
 assert.equal(updated.calendar_event_id,result.calendar_event_id);assert.equal(count(),first);assert.equal(calendar.getEvent(f.target,result.calendar_event_id).event_date,'2026-12-21');
});
test('cancellation is explicit, keeps identity and no duplicate; mismatched destination is rejected before publication',async()=>{
 const f=fixture(),body={...f.body,discovery_id:'web-cancel'};const first=await approve(f.client,JSON.stringify(body),f.config),before=count();
 assert.equal(calendar.getEvent(f.target,first.calendar_event_id).cancelled_at,null);
 const cancelled=await approve(f.client,JSON.stringify({...body,revision:2,action:'cancel',expectedEventHash:first.calendar_event_hash}),f.config);
 assert.equal(cancelled.calendar_event_id,first.calendar_event_id);assert.ok(getDb().prepare('SELECT cancelled_at FROM scheduled_events WHERE id=?').get(first.calendar_event_id).cancelled_at);assert.equal(count(),before);
 await assert.rejects(approve(f.client,JSON.stringify({...body,discovery_id:'web-wrong-target'}),{...f.config,channel:'555555555555555555'}),/mismatch/);assert.equal(count(),before);
});
test('interrupted final acknowledgment retries existing durable event; Discord refresh outage never claims Published',async t=>{
 const f=fixture(),body={...f.body,discovery_id:'web-crash'},raw=JSON.stringify(body),before=count();
 const original=inbox.savePollCursor;let fail=true;
 t.mock.method(inbox,'savePollCursor',(key,value)=>{if(fail && key.startsWith('visual-approval:')){fail=false;throw Error('simulated process interruption');}return original(key,value);});
 await assert.rejects(approve(f.client,raw,f.config),/interruption/);assert.equal(count(),before+1);closeDb();
 const receipt=await approve(f.client,raw,f.config);assert.equal(count(),before+1);assert.equal(receipt.calendar_published,true);
 const scheduler=require('../src/services/eventSchedulerService');const publish=scheduler.publishMonthlyCalendar;
 let outage=true;t.mock.method(scheduler,'publishMonthlyCalendar',async(...args)=>{if(outage)throw Error('Discord outage');return publish(...args);});
 const other=JSON.stringify({...body,discovery_id:'web-refresh-outage'}),delivered=await approve(f.client,other,f.config);
 assert.equal(delivered.outcome,'delivered');assert.equal(delivered.calendar_published,false);
 outage=false;
 const repaired=await approve(f.client,other,f.config);assert.equal(repaired.outcome,'published');assert.equal(repaired.calendar_event_id,delivered.calendar_event_id);
});
test('source changes and wrong principal cannot publish a stale approval',async()=>{
 const f=fixture(),before=count();await assert.rejects(approve(f.client,JSON.stringify({...f.body,discovery_id:'web-stale',radarGuildId:f.context,radarDiscoveryId:f.d.id,sourceHash:'0'.repeat(64)}),f.config),/updated/);
 await assert.rejects(approve(f.client,JSON.stringify({...f.body,ownerUid:'other'}),f.config),/invalid/);assert.equal(count(),before);
});
for(const mode of ['video','sony-linked']) test('cross-repository HTTP workflow ('+mode+'): Radar → tracker → owner edits/approves → fake calendar → signed status', {skip:!process.env.TRACKER_TEST_SOURCE_DIR},async t=>{
 const {pathToFileURL}=require('node:url');const root=process.env.TRACKER_TEST_SOURCE_DIR;
 const {createBridge}=await import(pathToFileURL(path.join(root,'server/bridge.mjs')));const {createApi}=await import(pathToFileURL(path.join(root,'server/http.mjs')));
 const f=fixture('e2e-'+mode),rows=new Map();let chain=Promise.resolve();const serial=fn=>{const p=chain.then(fn);chain=p.catch(()=>{});return p;};
 // Exercise the combined PR path with a real video Release, which the old
 // Tracker-only timing filter erased despite Radar's correct event prefill.
 f.item={...f.item,title:'Official Music Video Teaser e2e',summary:'Music video release: December 20, 2026 at 20:00 KST.'};
 f.d=radar.ingest(f.source,f.item,require('../src/services/radarClassification').classifyObservation(f.source,f.item)).discovery;
 if(mode==='sony-linked') {
  const news={id:'998877',title:'メディア情報更新 ミュージック・ジャパンTV',date:'2026.12.09',article:'<a href="https://www.sonymusic.co.jp/artist/StrayKids/media/">Details</a>'};
  const media={items:{tv:[],radio:[],magazine:[],web:[{date:'2026.12.15',media:'ミュージック・ジャパンTV',note:'<p>放送: 2026年12月15日(火) 24:00 JST</p><a href="https://www.mjtv.jp/straykids/">Details</a>'}]},total_count:1};
  const fetchImpl=async url=>new Response(url.includes('/information/')?'callback('+JSON.stringify({items:[news],total_count:1})+');':url.includes('/media/')?'callback('+JSON.stringify(media)+');':'<main><h1>Stray Kids Special</h1><p>Broadcast: 2026-12-15 24:00 JST</p></main>');
  await require('../src/services/radarService').pollSource({...f.source,next_poll_at:null},require('../src/services/radarSources/sonyInfo'),{now:new Date('2026-12-09T17:00Z'),fetchImpl});
  f.d=radar.listDiscoveries(f.context).find(d=>radar.supportingSources(d.id).some(s=>s.item_id==='998877'));
 }
 const proposal=service.proposal(f.d,radar.supportingSources(f.d.id));
 assert.equal(proposal.originalDateTime,mode==='video'?'2026-12-20T20:00':'2026-12-16T00:00');assert.equal(proposal.calendarEligible,true);
 assert.ok(require('../src/services/ownerCalendarService').suggestions(f.context,{now:new Date('2026-12-04T17:00Z')}).some(d=>d.id===f.d.id));
 const repo={transact:(id,fn)=>serial(async()=>{const value=await fn(structuredClone(rows.get(id)));rows.set(id,structuredClone(value));return value;}),import:(id,_url,fn)=>serial(async()=>{rows.set(id,await fn(structuredClone(rows.get(id))));return id;})};
 let services;let readRows=async()=>rows;let authenticate=async token=>({uid:token,email_verified:true});let ownerToken='owner';
 if(process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.FIRESTORE_EMULATOR_HOST){
  services=await (await import(pathToFileURL(path.join(root,'test/emulatorServices.mjs')))).emulatorServices();
  Object.assign(repo,services.repo);readRows=services.rows;authenticate=services.authenticate;ownerToken=services.token;
  f.env.HARMONY_VISUAL_TRACKER_OWNER_UID=services.uid;f.config.uid=services.uid;t.after(()=>services.close());
 }
 const trackerConfig={...f.config,channel:f.config.channel,url:'https://harmony.test',key:publicKey,fingerprint:protocol.hash(publicKey.export({type:'spki',format:'pem'}))};
 const http=require('node:http'),harmony=http.createServer((req,res)=>service.handler(f.client,{env:f.env,now:()=>new Date('2026-12-04T17:00Z')})(req,res));await new Promise(r=>harmony.listen(0,'127.0.0.1',r));t.after(()=>harmony.close());
 const post=async(url,raw,secret)=>{const u=new URL(url);const res=await fetch('http://127.0.0.1:'+harmony.address().port+u.pathname,{method:'POST',headers:protocol.headers(secret,'POST',u.pathname,raw),body:raw});if(!res.ok)throw Error('HTTP '+res.status);return res.json();};
 const bridge=createBridge({repo,authenticate,configuration:()=>trackerConfig,post});
 const app=createApi(bridge,trackerConfig,{TRACKER_PUBLIC_ORIGIN:'https://tracker.test'});const tracker=app.listen(0,'127.0.0.1');await new Promise(r=>tracker.once('listening',r));t.after(()=>tracker.close());
 const countBefore=count(),trackerUrl='http://127.0.0.1:'+tracker.address().port;
 await service.exportRadar(f.context,{env:f.env,now:new Date('2026-12-04T17:00Z'),fetchImpl:async(_url,options)=>fetch(trackerUrl+'/api/harmony/discoveries',options)});
 assert.equal(count(),countBefore);assert.ok((await readRows()).size>=1);const [id,originalRow]=[...await readRows()].find(([,e])=>e.integration?.radarDiscoveryId===f.d.id);
 assert.equal(originalRow.reviewState,'Needs Review');
 const edited={...originalRow,title:'Owner-verified '+mode+' event',originalDateTime:'2026-12-20T21:15',notes:'Owner verified the official schedule.'};
 const editResponse=await fetch(trackerUrl+'/api/tracker/events/'+id+'/edit',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+ownerToken,origin:'https://tracker.test'},body:JSON.stringify({event:edited,version:originalRow.integration.eventVersion})});
 assert.equal(editResponse.status,200,await editResponse.text());assert.equal(count(),countBefore);
 const row=(await readRows()).get(id);assert.equal(row.title,edited.title);assert.equal(row.reviewState,'Needs Review');
 const denied=await fetch(trackerUrl+'/api/tracker/events/'+id+'/action',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer stranger',origin:'https://tracker.test'},body:JSON.stringify({action:'approve',version:row.integration.eventVersion,preview:row})});assert.equal(denied.status,403);assert.equal(count(),countBefore);
 const response=await fetch(trackerUrl+'/api/tracker/events/'+id+'/action',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+ownerToken,origin:'https://tracker.test'},body:JSON.stringify({action:'approve',version:row.integration.eventVersion,preview:row})});
 assert.equal(response.status,200,await response.text());const published=(await readRows()).get(id);assert.equal(published.integration.status,'Published to Calendar');assert.equal(published.integration.receipt.destination.channelId,f.config.channel);assert.equal(count(),countBefore+1);
 const event=calendar.getEvent(f.target,published.integration.receipt.calendar_event_id);
 assert.equal(event.event_at,'2026-12-20T12:15:00.000Z');assert.equal(event.title,edited.title);assert.equal(event.event_timezone,mode==='video'?'Asia/Seoul':'Asia/Tokyo');
 assert.ok(published.integration.audit.some(a=>a.action==='owner-edit'));assert.ok(published.integration.audit.some(a=>a.action==='receipt-published'));
 assert.equal(inbox.waiting(f.context).some(x=>x.discovery_id===published.integration.receipt.discovery_id),false,'no second Harmony approval is required');
});

test('historical cleanup updates acknowledged Tracker imports without deleting history or publishing',async()=>{
 const f=fixture('historical-import'),received=[];
 const item={...f.item,title:'Official Music Video Teaser historical-import',summary:'Album release: January 5, 2027.'};
 const d=radar.ingest(f.source,item,require('../src/services/radarClassification').classifyObservation(f.source,item)).discovery;
 const fetchImpl=async(_url,o)=>{const b=JSON.parse(o.body);received.push(b);return new Response(JSON.stringify({outcome:'stored',discovery_id:b.discovery_id,revision:b.revision,envelope_sha256:protocol.hash(o.body)}));};
 const before=count(),sources=radar.supportingSources(d.id);
 for(let n=0;n<10;n++)await service.exportRadar(f.context,{env:f.env,fetchImpl,now:new Date('2026-12-04T17:00Z')});
 const fresh=received.find(e=>e.radarDiscoveryId===d.id);assert.ok(fresh);assert.equal(fresh.sourceEligibility.visible,true);
 assert.equal(fresh.event.originalDateTime,'');assert.deepEqual(fresh.event.timingCandidates,[]);
 closeDb();
 for(let n=0;n<10;n++)await service.exportRadar(f.context,{env:f.env,fetchImpl,now:new Date('2026-12-12T17:00Z')});
 const aged=received.find(e=>e.radarDiscoveryId===d.id && !e.sourceEligibility.visible);
 assert.ok(aged);assert.equal(aged.sourceEligibility.reason,'historical-content');assert.ok(aged.revision>fresh.revision);
 assert.equal(aged.sourceHash,fresh.sourceHash);assert.equal(radar.getDiscovery(f.context,d.id).review_state,'Needs Review');
 assert.deepEqual(radar.supportingSources(d.id),sources);assert.equal(count(),before);
 const previousCount=received.length;
 for(let n=0;n<10;n++)await service.exportRadar(f.context,{env:f.env,fetchImpl,now:new Date('2026-12-12T17:00Z')});
 assert.equal(received.length,previousCount,'unchanged inactive dispositions do not duplicate delivery');
 // Old content first encountered now is retained locally but never imported.
 const old=radar.ingest(f.source,{...item,id:'never-import-historical',url:item.url+'/old',publishedAt:'2026-11-23'},require('../src/services/radarClassification').classifyObservation(f.source,item)).discovery;
 for(let n=0;n<10;n++)await service.exportRadar(f.context,{env:f.env,fetchImpl,now:new Date('2026-12-12T17:00Z')});
 assert.equal(received.some(e=>e.radarDiscoveryId===old.id),false);assert.ok(radar.getDiscovery(f.context,old.id));
});

test('actual Radar poll automatically delivers the combined classified proposal without calendar publication',async()=>{
 const f=fixture('combined-poll'),received=[],before=count();
 const item={...f.item,title:'Official Music Video Teaser combined-poll',summary:'Music video release: December 20, 2026 at 20:00 KST.'};
 const adapter={key:'sony-info',accountId:'official',url:'https://www.sonymusic.co.jp/',fetchItems:async()=>({items:[item]})};
 const fetchImpl=async(_url,o)=>{const b=JSON.parse(o.body);received.push(b);return new Response(JSON.stringify({outcome:'stored',discovery_id:b.discovery_id,revision:b.revision,envelope_sha256:protocol.hash(o.body)}));};
 const {pollRadar}=require('../src/services/radarService');
 // A bounded exporter can have earlier pending discoveries; normal polls drain them.
 for(let n=0;n<10;n++)await pollRadar(null,f.context,{env:f.env,fetchImpl,adapters:[adapter],now:new Date('2026-12-04T17:00Z')});
 const exported=received.find(e=>e.radarDiscoveryId===f.d.id);
 assert.ok(exported);assert.equal(exported.event.originalDateTime,'2026-12-20T20:00');assert.equal(exported.event.calendarEligible,true);
 assert.equal(received.filter(e=>e.radarDiscoveryId===f.d.id).length,1);assert.equal(count(),before);
 assert.equal(radar.getDiscovery(f.context,f.d.id).review_state,'Needs Review');
});

test('read-only destination preflight works with publication disabled, returns actual saved IDs and changes no event state',async()=>{
 const f=fixture(),before=count(),env={...f.env,HARMONY_VISUAL_TRACKER_ENABLED:'false',HARMONY_VISUAL_TRACKER_PREFLIGHT_ENABLED:'true'};delete env.HARMONY_VISUAL_TRACKER_CALENDAR_CHANNEL_ID;
 assert.equal(service.config(env),null);const c=service.config(env,{preflight:true});
 const result=await service.destination(f.client,c,{preflight:true});assert.equal(result.channelId,'444444444444444444');assert.equal(result.pinned,false);assert.equal(count(),before);
});
test('export work is bounded and failed delivery never enables notification cutover',async()=>{
 const f=fixture('bounded');for(let n=0;n<12;n++)radar.ingest(f.source,{...f.item,id:'bound-'+n,url:f.item.url+'/'+n},{category:'Event',members:[],eligibility:'Potential',confidence:'rule-based',reason:'review'});
 let calls=0,attempts=[];await service.exportRadar(f.context,{env:f.env,now:new Date('2026-12-04T17:00Z'),fetchImpl:async(_u,o)=>{calls++;attempts.push(JSON.parse(o.body).discovery_id);throw Error('network');}});
 assert.equal(calls,5);const first=attempts.slice();closeDb();
 await service.exportRadar(f.context,{env:f.env,now:new Date('2026-12-04T17:00Z'),fetchImpl:async(_u,o)=>{attempts.push(JSON.parse(o.body).discovery_id);throw Error('network');}});
 assert.ok(attempts.slice(5).some(id=>!first.includes(id)),'failed records cannot starve the rest after restart');
 assert.equal(service.suppressDiscord(f.d,{...f.env,HARMONY_VISUAL_TRACKER_MODE:'tracker-only',HARMONY_VISUAL_TRACKER_CUTOVER_VERIFIED:'true'}),false);
});

test('an existing Radar-linked calendar event is reviewed and updated, never duplicated',async()=>{
 const f=fixture('existing-link');const id=calendar.createCalendarEvent({guildId:f.target,calendarType:'stray_kids',title:'Owner-edited existing title',eventDate:'2026-12-20',allDay:true,category:'other',link:f.item.url,createdBy:f.config.actor});
 radar.saveHandoff(f.context,f.d.id,{kind:'event',guildId:f.target,calendarType:'stray_kids',record:calendar.getEvent(f.target,id)});
 const before=count(),body={...f.body,discovery_id:'web-existing-radar',radarGuildId:f.context,radarDiscoveryId:f.d.id,sourceHash:service.currentHash(f.context,f.d.id),expectedEventHash:radar.hash(inbox.linkedEvent({calendar_event_id:id}))};
 const result=await approve(f.client,JSON.stringify(body),f.config);assert.equal(result.calendar_event_id,id);assert.equal(count(),before);assert.equal(calendar.getEvent(f.target,id).event_at,'2026-12-20T11:00:00.000Z');
});
test('explicit date-only website approval remains date-only with no invented time',async()=>{
 const f=fixture('date-only'),body={...f.body,discovery_id:'web-date-only',draft:{...f.body.draft,time:'',timezone:''}};
 const result=await approve(f.client,JSON.stringify(body),f.config),event=calendar.getEvent(f.target,result.calendar_event_id);
 assert.equal(event.all_day,1);assert.equal(event.event_at,null);assert.equal(event.event_timezone,null);
});

test('already-imported discoveries receive past disposition without deletion or calendar changes',async()=>{
 const f=fixture('past-disposition'),received=[];
 const fetchImpl=async(_u,o)=>{const b=JSON.parse(o.body);received.push(b);return new Response(JSON.stringify({outcome:'stored',discovery_id:b.discovery_id,revision:b.revision,envelope_sha256:protocol.hash(o.body)}));};
 for(let n=0;n<5;n++)await service.exportRadar(f.context,{env:f.env,fetchImpl,now:new Date('2026-12-04T17:00Z')});
 const before=count();for(let n=0;n<5;n++)await service.exportRadar(f.context,{env:f.env,fetchImpl,now:new Date('2026-12-21T17:00Z')});
 assert.ok(received.some(e=>e.radarDiscoveryId===f.d.id && e.sourceEligibility.visible===false));assert.ok(radar.getDiscovery(f.context,f.d.id));assert.equal(count(),before);
});
