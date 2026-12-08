const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const {createService,enrichCard,enrichTextCard}=require('../services/socialPostInformation');
const {createCache}=require('../stores/socialPostInformationCache');
const {formatMediaCard}=require('../modules/media/formatter');
const {buildYouTubeCard,maskedYouTubeLink}=require('../modules/media/youtubeSharePresentation');
const localRequire=createRequire(__filename);
const urls={instagram:'https://www.instagram.com/p/ABC/',facebook:'https://www.facebook.com/official/posts/123',
  tiktok:'https://www.tiktok.com/@official/photo/123',x:'https://x.com/official/status/123',
  youtube:'https://www.youtube.com/watch?v=abcdefghijk',threads:'https://www.threads.com/@official/post/ABC'};

async function harness(t,platform,{failure=false,streaming=false,cleanup=false,missingTitle=false}={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'social-handler-'));
  const file=path.join(root,'original.jpg');await fs.writeFile(file,'ORIGINAL PHOTO BYTES');
  const cache=createCache({filename:':memory:'});t.after(async()=>{cache.close();await fs.rm(root,{recursive:true,force:true});});
  let translations=0,enrichments=0,downloads=0,retrieved=false,record=null;
  const service=createService({cache,methods:()=>[],log:()=>{},translator:{identity:()=> 'fixture',translate:async(text,{reserve})=>{
    translations++;assert.ok(reserve(text.length));assert.ok(!text.includes('개인 의견'));
    if(failure)throw Error('translator_unavailable');return text.replace('공연','Concert');
  }}});
  const output=[],source=cleanup?urls[platform].replace('official','actualuser'):urls[platform];
  const result={files:[{path:file,isImage:true,isVideo:false,mime:'image/jpeg'}],rawDir:root,creator:cleanup?'🌟 Decorative name 🖤':'official'};
  if(streaming)Object.assign(result,{linkOnly:true,durationSeconds:2520});
  const download=async()=>{downloads++;return result;};
  const originalLifecycle=localRequire('../modules/media/messageLifecycle');
  const stubs={
    '../services/ytDlp':{getMediaInfo:async()=>({_raw:{webpage_url:source,
      ...(missingTitle?{}:{title:'Actual video title 🥹'}),
      description:cleanup?'공연 2027-06-18 19:00 KST. 🥵🥵 https://t.co/media https://t.co/tickets\n\n#StrayKids #스테이':'공연 2027-06-18 19:00 KST.',
      ...(cleanup?{uploader_id:'actualuser',entities:{media:[{url:'https://t.co/media'}],urls:[{url:'https://t.co/tickets',expanded_url:'https://tickets.example/register'}]}}:{}),
      timestamp:1796724000},timestamp:1796724000})},
    '../services/socialPostInformation':{
      enrichCard:async(card,input)=>{assert.ok(retrieved,'optional enrichment must run after media retrieval cutoff clears');enrichments++;await enrichCard(card,input,service.enrich);},
      enrichTextCard:async(payload,input)=>enrichTextCard(payload,input,service.enrich),
    },
    '../modules/media/messageLifecycle':{...originalLifecycle,
      withMediaLifecycle:async(_message,work)=>work({markRetrieved:async()=>{retrieved=true;},finishFailure:async()=>true}),
      sendStandaloneNotice:async()=>({id:'duplicate-notice'}),deleteOriginalAfterSuccess:async()=>true,
    },
    '../modules/media/downloader':{...localRequire('../modules/media/downloader'),downloadMedia:download},
    '../modules/media/facebookDownloader':{downloadFacebookMedia:download},
    '../modules/media/tiktokDownloader':{...localRequire('../modules/media/tiktokDownloader'),downloadTikTokMedia:download},
    '../modules/media/xDownloader':{downloadXMedia:download},
    '../modules/media/youtubeDownloader':{downloadYouTubeMedia:download,shouldKeepOriginalYouTubePreview:()=>streaming},
    '../modules/media/threadsDownloader':{downloadThreadsMedia:download},
    '../modules/media/facebookNormalize':{normalizeFacebookUrl:async url=>url},
    '../modules/media/tiktokNormalize':{normalizeTikTokUrl:async url=>url},
    '../stores/shareStore':{find:()=>record,insert:row=>{record={...row,shared_at:'2026-12-08T12:00:00Z',shared_by_id:row.sharedById};},addOutputMessage:()=>{}},
    '../services/operationsStatusService':{recordSocialSuccess:()=>{},recordSocialAuthFailure:()=>{}},
    '../services/errorInboxService':{logMediaError:()=>{}},
  };
  const module={exports:{}};
  vm.runInNewContext(await fs.readFile(path.join(__dirname,'mediaHandler.js'),'utf8'),{
    require:name=>stubs[name]||localRequire(name),module,process,Buffer,URL,console:{log(){},warn(){},error(){}},setTimeout,clearTimeout,
  },{filename:path.join(__dirname,'mediaHandler.js')});
  const message={id:'submission',content:source,author:{id:'456',username:'Member',bot:false},member:{displayName:'Member'},guild:{id:'guild'},
    suppressEmbeds:async()=>{},delete:async()=>{},reply:async()=>{assert.fail('Unexpected error reply');},
    channel:{id:'channel',sendTyping:async()=>{},send:async payload=>{
      const bytes=payload.files?await Promise.all(payload.files.map(f=>fs.readFile(typeof f==='string'?f:f.attachment,'utf8'))):[];
      const sent={id:`out-${output.length}`,channelId:'channel',payload,bytes};output.push(sent);return sent;
    }}};
  return {handler:module.exports,message,output,source,counts:()=>({translations,enrichments,downloads}),record:()=>record};
}

for(const platform of Object.keys(urls))for(const comment of [null,'내 개인 의견 ❤️🖤'])for(const failure of [false,true])test(`${platform}: real handler preserves grouped share ${comment?'with comment':'without comment'} when enrichment ${failure?'fails':'succeeds'}`,async t=>{
  const h=await harness(t,platform,{failure});
  h.message.content=comment?`${comment} ${h.source}`:h.source;
  await h.handler.handleMediaMessage(h.message);
  assert.equal(h.output.length,1,'no additional Discord messages');
  const {payload,bytes}=h.output[0];
  assert.deepEqual(bytes,['ORIGINAL PHOTO BYTES']);
  const base=formatMediaCard({platform:{x:'X',tiktok:'TikTok',youtube:'YouTube',instagram:'Instagram',facebook:'Facebook',threads:'Threads'}[platform],
    creator:'official',originalUrl:h.source,originalDate:'2026-12-08',sharedById:'456',memberComment:comment});
  if(platform==='youtube') {
    assert.equal(payload.content,buildYouTubeCard(h.message,h.source,{webpage_url:h.source,title:'Actual video title 🥹'}).cardText.header);
    assert.equal(payload.embeds[0].data.description,'Actual video title 🥹');
    assert.notEqual(payload.embeds[0].data.color,0xff0000);
  } else {
    assert.equal(payload.content,base.header);
    assert.equal(payload.embeds[0].data.description.includes('Shared by'),!comment);
    assert.equal(payload.embeds[0].data.description.includes('**ORIGINAL CAPTION**'),!failure);
    if(failure)assert.equal(payload.embeds[0].data.description,base.footer);
    else assert.ok(payload.embeds[0].data.description.includes('Eastern: 2027-06-18 06:00 EDT'));
  }
  assert.equal(payload.components[0].components[0].data.url,h.source);
  assert.deepEqual(payload.allowedMentions,{parse:[]});
  assert.equal(h.counts().translations,platform==='youtube'?0:1);assert.equal(h.record().mediaId,platform==='youtube'?'abcdefghijk':['instagram','threads'].includes(platform)?'ABC':'123');
  // Existing duplicate guard must run before metadata, downloads or enrichment.
  await h.handler.handleMediaMessage(h.message);
  assert.equal(h.output.length,1);assert.equal(h.counts().downloads,1);assert.equal(h.counts().enrichments,platform==='youtube'?0:1);
});
test('YouTube link-only handler requests native preview with title-only information and no caption enrichment',async t=>{
  const h=await harness(t,'youtube',{streaming:true});
  await h.handler.handleMediaMessage(h.message);
  assert.equal(h.output.length,3);
  assert.equal(h.output[1].payload.content,maskedYouTubeLink(h.source));
  assert.equal(h.output[1].payload.embeds,undefined);
  assert.equal(h.output[1].payload.components[0].components[0].data.url,h.source);
  assert.deepEqual(h.output[2].payload.embeds[0].data,{description:'Actual video title 🥹'});
  assert.deepEqual(h.counts(),{translations:0,enrichments:0,downloads:1});
});

for(const platform of Object.keys(urls))test(`${platform}: actual handler uses verified handle and cleans only proven attachment link`,async t=>{
  const h=await harness(t,platform,{cleanup:true});
  h.message.content=`My comment ❤️ ${h.source}`;
  await h.handler.handleMediaMessage(h.message);
  assert.equal(h.output.length,1);assert.deepEqual(h.output[0].bytes,['ORIGINAL PHOTO BYTES']);
  const payload=h.output[0].payload,description=payload.embeds[0].data.description;
  if(platform==='youtube') {
    assert.equal(description,'Actual video title 🥹');
    assert.ok(payload.content.endsWith('**<@456> says:** My comment ❤️'));
    assert.deepEqual(payload.allowedMentions,{parse:[]});
    assert.equal(payload.components[0].components[0].data.url,h.source);
    return;
  }
  assert.ok(description.startsWith('**@actualuser**\nDec 8, 2026'));
  assert.ok(!description.includes('Decorative'));assert.ok(!description.includes('Shared by'));
  assert.ok(description.includes('🥵🥵'));assert.ok(!description.includes('https://t.co/media'));
  assert.doesNotMatch(description,/#StrayKids|#스테이/);
  assert.ok(description.includes('https://t.co/tickets'));assert.ok(description.includes('Eastern: 2027-06-18 06:00 EDT'));
  assert.ok(payload.content.endsWith('**<@456>:** My comment ❤️'));
  assert.equal(payload.components[0].components[0].data.url,h.source);
  assert.deepEqual(payload.allowedMentions,{parse:[]});
});

for(const streaming of [false,true])test(`YouTube missing title keeps existing media delivery without an invented/empty information card: ${streaming}`,async t=>{
  const h=await harness(t,'youtube',{streaming,missingTitle:true});
  await h.handler.handleMediaMessage(h.message);
  if(streaming) {
    assert.equal(h.output.length,2);
    assert.equal(h.output[1].payload.content,maskedYouTubeLink(h.source));
  } else {
    assert.equal(h.output.length,1);
    assert.deepEqual(h.output[0].bytes,['ORIGINAL PHOTO BYTES']);
  }
  assert.ok(h.output.every(row=>!row.payload.embeds?.length));
  assert.equal(h.output.at(-1).payload.components[0].components[0].data.url,h.source);
});
