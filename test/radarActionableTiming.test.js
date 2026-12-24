const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
process.env.HARMONY_DB_PATH=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'radar-timing-')),'test.sqlite');
process.env.HARMONY_RADAR_TRANSLATION_PROVIDER='disabled';
const timing=require('../src/services/radarActionableTiming');
const {calendarPrefill}=require('../src/services/radarCalendarPrefill');
const {eligibility}=require('../src/services/radarInboxEligibility');
const {compactTiming}=require('../src/services/radarChannelPresentation');
const store=require('../src/stores/radarStore');
const {classifyObservation}=require('../src/services/radarClassification');
const {getDb,closeDb}=require('../src/db/sqlite');
const discord=require('../src/services/radarDiscord');
const fixtures=require('./fixtures/radar-timing/official-excerpts.json');
const common=require('../src/services/radarSources/common');
const NOW=new Date('2026-12-01T17:00:00Z');
const source=(title,patch={})=>({title,summary:'',authority:'official',published_at:'2026-11-17',...patch});
const entry=s=>timing.extractSourceTiming(s).entries[0];
test.after(()=>closeDb());
for(const [name,text,expected] of [
 ['Japanese full date','開催日:2026年11月17日',{date:'2026-11-17',label:'Event'}],
 ['Japanese safe year','開催日:11月17日',{date:'2026-11-17'}],
 ['Japanese weekday and deadline','Listening Party 本日11月17日(火)23:59まで',{date:'2026-11-17',time:'23:59',kind:'deadline',label:'Listening party deadline'}],
 ['Japanese full width','生配信：２０２６年１２月５日（土）午後８時３０分 日本時間',{date:'2026-12-05',time:'20:30',timezone:'Asia/Tokyo'}],
 ['Japanese window','チケット受付:2026年11月20日10:00 JST～2026年12月13日23:59 JST',{kind:'window',endDate:'2026-12-13',endTime:'23:59'}],
 ['Japanese short window','応募期間:2026年11月20日～30日',{kind:'window',endDate:'2026-11-30'}],
 ['Korean date clock','방송:2026년12월5일 오후 8시30분 KST',{date:'2026-12-05',time:'20:30',timezone:'Asia/Seoul',subject:'Broadcast'}],
 ['Korean deadline','신청 마감:2026년11월30일 23:59까지',{kind:'deadline',time:'23:59'}],
 ['Korean window','예매 기간:2026년11월20일부터2026년12월13일까지',{kind:'window',endDate:'2026-12-13'}],
 ['English clock','Broadcast: December 5, 2026 at 8:00 PM KST',{time:'20:00',timezone:'Asia/Seoul'}],
 ['English abbreviated month','Premiere: Dec 5th, 2026 at 8 PM UTC',{date:'2026-12-05',time:'20:00',timezone:'UTC'}],
 ['English day first','Broadcast: 5 December 2026 at 20:00 GMT',{date:'2026-12-05',time:'20:00',timezone:'UTC'}],
 ['English shared-year window','Ticket sales: November 20 – December 13, 2026',{date:'2026-11-20',endDate:'2026-12-13'}],
 ['Korean same-day ticket clock window','예매:2026.12.07 (MON) 19:00-23:59 (KST)',{kind:'window',endDate:'2026-12-07',endTime:'23:59',timezone:'Asia/Seoul'}],
 ['Explicit UTC offset','Livestream:2026-12-05 20:00 UTC+09:00',{timezone:'+09:00',time:'20:00'}],
 ['Unambiguous month/day','Event:12/25 at 20:00 UTC',{date:'2026-12-25'}],
 ['Explicit month/day convention','Event date (MM/DD):12/05 at 20:00 UTC',{date:'2026-12-05'}],
 ['Rescheduled event','Broadcast rescheduled from November 30, 2026 to December 5, 2026 at 8 PM KST',{date:'2026-12-05',time:'20:00',rescheduled:true,kind:'event'}],
 ['Cancellation','Broadcast cancelled: December 5, 2026',{kind:'cancelled'}],
 ['Replay period','Replay available: November 20, 2026 – December 13, 2026',{subject:'Replay',kind:'window',endDate:'2026-12-13'}],
])test('original evidence: '+name,()=>{
 const s=source(text),before=structuredClone(s),result=timing.extractSourceTiming(s);
 assert.ok(result.entries.length,JSON.stringify(result));for(const [k,v]of Object.entries(expected))assert.equal(result.entries[0][k],v,k);
 assert.deepEqual(s,before);
});
for(const [name,s] of [
 ['year absent without context',source('Event:11月17日',{published_at:null})],
 ['remote publication year unsafe',source('Event:11月17日',{published_at:'2026-02-01'})],
 ['December/January rollover',source('Event:1月5日',{published_at:'2026-12-20'})],
 ['January/December rollover',source('Event:12月25日',{published_at:'2027-01-02'})],
 ['unverified year anchor',source('Event:11月17日',{authority:'unverified'})],
 ['ambiguous numeric date',source('Event:11/12')],
 ['contradictory weekday',source('開催:11月17日(月)')],
 ['contradictory today',source('Listening Party 本日11月17日23:59まで',{published_at:'2026-11-20'})],
 ['invalid civil date',source('Event:2026-02-30')],
 ['invalid clock',source('Event:2026-11-17 25:99 JST')],
 ['competing purposes',source('Album release and event:November 17, 2026')],
 ['unconfirmed event',source('Preliminary broadcast:November 17, 2026')],
 ['rollover window ambiguous',source('Tickets:December 20 – January 5, 2027')],
])test('uncertain remains reviewable: '+name,()=>{
 assert.equal(timing.extractSourceTiming(s).entries.length,0);assert.equal(eligibility({},[s],{now:NOW}).visible,true);
});
test('actual Sony owner failure separates deadline, event, release; suppresses only after all dates ended',()=>{
 const s=fixtures[0],r=timing.extractSourceTiming(s),copy=structuredClone(s);
 assert.equal(r.uncertain,false);
 assert.ok(r.entries.some(e=>e.date==='2026-11-17'&&e.time==='23:59'&&e.kind==='deadline'&&e.subject==='Application'));
 assert.ok(r.entries.some(e=>e.date==='2026-11-24'&&e.kind==='event'&&e.time===null));
 assert.ok(r.entries.some(e=>e.date==='2026-11-25'&&e.subject==='Release'));
 assert.equal(eligibility({},[s],{now:NOW}).visible,false);
 assert.equal(eligibility({},[s],{now:new Date('2026-11-20T17:00:00Z')}).visible,true);
 assert.deepEqual(calendarPrefill({},s),{date:'',time:'',timezone:''});assert.deepEqual(s,copy);
});
test('actual Sony event with multiple application windows prefills EVENT day, never application deadline/time',()=>{
 assert.deepEqual(calendarPrefill({},fixtures[1]),{date:'2026-11-24',time:'',timezone:''});
 assert.equal(timing.extractSourceTiming(fixtures[1]).entries.filter(e=>e.kind==='window').length,2);
});
test('actual Korean/mixed official tour keeps independent show times; ticket KST never leaks into concerts',()=>{
 const r=timing.extractSourceTiming(fixtures[2]);
 assert.deepEqual(r.entries.filter(e=>e.kind==='event').map(e=>[e.date,e.time,e.timezone]),[['2027-01-01','18:00',null],['2027-01-02','17:00',null]]);
 assert.equal(r.entries.find(e=>e.date==='2026-12-07').endTime,'23:59');
 assert.equal(r.entries.find(e=>e.date==='2026-12-09').timezone,'Asia/Seoul');
 assert.deepEqual(calendarPrefill({},fixtures[2]),{date:'',time:'',timezone:''});
});
test('actual published-only NO RETURN notice supplies no event timestamp',()=>{
 assert.equal(timing.extractSourceTiming(fixtures[3]).entries.length,0);
 assert.deepEqual(calendarPrefill({},fixtures[3]),{date:'',time:'',timezone:''});
});
for(const [text,visible]of [
 ['Listening Party 本日11月17日(火)23:59まで',false],
 ['Ticket sales:November 20, 2026 – November 30, 2026',false],
 ['Ticket sales:November 20, 2026 – December 13, 2026',true],
 ['Ticket sales:December 5, 2026 – December 13, 2026',true],
 ['Event:November 30, 2026. Event:December 5, 2026',true],
 ['Event:November 20, 2026. Event:November 30, 2026',false],
 ['Published November 20, 2026. Event:December 5, 2026',true],
 ['Published November 20, 2026. Details pending',true],
])test('eligibility consumes original extracted timing: '+text,()=>assert.equal(eligibility({},[source(text)],{now:NOW}).visible,visible));
for(const [date,time,zone,expected]of [
 ['2026-12-05','20:00','Asia/Seoul',['2026-12-05','06:00','EST']],
 ['2026-07-01','01:00','Asia/Tokyo',['2026-06-30','12:00','EDT']],
 ['2026-03-08','15:30','Asia/Seoul',['2026-03-08','01:30','EST']],
 ['2026-03-08','16:30','Asia/Seoul',['2026-03-08','03:30','EDT']],
 ['2026-11-01','14:30','Asia/Tokyo',['2026-11-01','01:30','EDT']],
 ['2026-11-01','15:30','Asia/Tokyo',['2026-11-01','01:30','EST']],
 ['2026-12-05','20:00','+09:00',['2026-12-05','06:00','EST']],
])test('DST-aware Eastern conversion '+date+' '+time+' '+zone,()=>{const e=timing.easternFor(date,time,zone);assert.deepEqual([e.date,e.time,e.zone],expected);});
test('unknown source zone, DST folds/gaps and invalid zones never invent an instant',()=>{
 assert.equal(timing.easternFor('2026-12-05','20:00',null),null);
 assert.equal(timing.instantFor('2026-03-08','02:30','America/New_York'),null);
 assert.equal(timing.instantFor('2026-11-01','01:30','America/New_York'),null);
 assert.equal(timing.instantFor('2026-12-05','20:00','Not/AZone'),null);
 assert.ok(timing.instantFor('2026-11-01','01:30','-04:00'));
 assert.deepEqual(calendarPrefill({},source('Broadcast:2026-11-01 01:30 ET')),{date:'2026-11-01',time:'',timezone:'America/New_York'});
});
test('same compact fields preserve original timing and show correct Eastern day/time',()=>{
 const fields=compactTiming({},source('Livestream:2026年7月1日 01:00 JST'));
 assert.deepEqual(fields.map(f=>f.name),['Date','Time']);
 assert.match(fields[1].value,/1:00 AM JST/);assert.match(fields[1].value,/Jun 30, 2026 12:00 PM EDT \(Eastern\)/);
});
test('HTML tables and split date/time fields preserve sections without changing plain text/hash',()=>{
 const html='<h2>Broadcast schedule (KST)</h2><table><tr><th>Date</th><th>Time</th></tr><tr><td>2026년12월5일</td><td>오후 8시30분</td></tr><tr><td>2026년12월6일</td><td>오후 9시</td></tr></table>';
 const meta=common.timingContent(html),r=timing.extractSourceTiming(source('Notice',{metadata:meta}));
 assert.deepEqual(r.entries.map(e=>[e.date,e.time,e.timezone]),[['2026-12-05','20:30','Asia/Seoul'],['2026-12-06','21:00','Asia/Seoul']]);
 const split=source('Broadcast',{summary:'Date:December 5, 2026\nTime:20:00\nTime zone:JST'});
 assert.equal(entry(split).timezone,'Asia/Tokyo');assert.equal(entry(split).time,'20:00');
 assert.ok(common.plainText(html).includes('2026년12월5일'));
});
test('window/deadline/replay/cancellation never silently become event-start prefill; owner values remain authoritative',()=>{
 for(const text of ['Application deadline:December 5, 2026 at 20:00 KST','Ticket sales:December 5, 2026 – December 8, 2026','Replay:December 5, 2026 – December 8, 2026','Broadcast cancelled:December 5, 2026'])assert.deepEqual(calendarPrefill({},source(text)),{date:'',time:'',timezone:''});
 const known={event_date:'2026-12-07',event_at:'2026-12-07T11:30:00Z',event_timezone:'Asia/Tokyo'};
 assert.deepEqual(calendarPrefill(known,fixtures[0]),{date:'2026-12-07',time:'20:30',timezone:'Asia/Tokyo'});
});
test('bounded evidence ignores translated metadata/URL dates; no implicit translation call',t=>{
 t.mock.method(globalThis,'fetch',()=>assert.fail('No external request for timing'));
 assert.equal(timing.extractSourceTiming(source('Notice',{summary:'https://example.com/Event/2026-12-05',metadata:{translated_summary:'Event:2026-12-05'}})).entries.length,0);
 const s=source('Event:2026-11-17',{summary:'x'.repeat(60001)});
 assert.equal(eligibility({},[s],{now:NOW}).visible,true);
 for(const f of fixtures){timing.extractSourceTiming(f);calendarPrefill({},f);compactTiming({},f);}
});
let sequence=0;
function inboxFixture() {
 const guildId='timing-'+(++sequence),messages=[],deleted=[];
 store.saveSettings(guildId,'radar');store.ensureSources(guildId,[{key:'jype-notice',accountId:'official',url:'https://straykids.jype.com/notice'}]);
 const provider=store.listSources(guildId)[0];
 const channel={id:'radar',isTextBased:()=>true,messages:{fetch:async q=>{
   if(q.message){const m=messages.find(m=>m.id===q.message);if(!m)throw Object.assign(new Error('Gone'),{code:10008});return m;}
   return new Map(messages.map(m=>[m.id,m]));
 }},send:async body=>{
   const m={id:String(messages.length+1),author:{id:'harmony'},body,createdTimestamp:Date.now(),get components(){return m.body.components;},
     edit:async body=>{m.body=body;return m;},delete:async()=>{deleted.push(m.id);messages.splice(messages.indexOf(m),1);}};
   messages.push(m);return m;
 }};
 const client={user:{id:'harmony'},guilds:{cache:new Map([[guildId,{channels:{cache:new Map([['radar',channel]])}}]])}};
 const ingest=(item)=>store.ingest(provider,item,classifyObservation(provider,item)).discovery;
 return {guildId,provider,messages,deleted,client,ingest,sync:(now=NOW)=>discord.syncRadarChannel(client,guildId,{now})};
}
test('normal sync enriches the SAME card, preserves cached translation/decisions/provenance, and never publishes calendar',async t=>{
 t.mock.method(globalThis,'fetch',()=>assert.fail('Sync may not translate or fetch extra content'));
 const f=inboxFixture(),item={id:'same',url:'https://straykids.jype.com/notice/same',title:'Broadcast',summary:'2026년12월5일 오후 8시30분 KST',publishedAt:'2026-11-17'};
 const d=f.ingest(item);store.setReviewState(f.guildId,d.id,'Watching');await f.sync();
 const original=store.supportingSources(d.id)[0],cache=require('../src/stores/radarTranslationStore');
 cache.claim(original,'azure',Date.now(),1000);cache.save(original,'azure',{status:'ready',language:'ko',title:'Official broadcast',summary:'Broadcast details.'});
 const saved=cache.get(original,'azure'),messageId=f.messages[0].id;
 const calendarBefore=JSON.stringify(getDb().prepare('SELECT * FROM scheduled_events').all());
 // Simulate new retained row evidence from the same official response, without
 // changing source text, observation identity or translation request input.
 const again=f.ingest({...item,metadata:{...common.timingContent('<h2>Broadcast (KST)</h2><table><tr><td>2026년12월5일</td><td>오후 8시30분</td></tr></table>')}});
 assert.equal(again.id,d.id);await f.sync();await f.sync();
 assert.equal(f.messages.length,1);assert.equal(f.messages[0].id,messageId);
 const embed=f.messages[0].body.embeds[0].toJSON();assert.deepEqual(embed.fields.map(f=>f.name),['Date','Time','Category','Source','Original Announcement']);
 assert.match(embed.fields[0].value,/Dec 5, 2026/);assert.match(embed.fields[1].value,/8:30 PM KST/);assert.match(embed.fields[1].value,/6:30 AM EST/);
 assert.equal(embed.description,undefined);assert.equal(store.getDiscovery(f.guildId,d.id).review_state,'Watching');
 assert.equal(store.supportingSources(d.id)[0].id,original.id);assert.equal(store.supportingSources(d.id)[0].summary,item.summary);
 assert.deepEqual(cache.get(store.supportingSources(d.id)[0],'azure'),saved);
 assert.equal(JSON.stringify(getDb().prepare('SELECT * FROM scheduled_events').all()),calendarBefore);
 assert.equal(store.getDiscovery(f.guildId,d.id).event_date,null);assert.equal(store.getDiscovery(f.guildId,d.id).handoff_result,null);
});
test('bounded sync expires existing past Japanese cards while retaining underlying history and Ignore/Watch decisions',async t=>{
 t.mock.method(globalThis,'fetch',()=>assert.fail('No translation for eligibility'));
 const f=inboxFixture(),s=fixtures[0],d=f.ingest({id:s.id,url:s.source_url,title:s.title,summary:s.summary,publishedAt:s.published_at});
 store.setReviewState(f.guildId,d.id,'Watching');await f.sync(new Date('2026-11-17T17:00:00Z'));assert.equal(f.messages.length,1);
 const before=store.supportingSources(d.id);await f.sync(NOW);assert.equal(f.messages.length,0);assert.equal(f.deleted.length,1);
 assert.deepEqual(store.supportingSources(d.id),before);assert.equal(store.getDiscovery(f.guildId,d.id).review_state,'Watching');
 store.setReviewState(f.guildId,d.id,'Ignored');await f.sync(new Date('2026-11-17T17:00:00Z'));assert.equal(f.messages.length,0);
});
test('source adapters retain table evidence without replacing normalized source content or changing canonical identity',()=>{
 const jype=require('../src/services/radarSources/jypeNotice'),sony=require('../src/services/radarSources/sonyInfo'),youtube=require('../src/services/radarSources/youtubeUploads');
 const html='<div class="noticeDetail"><h2>방송 (KST)</h2><table><tr><td>2026년12월5일</td><td>오후 8시</td></tr></table></div>';
 const parsed=jype.parseDetail(html,{id:'row',url:'https://straykids.jype.com/notice/row',title:'Broadcast'});
 assert.equal(parsed.summary,common.plainText(html));assert.equal(entry({...parsed,metadata:parsed.metadata}).time,'20:00');
 const sonyItem=sony.parsePage('callback('+JSON.stringify({total_count:1,items:[{id:123,title:'Broadcast',date:'2026.11.17',article:html}]})+');').items[0];
 assert.equal(sonyItem.summary,parsed.summary);assert.ok(sonyItem.metadata.timingText.includes('\n'));
 const feed=`<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/"><yt:channelId>${youtube.accountId}</yt:channelId><entry><yt:videoId>dQw4w9WgXcQ</yt:videoId><yt:channelId>${youtube.accountId}</yt:channelId><title>Broadcast</title><media:group><media:description>Broadcast schedule (KST)\n2026년12월5일 오후 8시</media:description></media:group></entry></feed>`;
 const video=youtube.parseFeed(feed)[0];assert.ok(video.metadata.timingText.includes('\n'));assert.equal(video.id,'dQw4w9WgXcQ');
 assert.equal(entry({...video,summary:video.summary,metadata:video.metadata}).timezone,'Asia/Seoul');
});
test('ISO source offsets and Korean dotted dates preserve original clock and Eastern conversion',()=>{
 assert.equal(entry(source('Broadcast:2026-12-05T20:00:00+09:00')).timezone,'+09:00');
 assert.equal(entry(source('방송:2026. 12. 5.(토) 오후 8시 KST')).time,'20:00');
 assert.equal(timing.easternFor('2026-12-05','20:00','+09:00').time,'06:00');
});
test('same-day event range is not confused with a deadline and one explicit window zone covers its endpoints',()=>{
 const e=entry(source('Applications:2026年11月20日12:00～2026年11月30日23:59 JST'));
 assert.equal(e.timezone,'Asia/Tokyo');assert.equal(e.endTimezone,'Asia/Tokyo');
 assert.deepEqual(calendarPrefill({},source('Applications:2026年11月20日12:00～2026年11月30日23:59 JST')),{date:'',time:'',timezone:''});
});
test('one mixed sentence preserves release and application purposes instead of relabelling both as event starts',()=>{
 const r=timing.extractSourceTiming(source('Official notice',{summary:'11月25日(水)発売のアルバムの応募は、本日11月17日(火)23:59まで'}));
 assert.deepEqual(r.entries.map(e=>[e.date,e.subject,e.kind]),[['2026-11-25','Release','event'],['2026-11-17','Application','deadline']]);
 assert.equal(calendarPrefill({},source('Official notice',{summary:'11月25日(水)発売のアルバムの応募は、本日11月17日(火)23:59まで'})).date,'2026-11-25');
});
test('a repeated unlabelled date is usable only if independently corroborated by labelled retained evidence',()=>{
 const s=source('Official notice',{summary:'Application deadline:2026年11月17日。11月17日(火)まで。'});
 assert.equal(timing.extractSourceTiming(s).uncertain,false);assert.equal(eligibility({},[s],{now:NOW}).visible,false);
 assert.equal(eligibility({},[source('Official notice',{summary:'Application deadline:2026年11月17日。12月5日。'})],{now:NOW}).visible,true);
});
test('month/year without day cannot be truncated into a day and supplied a contextual year',()=>{
 const s=source('Details',{summary:'Release: November 2026.'});
 assert.equal(timing.extractSourceTiming(s).entries.length,0);
 assert.deepEqual(calendarPrefill({},s),{date:'',time:'',timezone:''});
 assert.equal(compactTiming({},s)[0].value,'Date needed');
});
test('same-day broadcast window prefills its confirmed start, without treating replay or registration as an event',()=>{
 const s=source('Broadcast:2026년12월5일 20:00-21:00 KST');
 assert.deepEqual(calendarPrefill({},s),{date:'2026-12-05',time:'20:00',timezone:'Asia/Seoul'});
 assert.equal(entry(s).endTime,'21:00');
 for(const purpose of ['Replay','Registration'])assert.deepEqual(calendarPrefill({},source(purpose+':2026년12월5일 20:00-21:00 KST')),{date:'',time:'',timezone:''});
});
