const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'radar-hub-'));process.env.HARMONY_DB_PATH=path.join(tmp,'test.sqlite');
const store=require('../src/stores/radarStore'),{getDb,closeDb}=require('../src/db/sqlite'),timing=require('../src/services/radarActionableTiming');
const {calendarPrefill}=require('../src/services/radarCalendarPrefill'),{classifyObservation}=require('../src/services/radarClassification');
const {enrich}=require('../src/services/radarSources/linkedDetails'),{workBudget,requestText}=require('../src/services/radarSources/common');
const {definition}=require('../src/services/radarSources/registry'),{pollSource,POLL_MS}=require('../src/services/radarService'),hub=require('../src/services/visualTrackerService');
test.after(()=>{closeDb();fs.rmSync(tmp,{recursive:true,force:true});});
const item={id:'news',url:'https://www.sonymusic.co.jp/artist/StrayKids/info/991',title:'Media update ミュージック・ジャパンTV',summary:'Media information updated',publishedAt:'2026-12-09',metadata:{timingText:'Media information updated',links:['https://www.sonymusic.co.jp/artist/StrayKids/media/']}};
const media={items:{tv:[],radio:[],magazine:[],web:[{date:'2026.12.15',media:'ミュージック・ジャパンTV',note:'<p>Stray Kids Special</p><p>放送: 2026年12月15日(火) 24:00 JST</p><a href="https://www.mjtv.jp/straykids/">Details</a>'},{date:'2026.09.01',media:'ミュージック・ジャパンTV',note:'<p>Broadcast: 2026-09-01 24:00 JST</p>'}]},total_count:2};
const detail='<main><h1>Stray Kids Special</h1><p>Broadcast: 2026年12月15日(火) 24:00 JST</p><p>Music video programme</p></main>';
test('Sony exact official record: two bounded hops, midnight rollover, no publication-date leakage or unrelated historical airing',async()=>{
 const calls=[],e=await enrich(item,{budget:workBudget(),fetchImpl:async url=>{calls.push(url);return new Response(url.includes('sonymusic')?'callback('+JSON.stringify(media)+');':detail);}});
 assert.equal(calls.length,2);assert.deepEqual(e.metadata.linkedEvidence.map(e=>e.depth),[1,2]);
 const t=timing.extractSourceTiming(e);assert.equal(t.uncertain,false);assert.equal(t.entries.length,1);assert.equal(t.entries[0].date,'2026-12-16');assert.equal(t.entries[0].time,'00:00');
 assert.equal(calendarPrefill({},e).timezone,'Asia/Tokyo');assert.equal(timing.easternFor('2026-12-16','00:00','Asia/Tokyo').instant,'2026-12-15T15:00:00.000Z');
 assert.equal(classifyObservation({provider:'sony-info'},e).category,'Appearance');assert.equal(e.publishedAt,item.publishedAt);assert.equal(e.summary,item.summary);
});
for(const [text,date,time] of [['Broadcast: 2026-12-31 24:00 JST','2027-01-01','00:00'],['Broadcast: 2026-12-15 24:30 JST','2026-12-16','00:30'],['Broadcast: 2026-12-15 24:00 PM JST',null,null],['Event: 2026-12-15 25:00 UTC',null,null]])test('clock semantics: '+text,()=>{
 const t=timing.extractSourceTiming({summary:text});assert.equal(t.entries[0]?.date||null,date);assert.equal(t.entries[0]?.time||null,time);
});
test('release-series name does not imply replay availability; real rebroadcast and watch-party semantics survive',()=>{
 const s={title:'SKZ-REPLAY release',summary:'Release: December 17, 2026 at 14:00 KST.'};assert.equal(timing.extractSourceTiming(s).entries[0].subject,'Release');assert.equal(calendarPrefill({},s).time,'14:00');
 assert.equal(timing.extractSourceTiming({summary:'Rebroadcast: December 17, 2026 at 14:00 KST.'}).entries[0].kind,'replay');
 assert.equal(timing.extractSourceTiming({summary:'Watch party: December 17, 2026 at 14:00 KST.'}).entries[0].subject,'Listening party');
});
test('source registry validates authority, channel identity, URL, server scope, idempotency and health',()=>{
 for(const u of ['http://www.mjtv.jp/straykids/','https://127.0.0.1/','https://www.mjtv.jp.evil.test/straykids/','https://www.mjtv.jp:8080/straykids/','https://user:pass@www.mjtv.jp/straykids/','https://www.youtube.com/feeds/videos.xml?channel_id=UCaaaaaaaaaaaaaaaaaaaaaa'])assert.throws(()=>definition(u));
 assert.equal(definition('https://straykids.jype.com/schedule').key,'jype-schedule');
 store.saveSettings('sources','channel');const d=definition('https://www.mjtv.jp/straykids/'),a=store.addSource('sources',d),b=store.addSource('sources',d);assert.equal(a.id,b.id);assert.equal(store.listSources('other').length,0);assert.equal(store.sourceHealth('sources')[0].state,'not verified');
});
test('bounded traversal blocks SSRF, redirects and exhausted budgets',async()=>{
 let calls=0;const bad={...item,metadata:{links:['https://127.0.0.1/private','https://evil.test/','https://www.mjtv.jp/straykids/']}};
 const e=await enrich(bad,{budget:workBudget(),fetchImpl:async()=>{calls++;return new Response('',{status:302,headers:{location:'http://169.254.169.254/'}});}});assert.equal(calls,1);assert.ok(e.metadata.linkedFailures.includes('blocked_source_destination'));
 calls=0;await enrich(item,{budget:workBudget({requests:1}),fetchImpl:async()=>{calls++;throw Error('network forbidden');}});assert.equal(calls,0);
 await assert.rejects(requestText('https://www.mjtv.jp:8443/straykids/'),/blocked/);
});
test('failed enrichment preserves original evidence and provider Retry-After',async()=>{
 const e=await enrich(item,{budget:workBudget(),fetchImpl:async()=>new Response('',{status:503})});assert.equal(e.summary,item.summary);assert.ok(e.metadata.linkedFailures.includes('source_http_503'));
 await assert.rejects(enrich(item,{budget:workBudget(),fetchImpl:async()=>new Response('',{status:429,headers:{'retry-after':'120'}})}),e=>e.retryAfterMs===120000);
});
test('slow polling remains due next interval; changed linked details preserve identity and owner decisions',async()=>{
 store.ensureSources('poll',[{key:'sony-info',accountId:'test',url:item.url}]);let source=store.listSources('poll')[0],text='Broadcast: 2026-12-20 20:00 JST';
 const adapter={fetchItems:async()=>{await new Promise(r=>setTimeout(r,10));return {items:[{...item,metadata:{links:['https://www.mjtv.jp/straykids/']}}]};}},fetchImpl=async()=>new Response('<main><h1>Stray Kids Special</h1><p>'+text+'</p></main>'),now=new Date('2026-12-09T12:00Z');
 await pollSource(source,adapter,{now,fetchImpl});source=store.listSources('poll')[0];assert.equal(source.next_poll_at,new Date(+now+POLL_MS).toISOString());
 const d=store.listDiscoveries('poll')[0],hash=store.supportingSources(d.id)[0].content_hash;store.setReviewState('poll',d.id,'Watching');text='Broadcast: 2026-12-21 20:00 JST';await pollSource(source,adapter,{now:new Date(+now+POLL_MS),fetchImpl});
 assert.equal(store.listDiscoveries('poll').length,1);assert.equal(store.getDiscovery('poll',d.id).review_state,'Watching');assert.notEqual(store.supportingSources(d.id)[0].content_hash,hash);assert.equal(getDb().prepare('SELECT COUNT(*) n FROM scheduled_events').get().n,0);
});
test('Sony API occurrence identity distinguishes airings and correlates an exact linked record',()=>{
 const api=require('../src/services/radarSources/sonyMedia'),raw='callback('+JSON.stringify({items:{tv:[{date:'2026.12.09',media:'Fuji TV',program:'Stray Kids Talk Queens',startTime:'24:15',endTime:'24:45',note:''}],web:[],radio:[],magazine:[]},total_count:1})+');';
 const s=api.parseMedia(raw).items[0],t=timing.extractSourceTiming(s);assert.equal(t.entries[0].date,'2026-12-10');assert.equal(t.entries[0].time,'00:15');assert.equal(t.entries[0].endTime,'00:45');assert.equal(calendarPrefill({},s).date,'2026-12-10');
 assert.equal(api.parseMedia(raw.replace('24:15','24:20')).items[0].id,s.id);
 assert.equal(classifyObservation({provider:'sony-media'},s).correlationKey,classifyObservation({provider:'sony-info'},{...item,metadata:{linkedEvidence:[{mediaRecordId:s.id,title:s.title,text:s.summary}]}}).correlationKey);assert.throws(()=>api.parseMedia('callback({"items":[]});'),/shape/);
});
test('a failed JYPE detail is checkpointed while healthy later notices are retained',async()=>{
 const listing='<a href="/notice/bad"><span class="tit">Bad</span><span class="date">2026-12-09</span></a><a href="/notice/good"><span class="tit">Stray Kids Event</span><span class="date">2026-12-09</span></a>',old='<a href="/notice/old"><span class="date">2020-01-01</span></a>';
 const r=await require('../src/services/radarSources/jypeNotice').fetchItems({source:{},since:'2026-12-02',now:'2026-12-09T12:00Z',budget:workBudget(),fetchImpl:async u=>new Response(u.endsWith('/bad')?'bad markup':u.endsWith('/good')?'<div class="noticeDetail">Event: 2026-12-20 20:00 KST</div>':u.endsWith('=1')?listing:old)});
 assert.equal(r.items.length,1);assert.equal(r.items[0].id,'good');assert.equal(JSON.parse(r.continuation).retry[0].id,'bad');assert.match(r.limitation,/coverage incomplete/);
});
test('scheduled YouTube metadata binds exact video/channel; upload date cannot become event time',()=>{
 const {scheduledTiming}=require('../src/services/radarSources/youtubeSchedule'),d={videoDetails:{videoId:'ABCDEFGHIJK',channelId:'official'},microformat:{playerMicroformatRenderer:{publishDate:'2026-12-09',liveBroadcastDetails:{startTimestamp:'2026-12-20T20:00:00+09:00'}}}},html='var ytInitialPlayerResponse = '+JSON.stringify(d)+';doNotExecute();';
 assert.equal(scheduledTiming(html,'ABCDEFGHIJK','official').instant,'2026-12-20T11:00:00.000Z');assert.equal(scheduledTiming(html,'OTHER123456','official'),null);assert.equal(scheduledTiming(html,'ABCDEFGHIJK','imposter'),null);delete d.microformat.playerMicroformatRenderer.liveBroadcastDetails;assert.equal(scheduledTiming('ytInitialPlayerResponse = '+JSON.stringify(d),'ABCDEFGHIJK','official'),null);
});
test('Hub-managed buttons and direct backend approval fail closed without touching calendar state',async()=>{
 const old={...process.env};Object.assign(process.env,{HARMONY_VISUAL_TRACKER_ENABLED:'true',HARMONY_TRACKER_CONTEXT_GUILD_ID:'hub',HARMONY_VISUAL_TRACKER_HUB_URL:'https://hub.example.test/'});
 try{assert.throws(()=>hub.requireHubReview('hub'),/Event Hub/);assert.doesNotThrow(()=>hub.requireHubReview('other'));await assert.rejects(require('../src/services/ownerCalendarService').publish(null,'hub','actor',{},'stay','hub',1),/Event Hub/);
  const b=require('../src/services/radarDiscord').payload({id:1,guild_id:'hub',title:'Event',category:'Event',review_state:'Needs Review'},[]).components.flatMap(r=>r.toJSON().components);assert.ok(b.some(x=>x.label==='Review in Event Hub'));assert.ok(!b.some(x=>(x.custom_id||'').includes(':calendar:')));
 }finally{for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old);}
});
