const test=require('node:test');
const assert=require('node:assert/strict');
const {identity,evidenceFrom,galleryEvidence,fallbackMethods}=require('./socialPostRetrieval');
const examples={x:['https://x.com/Stray_Kids/status/123','123'],instagram:['https://www.instagram.com/p/ABC_12/','ABC_12'],threads:['https://www.threads.net/@realstraykids/post/ABC_12','ABC_12'],tiktok:['https://www.tiktok.com/@straykids/photo/123','123'],facebook:['https://www.facebook.com/StrayKids/posts/123','123'],youtube:['https://www.youtube.com/watch?v=abcdefghijk','abcdefghijk']};
for(const [platform,[url,id]] of Object.entries(examples))test(`${platform} accepts only exact-post body metadata, not titles/quotes`,()=>{
  const target=identity(platform,url);assert.equal(target.id,id);
  const record={webpage_url:url,description:'Original caption 2027-06-18 19:00 KST',title:'Generic title',quoted:{text:'Unrelated content'}};
  assert.equal(evidenceFrom(record,target,'primary').text,record.description);
  assert.equal(evidenceFrom({...record,webpage_url:url.replace(id,'DIFFERENT')},target,'primary'),null);
  const title=evidenceFrom({webpage_url:url,title:'Verified original video title'},target,'primary');
  if(platform==='youtube'){assert.equal(title.kind,'title');assert.equal(title.excerpt,true);}else assert.equal(title,null);
  assert.equal(evidenceFrom({quoted:record},target,'primary'),null);
  assert.equal(evidenceFrom({webpage_url:url,description:'Video by @someone'},target,'primary'),null);
  assert.equal(evidenceFrom({...record,truncated:true},target,'primary').excerpt,true);
  assert.equal(evidenceFrom({...record,description:'Reliable first line…'},target,'primary').excerpt,true);
});
test('rejects hostile hosts, credentials, unresolved aliases, HTTP and ports',()=>{
  for(const url of ['https://x.com.evil.test/a/status/123','http://x.com/a/status/123','https://token@x.com/a/status/123','https://x.com:8443/a/status/123','https://127.0.0.1/a/status/123'])assert.equal(identity('x',url),null);
  assert.equal(identity('facebook','https://www.facebook.com/share/v/ABC'),null);
  assert.equal(identity('youtube','https://youtu.be/abcdefghijk').id,'abcdefghijk');
});
test('gallery-dl does not pick nested quotes, conflicting captions, or wrong IDs',()=>{
  const target=identity('x',examples.x[0]);
  const own={tweet_id:123,content:'Own words',quote:{tweet_id:456,content:'Wrong words'}};
  assert.equal(galleryEvidence([[2,'https://pbs.twimg.com/photo',own]],target).text,'Own words');
  assert.equal(galleryEvidence([{tweet_id:456,content:'Wrong',quote:{tweet_id:123,content:'Not requested root'}}],target),null);
  assert.equal(galleryEvidence([own,{tweet_id:123,content:'Conflict'}],target),null);
});
test('does not substitute extractor execution/release dates for post text',()=>{
  const target=identity('youtube',examples.youtube[0]);
  assert.equal(evidenceFrom({id:target.id,epoch:123,release_timestamp:456},target,'primary'),null);
  assert.equal(evidenceFrom({id:target.id,description:'Body',epoch:123,release_timestamp:456},target,'primary').publishedAt,null);
});
test('metadata fallback commands cannot download media or interpret URL as an option',async()=>{
  const calls=[];
  const target=identity('instagram',examples.instagram[0]);
  const methods=fallbackMethods(target,{exec:async(command,args,options)=>{
    calls.push({command,args,options});return {stdout:JSON.stringify({shortcode:target.id,description:'Caption'})};
  }});
  for(const read of methods)await read(new AbortController().signal);
  assert.equal(calls.length,2);
  assert.ok(calls[0].args.includes('-j'));
  assert.ok(calls[1].args.includes('--skip-download'));
  assert.ok(calls.every(call=>call.args.at(-2)==='--'&&call.args.at(-1)===target.url));
  assert.ok(calls.every(call=>call.options.timeout<=1400&&call.options.maxBuffer===524288));
});
test('X existing FxTwitter fallback verifies returned identity before accepting Unicode text',async()=>{
  const target=identity('x',examples.x[0]);
  let id='456';
  const read=fallbackMethods(target,{fetchImpl:async url=>{
    assert.equal(url,'https://api.fxtwitter.com/status/123');
    return new Response(JSON.stringify({code:200,tweet:{id,text:'공연 お知らせ',created_timestamp:1796724000}}));
  }})[0];
  assert.equal(await read(new AbortController().signal),null);
  id='123';assert.equal((await read(new AbortController().signal)).text,'공연 お知らせ');
});
test('generic previews are rejected while quoted exact-post preview captions remain labelled excerpts',()=>{
  const target=identity('instagram',examples.instagram[0]);
  assert.equal(evidenceFrom({webpage_url:target.url,description:'Log in to view photos and videos'},target,'primary'),null);
  assert.equal(evidenceFrom({webpage_url:target.url,description:'Discover videos related to concerts'},target,'primary'),null);
  const excerpt=evidenceFrom({webpage_url:target.url,description:'123 likes, 4 comments - official on December 8, 2026: "Concert details…"'},target,'primary');
  assert.equal(excerpt.text,'Concert details…');assert.equal(excerpt.excerpt,true);
  assert.equal(evidenceFrom({webpage_url:target.url,description:'123 likes, 4 comments'},target,'primary'),null);
});
test('malformed timestamps and overlong text never become invented dates or unlabelled full content',()=>{
  const target=identity('x',examples.x[0]);
  const evidence=evidenceFrom({id:'123',description:'Text '.repeat(3000),timestamp:1e300},target,'primary');
  assert.equal(evidence.publishedAt,null);assert.equal(evidence.excerpt,true);assert.ok(evidence.text.length<=12000);
});
test('metadata tools cannot rewrite saved cookies and private copies are removed after success or failure',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cookie-fixture-')),source=path.join(root,'existing.txt');
  await fs.writeFile(source,'PRIVATE FIXTURE COOKIE');
  const previous=process.env.INSTAGRAM_COOKIES;process.env.INSTAGRAM_COOKIES=source;
  t.after(async()=>{if(previous===undefined)delete process.env.INSTAGRAM_COOKIES;else process.env.INSTAGRAM_COOKIES=previous;await fs.rm(root,{recursive:true,force:true});});
  const copies=[];
  for(const fail of [false,true]){
    const reads=fallbackMethods(identity('instagram',examples.instagram[0]),{exec:async(_command,args)=>{
      const copy=args[args.indexOf('--cookies')+1];copies.push(copy);
      assert.notEqual(copy,source);assert.equal((await fs.stat(copy)).mode&0o777,0o600);
      await fs.writeFile(copy,'TOOL REWROTE ITS PRIVATE COPY');
      if(fail)throw Error('tool failure');
      return {stdout:'[]'};
    }});
    for(const read of reads){if(fail)await assert.rejects(read(new AbortController().signal));else await read(new AbortController().signal);}
  }
  assert.equal(await fs.readFile(source,'utf8'),'PRIVATE FIXTURE COOKIE');
  for(const file of copies)await assert.rejects(fs.access(file),{code:'ENOENT'});
});
test('real gallery-dl Instagram/TikTok caption field names are supported without accepting generic titles',()=>{
  const ig=identity('instagram',examples.instagram[0]),tt=identity('tiktok',examples.tiktok[0]);
  assert.equal(galleryEvidence([[2,'https://cdn.test/photo',{post_id:999,post_shortcode:ig.id,description:'공연 안내'}]],ig).text,'공연 안내');
  assert.equal(galleryEvidence([[2,'https://cdn.test/photo',{id:tt.id,desc:'公演のお知らせ',title:'TikTok video #123'}]],tt).text,'公演のお知らせ');
});
test('Threads browser caption evidence requires matching record code, canonical post and author',()=>{
  const {sanitizeThreadsPostInformation}=require('../modules/media/threadsDownloader');
  const url='https://www.threads.com/@author/post/EXACT';
  const raw={code:'EXACT',text:'공연 안내',username:'author',takenAt:1796724000};
  const safe=sanitizeThreadsPostInformation(raw,url);
  assert.equal(safe.text,raw.text);assert.equal(safe.code,'EXACT');
  assert.equal(sanitizeThreadsPostInformation({...raw,code:'OTHER'},url),null);
  assert.equal(sanitizeThreadsPostInformation({...raw,username:'someone_else'},url),null);
  assert.equal(sanitizeThreadsPostInformation(raw,'https://www.threads.com/share/ALIAS'),null);
});
module.exports={examples};
