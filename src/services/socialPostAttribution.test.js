const test=require('node:test');
const assert=require('node:assert/strict');
const {cleanCaption,stripTrailingHashtags,captionSection,creatorLine}=require('./socialPostAttribution');
const {identity,evidenceFrom,displayFromSource}=require('./socialPostRetrieval');
const {formatMediaCard}=require('../modules/media/formatter');
const {buildTextPostMessage}=require('../modules/media/textPostCard');
const {createService,enrichCard,enrichTextCard}=require('./socialPostInformation');
const {createCache}=require('../stores/socialPostInformationCache');
const urls={x:'https://x.com/official/status/123',instagram:'https://www.instagram.com/p/ABC/',threads:'https://www.threads.com/@official/post/ABC',
  tiktok:'https://www.tiktok.com/@official/video/123',facebook:'https://www.facebook.com/official/posts/123',youtube:'https://www.youtube.com/watch?v=abcdefghijk'};

for(const [platform,url] of Object.entries(urls))test(`${platform}: verified username and approved lines replace decorative attribution; caption emojis and useful links survive`,async t=>{
  const cache=createCache({filename:':memory:'});t.after(()=>cache.close());
  const text='Rev it up 🥵🥵 https://t.co/media https://t.co/tickets https://tickets.example/registration';
  const raw={webpage_url:url,uploader_id:'actual.user',uploader:'👑 Decorative Creator 🖤',description:text,
    entities:{media:[{url:'https://t.co/media'}],urls:[{url:'https://t.co/tickets',expanded_url:'https://tickets.example/buy'}]}};
  if(platform==='x')raw.uploader_id='actual_user';
  const metadata={_raw:raw},before=JSON.stringify(raw),display=displayFromSource(platform,url,metadata);
  const service=createService({cache,methods:()=>assert.fail('no retrieval changes'),translator:{identity:()=> 'fixture'},log:()=>{}});
  for(const memberComment of [null,'내 생각 ❤️🖤']){
    const card=formatMediaCard({platform,creator:raw.uploader,displayMetadata:display,originalUrl:url,originalDate:'2026-12-07',sharedById:'456',memberComment});
    const heading=card.header,button=card.buttonUrl;
    await enrichCard(card,{platform,url,metadata},service.enrich);
    assert.equal(card.header,heading);assert.equal(card.buttonUrl,button);
    const lines=card.footer.split('\n');
    assert.equal(lines[0],`**@${raw.uploader_id.replace('_','\\_')}**`);
    assert.equal(lines[1],`Dec 7, 2026${memberComment?'':' · Shared by <@456>'}`);
    assert.match(card.footer,/\n\n────────\n\*\*ORIGINAL CAPTION\*\*\n\nRev it up 🥵🥵/);
    assert.doesNotMatch(card.footer,/Decorative|👑|https:\/\/t.co\/media/);
    assert.ok(card.footer.includes('https://t.co/tickets'));assert.ok(card.footer.includes('https://tickets.example/registration'));
    assert.equal((card.header+card.footer).split('<@456>').length-1,1);
  }
  assert.equal(JSON.stringify(raw),before,'source metadata is never rewritten');
});

test('X entity targets distinguish attachments/self references from meaningful and unknown t.co links',()=>{
  const target=identity('x',urls.x);
  const text='Rev 🥵🥵 https://t.co/media. https://t.co/self https://t.co/photo https://t.co/unknown';
  const raw={id:'123',description:text,author:{screen_name:'real_handle',name:'🌟 Fancy Name'},entities:{
    media:[{url:'https://t.co/media',expanded_url:'https://x.com/official/status/123/photo/1'}],
    urls:[{url:'https://t.co/self',expanded_url:'https://twitter.com/i/web/status/123'},
      {url:'https://t.co/photo',expanded_url:'https://tickets.example/buy'}]}};
  const evidence=evidenceFrom(raw,target,'fxtwitter');
  const out=cleanCaption(text,{platform:'x',postId:'123',identify:identity,redundantUrls:evidence.display.redundantUrls});
  assert.equal(evidence.display.username,'real_handle');
  assert.ok(out.includes('Rev 🥵🥵'));assert.ok(out.includes('.'));
  assert.ok(!out.includes('/media'));assert.ok(!out.includes('/self'));
  assert.ok(out.includes('https://t.co/photo'));assert.ok(out.includes('https://t.co/unknown'));
});
for(const [platform,url] of Object.entries(urls))test(`${platform}: remove only same-post/source and verified attachment URLs`,()=>{
  const target=identity(platform,url),attachment='https://cdn.example/original.jpg',otherAttachment='https://cdn.example/context.jpg';
  const text=`Words 🥵🥵 ${url} ${attachment} ${otherAttachment} https://official.example/announcement`;
  const evidence=evidenceFrom({webpage_url:url,description:text,thumbnail:attachment},target,'primary-metadata');
  const out=cleanCaption(text,{platform,originalUrl:url,postId:target.id,identify:identity,redundantUrls:evidence.display.redundantUrls});
  assert.ok(out.includes('Words 🥵🥵'));assert.ok(!out.includes(url));assert.ok(!out.includes(attachment));
  assert.ok(out.includes(otherAttachment));assert.ok(out.includes('https://official.example/announcement'));
});
test('gallery-dl author.name is a handle; nick/display names are never guessed into usernames',()=>{
  const target=identity('x',urls.x),raw={tweet_id:123,content:'Caption',author:{name:'actual_handle',nick:'👑 Fancy'}};
  assert.equal(evidenceFrom(raw,target,'gallery-dl').display.username,'actual_handle');
  assert.equal(evidenceFrom(raw,target,'primary-metadata').display.username,null);
});
test('missing/invalid handles retain verified fallback; wrong-post and hostile profile metadata cannot replace attribution',()=>{
  const target=identity('x',urls.x);
  assert.equal(displayFromSource('x',urls.x,{_raw:{id:'999',uploader_id:'wrong_user'}}),null);
  const invalid=displayFromSource('x',urls.x,{_raw:{id:'123',uploader_id:'👑 Fancy Name',uploader_url:'https://evil.example/actual'}});
  assert.equal(invalid.username,null);
  assert.equal(creatorLine('Verified fallback 🖤',invalid.username,'x'),'**@Verified fallback 🖤**');
  assert.equal(evidenceFrom({id:'123',description:'Caption',uploader:'DecorativeName'},target,'primary-metadata').display.username,null);
  assert.equal(displayFromSource('x',urls.x,{_raw:{id:'123',uploader_id:'real_handle'}}).username,'real_handle','caption text is not required for validated attribution metadata');
});
test('YouTube channel IDs are not invented @handles; verified Unicode profile handles are supported',()=>{
  const channel='UC'+'a'.repeat(22);
  const raw={id:'abcdefghijk',uploader_id:channel,channel_url:`https://www.youtube.com/channel/${channel}`};
  assert.equal(displayFromSource('youtube',urls.youtube,{_raw:raw}).username,null);
  raw.uploader_url='https://www.youtube.com/@한글이름';
  assert.equal(displayFromSource('youtube',urls.youtube,{_raw:raw}).username,'한글이름');
});
test('an attachment-only caption produces no empty label/divider and adjacent emojis are never removed',()=>{
  assert.equal(captionSection({excerpt:false},'https://t.co/media',1000,{redundantUrls:['https://t.co/media']}),'');
  assert.equal(cleanCaption('Hello https://t.co/media🥵🥵',{redundantUrls:['https://t.co/media']}),'Hello 🥵🥵');
});
test('YouTube chapter/time and playlist links carry useful context and are retained',()=>{
  const target=identity('youtube',urls.youtube);
  for(const link of [urls.youtube+'&t=600',urls.youtube+'&list=playlist',urls.youtube+'#t=1m']){
    const raw={id:target.id,description:`Concert segment: ${link}`};
    const evidence=evidenceFrom(raw,target,'primary-metadata');
    assert.equal(evidence.display.redundantUrls.length,0);
    assert.ok(cleanCaption(raw.description,{platform:'youtube',originalUrl:urls.youtube,postId:target.id,identify:identity}).includes(link));
  }
});
test('X fallback retains already-fetched verified username/link proof without changing its creator fallback or requests',async()=>{
  const {downloadFxTwitterMedia}=require('../modules/media/xDownloader');
  let calls=0;
  const result=await downloadFxTwitterMedia(urls.x,'/unused-for-text-only',{fetchImpl:async()=>{
    calls++;
    return new Response(JSON.stringify({code:200,tweet:{id:'123',text:'Rev it up 🥵🥵 https://t.co/self',
      author:{name:'🌟 Decorative name',screen_name:'actualuser'},
      entities:{urls:[{url:'https://t.co/self',expanded_url:urls.x}]}}}));
  }});
  assert.equal(calls,1);assert.equal(result.linkOnly,true);assert.equal(result.creator,'🌟 Decorative name');
  assert.equal(result.displayMetadata.username,'actualuser');assert.deepEqual(result.displayMetadata.redundantUrls,['https://t.co/self']);
});
test('caption formatting cannot ping, lose Unicode at caps, or overflow text-card/media embeds',async t=>{
  const cache=createCache({filename:':memory:'});t.after(()=>cache.close());
  const service=createService({cache,methods:()=>[],log:()=>{}});
  const text=Array.from({length:500},(_,n)=>`Concert ${n}: 🥵🥵 @everyone https://tickets.example/register/${n}.`).join('\n');
  const card=formatMediaCard({platform:'X',creator:'🖤'.repeat(1000),originalUrl:urls.x,sharedById:'456'});
  await enrichCard(card,{platform:'x',url:urls.x,metadata:{_raw:{id:'123',description:text}}},service.enrich);
  assert.ok(card.footer.length<=3900);assert.ok(card.footer.includes('Excerpt'));assert.ok(!card.footer.includes('@everyone'));
  const payload=buildTextPostMessage({platform:'X',handle:'actual_handle',text,originalUrl:urls.x,sharedById:'456',originalDate:'2026-12-07'});
  assert.ok(payload.embeds[0].data.description.length<=4096);assert.ok(payload.embeds[0].data.description.includes('Excerpt'));
  assert.deepEqual(payload.allowedMentions,{parse:[]});assert.equal(payload.components[0].components[0].data.url,urls.x);
});
test('translation/cache evidence stays unchanged while warm/cold renders clean URLs and retain event times',async t=>{
  const cache=createCache({filename:':memory:'});t.after(()=>cache.close());let calls=0;
  const raw={id:'123',description:'공연 2027-06-18 19:00 KST 🥵🥵 https://t.co/media\n#StrayKids #스테이',uploader_id:'real_handle',entities:{media:[{url:'https://t.co/media'}]}};
  const service=createService({cache,methods:()=>[],log:()=>{},translator:{identity:()=> 'fixture',translate:async text=>{calls++;assert.equal(text,raw.description);return text.replace('공연','Concert');}}});
  const source={platform:'x',url:urls.x,metadata:{_raw:raw}};
  for(let n=0;n<2;n++){
    const result=await service.enrich(source);assert.equal(result.evidence.text,raw.description);assert.ok(result.english.includes('https://t.co/media'));
    const card=formatMediaCard({platform:'X',creator:'🌟 Decorative',originalUrl:urls.x,sharedById:'456'});
    await enrichCard(card,source,service.enrich);
    assert.ok(card.footer.includes('Eastern: 2027-06-18 06:00 EDT'));assert.ok(card.footer.includes('🥵🥵'));assert.ok(!card.footer.includes('https://t.co/media'));
    assert.doesNotMatch(card.footer,/#StrayKids|#스테이/);assert.ok(result.english.includes('#StrayKids'));
    const payload=buildTextPostMessage({platform:'X',handle:'real_handle',text:raw.description,originalUrl:urls.x,sharedById:'456',memberComment:'My comment ❤️'});
    await enrichTextCard(payload,{...source,textPost:{text:raw.description}},service.enrich);
    assert.ok(payload.embeds[0].data.description.includes('Concert'));assert.ok(!payload.embeds[0].data.description.includes('https://t.co/media'));
    assert.ok(!payload.embeds[0].data.description.includes('Shared by'));assert.equal(payload.embeds[0].data.fields,undefined);
    assert.equal(payload.content,'X\n**<@456>:** My comment ❤️');
  }
  assert.equal(calls,1);
});

test('trailing hashtag groups are display-only; inline tags, words, emojis, punctuation and URL fragments survive',()=>{
  for(const [input,expected] of [
    ['Por favorzinho 🥹\n\n#LEEKNOW #christmas #StrayKids','Por favorzinho 🥹'],
    ['Rev it up 🥵🥵 #StrayKids #STAY','Rev it up 🥵🥵'],
    ['안녕 ❤️🖤\n#스트레이키즈\n#スキズ','안녕 ❤️🖤'],
    ['Caption!\n   #STAY   ','Caption!'],
    ['#STAY #StrayKids',''],
    ['We #STAY together ❤️🖤','We #STAY together ❤️🖤'],
    ['We love #StrayKids','We love #StrayKids'],
    ['Watch https://official.example/event#details','Watch https://official.example/event#details'],
    ['#StrayKids are here! #STAY forever.','#StrayKids are here! #STAY forever.'],
    ['Caption #STAY 🥹','Caption #STAY 🥹'],
  ])assert.equal(stripTrailingHashtags(input),expected);
  assert.equal(captionSection({excerpt:false},'#STAY #StrayKids',1000),'');
});

for(const [platform,url] of Object.entries(urls))test(`${platform}: text-only and media caption cleanup leaves personal comments untouched`,async t=>{
  const text='Por favorzinho 🥹\n\n#LEEKNOW #christmas #StrayKids',comment='My comment 🥵 #STAY #SKZ';
  const raw={webpage_url:url,description:text,uploader_id:'actualuser'};
  const cache=createCache({filename:':memory:'});t.after(()=>cache.close());
  const service=createService({cache,methods:()=>[],log:()=>{}});
  const source={platform,url,metadata:{_raw:raw}};
  const card=formatMediaCard({platform,creator:'actualuser',originalUrl:url,sharedById:'456',memberComment:comment});
  await enrichCard(card,source,service.enrich);
  assert.ok(card.footer.includes('Por favorzinho 🥹'));assert.doesNotMatch(card.footer,/#LEEKNOW|#christmas|#StrayKids/);
  assert.ok(card.header.endsWith(comment));assert.doesNotMatch(card.footer,/Shared by/);
  const payload=buildTextPostMessage({platform,handle:'actualuser',text,originalUrl:url,sharedById:'456',memberComment:comment});
  assert.ok(payload.content.endsWith(comment));assert.doesNotMatch(payload.embeds[0].data.description,/#LEEKNOW|#christmas|#StrayKids/);
  assert.equal(raw.description,text);
});
