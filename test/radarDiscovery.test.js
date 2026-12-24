const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
process.env.HARMONY_DB_PATH=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'discovery-isolated-')),'test.sqlite');
const store=require('../src/stores/radarStore'),cursors=require('../src/stores/trackerWorkspaceStore');
const {discoveryLabel,announcement}=require('../src/services/radarDiscoveryPresentation');
const {exportDiscoveries,config,VERSION}=require('../src/services/radarDiscoveryDelivery');
const protocol=require('../src/services/visualTrackerProtocol');
const guild='1516896083358253338',env={HARMONY_RADAR_DISCOVERY_ENABLED:'true',HARMONY_RADAR_DISCOVERY_SECRET:'d'.repeat(40),HARMONY_RADAR_DISCOVERY_GUILD_ID:guild,HARMONY_RADAR_DISCOVERY_URL:'https://hub.test/api/radar/discoveries',HARMONY_RADAR_DISCOVERY_ENVIRONMENT:'test'};
const now=new Date('2026-12-19T12:00:00Z');
const source={provider:'sony-info',authority:'official',canonical_url:'https://www.sonymusic.co.jp/artist/StrayKids/info/123',title:'新しいお知らせ',summary:'More details later',item_id:'123',content_hash:'a'.repeat(64)};
function ack(raw,patch={}){const e=JSON.parse(raw),a={discovery_id:e.discovery_id,revision:e.revision,envelope_sha256:protocol.hash(raw),outcome:'stored',...patch};a.signature=crypto.createHmac('sha256',env.HARMONY_RADAR_DISCOVERY_SECRET).update(JSON.stringify([VERSION,a.discovery_id,a.revision,a.envelope_sha256,a.outcome])).digest('hex');return a;}
function seed(id,title='公式のお知らせ',summary='Details to follow'){
 store.saveSettings(guild,'radar');store.ensureSources(guild,[{key:'sony-info',accountId:'StrayKids',url:'https://www.sonymusic.co.jp/'}]);const s=store.listSources(guild)[0];
 return store.ingest(s,{id,title,summary,url:'https://www.sonymusic.co.jp/artist/StrayKids/info/'+id,publishedAt:'2026-12-19'},{category:'Unknown',confidence:'uncertain',eligibility:'Unknown',reason:'Needs research'}).discovery;
}
test.after(()=>require('../src/db/sqlite').closeDb());
for(const [title,label,status] of [['Possible TV appearance','Possible TV Appearance','Needs Research'],['팬미팅 안내','Possible Fan Event','Needs Research'],['公式のお知らせ','New Announcement','Unclassified'],['The concert will be streamed live','Confirmed Livestream','Confirmed'],['生配信決定','Confirmed Livestream','Confirmed'],['라이브 방송 진행','Confirmed Livestream','Confirmed']])test('preliminary label: '+title,()=>assert.deepEqual((({label,status})=>({label,status}))(discoveryLabel({...source,title})),{label,status}));
test('unconfirmed, canceled, unofficial and unsafe-source streams are never confirmed',()=>{for(const patch of [{title:'Possible livestream, may be confirmed'},{title:'Livestream confirmed, cancelled'},{title:'Livestream confirmed',authority:'unofficial'},{title:'Livestream confirmed',canonical_url:'https://evil.test/'}])assert.notEqual(discoveryLabel({...source,...patch}).label,'Confirmed Livestream');});
test('original foreign title, publisher, exact URL retained without dates or translation',()=>{const a=announcement(source);assert.equal(a.title,source.title);assert.equal(a.sourceName,'Sony Music Japan');assert.equal(a.url,source.canonical_url);assert.equal(a.eventType,undefined);assert.equal(a.date,undefined);assert.equal(a.label,'New Announcement');});
test('discovery opt-in is separate from all old calendar/export switches',()=>{assert.equal(config({HARMONY_VISUAL_TRACKER_ENABLED:'true',HARMONY_MANUAL_TRACKER_ENABLED:'true'}),null);assert.throws(()=>config({...env,HARMONY_RADAR_DISCOVERY_URL:'http://hub.test/api/radar/discoveries'}));assert.throws(()=>config({...env,HARMONY_RADAR_DISCOVERY_URL:'https://hub.test/tracker-calendar/approve'}));});
test('persist before send, retry identical bytes after lost response, validate ack, update same identity',async()=>{
 const d=seed('1'),key=`discovery-export:${guild}:${d.id}`,raws=[];
 const failed=async(_url,o)=>{raws.push(o.body);assert.equal(cursors.pollCursor(key).raw,o.body);throw Error('lost response');};
 await exportDiscoveries(guild,{env,now,fetchImpl:failed});assert.equal(cursors.pollCursor(key).delivered,false);
 require('../src/db/sqlite').closeDb(); // Persisted retry survives reopening the database.
 await exportDiscoveries(guild,{env,now,fetchImpl:failed});assert.equal(raws.length,1,'backoff prevents immediate repeats');
 const send=async(_url,o)=>{raws.push(o.body);return new Response(JSON.stringify(ack(o.body)));};
 await exportDiscoveries(guild,{env,now:new Date(+now+61000),fetchImpl:send});assert.equal(raws[0],raws[1]);assert.equal(cursors.pollCursor(key).delivered,true);
 await exportDiscoveries(guild,{env,now:new Date(+now+62000),fetchImpl:send});assert.equal(raws.length,2);
 seed('1','Changed announcement');await exportDiscoveries(guild,{env,now:new Date(+now+63000),fetchImpl:send});assert.equal(JSON.parse(raws[2]).revision,2);assert.equal(JSON.parse(raws[2]).discovery_id,JSON.parse(raws[0]).discovery_id);
});
test('forged/mismatched acknowledgments cannot mark delivery complete; concurrent exports dedupe',async()=>{
 const d=seed('2'),key=`discovery-export:${guild}:${d.id}`;let calls=0;
 const bad=async(_url,o)=>{calls++;return new Response(JSON.stringify(ack(o.body,{revision:999})));};
 await Promise.all([exportDiscoveries(guild,{env,now,fetchImpl:bad}),exportDiscoveries(guild,{env,now,fetchImpl:bad})]);assert.equal(calls,1);assert.equal(cursors.pollCursor(key).delivered,false);
});
test('ignored and demonstrably historical sources stay saved but are not newly delivered',async()=>{const d=seed('3');store.dismissDiscovery(guild,d.id);let calls=0;await exportDiscoveries(guild,{env,now,fetchImpl:async()=>{calls++;throw Error('unexpected');}});assert.equal(calls,0);assert.ok(store.getDiscovery(guild,d.id));});

test('large source captions retain a bounded, explicitly marked excerpt instead of blocking discovery',()=>{
 const a=announcement({...source,summary:'x'.repeat(17000)});assert.equal(a.summary.length,16000);assert.equal(a.summaryTruncated,true);assert.equal(a.title,source.title);
});
test('translated heading retains an independently visible original title and all existing controls',()=>{
 const discord=require('../src/services/radarDiscord'),d=seed('4','公式のお知らせ');
 const body=discord.payload(d,store.supportingSources(d.id),{translation:{status:'ready',provider:'azure',translated_title:'Official notice',translated_summary:'Details later'}}),e=body.embeds[0].toJSON();
 assert.equal(e.title,'Official notice');assert.equal(e.fields.find(f=>f.name==='Original Announcement').value,'公式のお知らせ');
 const buttons=body.components.flatMap(r=>r.toJSON().components);for(const label of ['Ignore','Watch for Details','Add to Calendar','Original Source'])assert.ok(buttons.some(b=>b.label===label));
});
