const test=require('node:test');
const assert=require('node:assert/strict');
const {createService,enrichCard,enrichTextCard,bounded}=require('./socialPostInformation');
const {createCache}=require('../stores/socialPostInformationCache');
const {createTranslator}=require('./socialPostTranslation');
const {evidenceFrom,requestIdentity}=require('./socialPostRetrieval');
const {formatMediaCard}=require('../modules/media/formatter');
const {buildTextPostMessage}=require('../modules/media/textPostCard');
const urls={x:'https://x.com/official/status/123',instagram:'https://www.instagram.com/p/ABC/',threads:'https://www.threads.com/@official/post/ABC',
  tiktok:'https://www.tiktok.com/@official/video/123',facebook:'https://www.facebook.com/official/posts/123',youtube:'https://www.youtube.com/watch?v=abcdefghijk'};
const texts=['Concert 2027-06-18 19:00 KST.','공연 2027-06-18 19:00 KST.','公演 2027-06-18 19:00 JST.','공연 2027-06-18 19:00 KST. Hello STAY!'];
function setup(t,options={}){
  const cache=createCache({filename:':memory:'});t.after(()=>cache.close());
  let calls=0;
  const translator=createTranslator({env:{AZURE_TRANSLATOR_KEY:'fixture'},fetchImpl:async(_url,options)=>{
    calls++;
    return new Response(JSON.stringify(JSON.parse(options.body).map(({Text})=>({translations:[{to:'en',text:Text.replace(/공연|公演/g,'Concert')}]}))));
  }});
  const service=createService({cache,translator,methods:()=>[],log:()=>{},...options});
  return {cache,service,calls:()=>calls};
}
for(const [platform,url] of Object.entries(urls))for(const text of texts)test(`${platform}: verified English/Korean/Japanese/mixed body is isolated from member comments: ${text}`,async t=>{
  const {service,calls}=setup(t);
  const source={platform,url,metadata:{_raw:{webpage_url:url,description:text,timestamp:1796724000}}};
  const result=await service.enrich(source);
  assert.equal(result.evidence.text,text);assert.match(result.english,/Concert/);
  assert.equal(calls(),text.includes('공연')||text.includes('公演')?1:0);
  for(const comment of [null,'내 의견 ❤️🖤']){
    const card=formatMediaCard({platform,creator:'official',sharedById:'456',originalUrl:url,originalDate:'2026-12-08',memberComment:comment});
    const header=card.header,button=card.buttonUrl;
    await enrichCard(card,source,service.enrich);
    assert.equal(card.header,header);assert.equal(card.buttonUrl,button);
    assert.ok(card.footer.includes('**ORIGINAL CAPTION**'));assert.ok(card.footer.includes('**@official**\nDec 8, 2026'));
    assert.equal(card.footer.includes('Shared by'),!comment);
    assert.ok(!card.footer.includes('내 의견'));
    assert.ok(card.footer.length<=4096);
  }
  assert.equal(calls(),text.includes('공연')||text.includes('公演')?1:0,'render/repeated delivery reuses cached translation');
});
test('missing primary tries applicable fallbacks and incomplete primary is upgraded to complete text',async t=>{
  for(const primary of [null,{_raw:{webpage_url:urls.x,description:'Verified start…',truncated:true}}]){
    let attempts=0;
    const {service}=setup(t,{methods:target=>[
      async()=>{attempts++;throw Error('private error must not leak');},
      async()=>{attempts++;return evidenceFrom({id:'123',description:'Complete caption'},target,'fallback');},
    ]});
    const out=await service.enrich({platform:'x',url:urls.x,metadata:primary});
    assert.equal(attempts,2);assert.equal(out.english,'Complete caption');assert.equal(out.evidence.excerpt,false);
  }
});
test('failed fallbacks retain a verified excerpt instead of defaulting to blank',async t=>{
  let attempts=0;
  const {service}=setup(t,{methods:()=>[async()=>{attempts++;return null;},async()=>{attempts++;throw Error('unavailable');}]});
  const source={platform:'instagram',url:urls.instagram,metadata:{_raw:{webpage_url:urls.instagram,description:'Reliable first sentence…'}}};
  const card=formatMediaCard({platform:'Instagram',sharedById:'456',creator:'official',originalUrl:urls.instagram});
  await enrichCard(card,source,service.enrich);
  assert.equal(attempts,2);assert.match(card.footer,/Excerpt · more at source/);
});
test('all failures omit only information, do not expose errors or alter the existing card',async t=>{
  const reasons=[];
  const {service}=setup(t,{methods:()=>[async()=>{throw Error('token=secret');},async()=>null],log:event=>reasons.push(event)});
  const card=formatMediaCard({platform:'X',creator:'official',originalUrl:urls.x,sharedById:'456',memberComment:'Comment'});
  const original=JSON.stringify(card);
  await enrichCard(card,{platform:'x',url:urls.x},service.enrich);
  assert.equal(JSON.stringify(card),original);
  assert.ok(reasons.some(r=>r.code==='verified_text_unavailable'));
  assert.ok(!JSON.stringify(reasons).includes('secret'));
});
test('timeouts and ignored aborts settle promptly; successful subsequent submission recovers',async t=>{
  let hang=true;
  const {service}=setup(t,{attemptMs:10,translationMs:10,budgetMs:80,methods:target=>[
    ()=>hang?new Promise(()=>{}):Promise.resolve(evidenceFrom({id:'123',description:'Recovered caption'},target,'retry')),
  ]});
  const started=Date.now();assert.equal(await service.enrich({platform:'x',url:urls.x}),null);
  assert.ok(Date.now()-started<300);
  hang=false;assert.equal((await service.enrich({platform:'x',url:urls.x})).english,'Recovered caption');
});
test('translation timeout preserves evidence, omits information, and caches failure without another provider request',async t=>{
  let requests=0,now=1000;
  const cache=createCache({filename:':memory:',clock:()=>now});t.after(()=>cache.close());
  const service=createService({cache,translator:{identity:()=> 'fixture',translate:()=>{requests++;return new Promise(()=>{});}},translationMs:10,methods:()=>[],log:()=>{}});
  const source={platform:'x',url:urls.x,metadata:{_raw:{id:'123',description:'공연'}}};
  assert.equal(await service.enrich(source),null);assert.equal(await service.enrich(source),null);assert.equal(requests,1);
  now+=61000;assert.equal(await service.enrich(source),null);assert.equal(requests,2);
});
test('duplicate concurrent submissions share one translation and changed original text invalidates cache',async t=>{
  const {service,calls}=setup(t);
  const source={platform:'x',url:urls.x,metadata:{_raw:{id:'123',description:'공연 123'}}};
  const [a,b]=await Promise.all([service.enrich(source),service.enrich(source)]);
  assert.equal(a.english,b.english);assert.equal(calls(),1);
  source.metadata._raw.description='공연 456';
  assert.match((await service.enrich(source)).english,/456/);assert.equal(calls(),2);
});
test('cache failures do not prevent English sharing and cannot bypass translation spending caps',async t=>{
  const {service}=setup(t,{cache:{get(){throw Error('disk');},put(){throw Error('disk');},reserve(){throw Error('disk');}}});
  const source={platform:'x',url:urls.x,metadata:{_raw:{id:'123',description:'Verified English'}}};
  assert.equal((await service.enrich(source)).english,'Verified English');
  source.metadata._raw.description='공연';assert.equal(await service.enrich(source),null);
});
test('existing preview note stays after source information and full attribution stays within Discord limits',async t=>{
  const {service}=setup(t),note='This is a preview image from the original Threads video.';
  const card=formatMediaCard({platform:'Threads',creator:'official',sharedById:'456',originalUrl:urls.threads,footerNote:note});
  await enrichCard(card,{platform:'threads',url:urls.threads,metadata:{_raw:{webpage_url:urls.threads,description:'Long facts 2027. '.repeat(500)}},footerNote:note},service.enrich);
  assert.ok(card.footer.endsWith(note));assert.ok(card.footer.indexOf('Shared by')<card.footer.indexOf('Excerpt'));
  assert.ok(card.footer.length<=3900);
});
test('text-only translated information uses the existing card, without duplicating English source text',async t=>{
  const {service}=setup(t);
  for(const comment of [null,'Personal comment']){
    const options={platform:'Threads',text:'공연',handle:'official',sharedById:'456',memberComment:comment,originalUrl:urls.threads};
    const payload=buildTextPostMessage(options),header=payload.content;
    await enrichTextCard(payload,{platform:'threads',url:urls.threads,textPost:{text:'공연'}},service.enrich);
    assert.equal(payload.content,header);assert.ok(payload.embeds[0].data.description.endsWith('Concert'));
    assert.equal(payload.embeds[0].data.fields,undefined);
    assert.equal(payload.embeds[0].data.description.includes('Shared by'),!comment);
    assert.deepEqual(payload.allowedMentions,{parse:[]});
  }
  const english=buildTextPostMessage({platform:'X',text:'English body',originalUrl:urls.x,sharedById:'456'});
  await enrichTextCard(english,{textPost:{text:'English body'}},()=>assert.fail('already displayed'));
  assert.equal(english.embeds[0].data.fields,undefined);
  assert.ok(english.embeds[0].data.description.endsWith('English body'));
});
test('canonical metadata resolves existing aliases; alias token is never treated as a post ID',async t=>{
  const {service}=setup(t);
  const url='https://www.facebook.com/share/v/ALIAS/';
  assert.equal(requestIdentity('facebook',url).id,null);
  const result=await service.enrich({platform:'facebook',url,metadata:{_raw:{original_url:url,webpage_url:urls.facebook,id:'123',description:'Verified caption'}}});
  assert.equal(result.evidence.postId,'123');
  assert.equal(await service.enrich({platform:'facebook',url,metadata:{_raw:{original_url:'https://www.facebook.com/share/v/OTHER/',webpage_url:urls.facebook,id:'123',description:'Wrong caption'}}}),null);
});
test('parent cancellation ends optional enrichment without uncaught or late failures',async()=>{
  const controller=new AbortController();
  const job=bounded(()=>new Promise(()=>{}),1000,controller.signal);controller.abort();
  await assert.rejects(job,/timeout/);
});
test('reuses exact Threads browser caption captured during existing media retrieval, without another browser run',async t=>{
  const {service,calls}=setup(t,{methods:()=>assert.fail('native exact caption already available')});
  const result=await service.enrich({platform:'threads',url:'https://www.threads.com/share/ALIAS',postInformation:{
    webpage_url:urls.threads,code:'ABC',text:'공연 2027-06-18 19:00 KST.',
  }});
  assert.equal(result.evidence.postId,'ABC');assert.match(result.english,/Concert/);assert.equal(calls(),1);
});
test('real Azure adapter receives cancellation when its network request stalls',async t=>{
  let aborted=false;
  const translator=createTranslator({env:{AZURE_TRANSLATOR_KEY:'fixture'},fetchImpl:(_url,{signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>{aborted=true;reject(Error('network cancelled'));},{once:true});
  })});
  const {service}=setup(t,{translator,translationMs:10});
  const result=await service.enrich({platform:'x',url:urls.x,metadata:{_raw:{id:'123',description:'공연'}}});
  assert.equal(result,null);assert.equal(aborted,true);
});
for(const [platform,url] of Object.entries(urls))for(const state of ['missing','truncated','wrong-post','inaccessible','excerpt-only'])test(`${platform}: ${state} information retries safely and uses only verified evidence`,async t=>{
  const target=requestIdentity(platform,url);let attempts=0;
  const source={platform,url};
  if(state==='truncated'||state==='excerpt-only')source.metadata={_raw:{webpage_url:url,description:'Verified partial caption…',truncated:true}};
  if(state==='wrong-post')source.metadata={_raw:{webpage_url:url.replace(target.id,'DIFFERENT'),description:'Unrelated text'}};
  const {service}=setup(t,{methods:request=>[
    async()=>{attempts++;return null;},
    async()=>{attempts++;return ['inaccessible','excerpt-only'].includes(state)?null:evidenceFrom({webpage_url:url,description:'Complete verified caption'},request,'supported-fallback');},
  ]});
  const result=await service.enrich(source);assert.equal(attempts,2);
  if(state==='inaccessible')assert.equal(result,null);
  else{assert.equal(result.evidence.postId,target.id);assert.equal(result.evidence.excerpt,state==='excerpt-only');assert.ok(!result.english.includes('Unrelated'));}
});
