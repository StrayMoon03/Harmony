// Display-only helpers. No network, translation, cache or media operations.
const { present, safeText, fit } = require('./socialPostPresentation');
const DIVIDER = '────────';
const CAPTION_LABEL = '**ORIGINAL CAPTION**';

function username(platform, value) {
  if(typeof value!=='string')return null;
  const name=value.trim().replace(/^@/,'');
  const rules={x:/^[A-Za-z0-9_]{1,15}$/,instagram:/^[A-Za-z0-9_.]{1,30}$/,
    threads:/^[A-Za-z0-9_.]{1,30}$/,tiktok:/^[A-Za-z0-9_.]{1,24}$/,
    facebook:/^[A-Za-z0-9.]{1,50}$/,youtube:/^[\p{L}\p{M}\p{N}_.·-]{1,100}$/u};
  if(!rules[platform]?.test(name)||/^\d+$/.test(name))return null;
  if(platform==='youtube'&&/^UC[A-Za-z0-9_-]{22}$/.test(name))return null;
  return name;
}
function profileUsername(platform,value) {
  try {
    const url=new URL(value);
    const hosts={x:['x.com','twitter.com'],instagram:['instagram.com'],threads:['threads.net','threads.com'],
      tiktok:['tiktok.com'],facebook:['facebook.com'],youtube:['youtube.com']};
    if(url.protocol!=='https:'||url.username||url.password||!hosts[platform]?.some(host=>url.hostname===host||url.hostname===`www.${host}`))return null;
    const path=decodeURIComponent(url.pathname).replace(/^\//,'').replace(/\/$/,'');
    if(platform==='youtube'||platform==='tiktok')return /^@[^/]+$/.test(path)?username(platform,path):null;
    if(/^(?:profile\.php|channel|user|groups|people|watch|posts|videos|photo\.php|reel|p|t|share)$/i.test(path)||path.includes('/'))return null;
    return username(platform,path);
  }catch{return null;}
}
const urlTokens=text=>[...String(text||'').matchAll(/https?:\/\/[^\s<>\p{Extended_Pictographic}]+/gu)].map(m=>m[0].replace(/[.,!?;:]+$/,''));
function samePostUrl(platform,url,postId,identify,originalUrl) {
  if(!postId)return false;
  if(platform==='youtube'){
    try{
      const link=new URL(url),source=originalUrl?new URL(originalUrl):null;
      for(const key of ['t','start','end','time_continue','list','index']){
        if(link.searchParams.has(key)&&link.searchParams.get(key)!==source?.searchParams.get(key))return false;
      }
      if(link.hash&&link.hash!==source?.hash)return false;
    }catch{return false;}
  }
  const target=identify?.(platform,url);if(target?.id===postId)return true;
  try {
    const value=new URL(url);
    return platform==='x'&&value.protocol==='https:'&&!value.username&&!value.password&&
      ['x.com','twitter.com','www.x.com','www.twitter.com','mobile.twitter.com'].includes(value.hostname)&&
      value.pathname.match(/^\/i\/web\/status\/(\d+)\/?$/)?.[1]===postId;
  }catch{return false;}
}
function cleanCaption(text,{redundantUrls=[],originalUrl,platform,postId,identify}={}) {
  const known=new Set(redundantUrls);
  const samePost=url=>{
    try {
      const current=new URL(url),source=originalUrl?new URL(originalUrl):null;
      if(source){if(platform!=='youtube'){current.hash='';source.hash='';}if(current.href===source.href)return true;}
      return samePostUrl(platform,url,postId,identify,originalUrl);
    }catch{return false;}
  };
  return String(text||'').replace(/(<)?(https?:\/\/[^\s<>\p{Extended_Pictographic}]+)(>)?/gu,(match,_open,raw)=>{
    const url=raw.replace(/[.,!?;:]+$/,'');
    return known.has(url)||samePost(url)?raw.slice(url.length):match;
  }).replace(/[ \t]+$/gm,'').replace(/[ \t]{2,}/g,' ').replace(/\n{3,}/g,'\n\n').trim();
}

// Called only after the existing exact-post validator accepts this root record.
// Keep only caption URLs proven redundant, not entire extractor payloads/signed media URLs.
function projectDisplayMetadata(record,target,method,text,identify) {
  try{return projectRecordDisplay(record,target,method,text,identify);}catch{return null;}
}
function projectRecordDisplay(record,target,method,text,identify) {
  const platform=target.platform;
  const candidates=[record.uploader_id,record.username,record.author?.username,record.author?.screen_name,
    record.author?.uniqueId,record.user?.username,record.owner?.username,record.channel_handle,
    ...(platform==='x'&&method==='gallery-dl'?[record.author?.name]:[]),
    ...(platform==='tiktok'&&method==='gallery-dl'&&typeof record.user==='string'?[record.user]:[])];
  let handle=candidates.map(value=>username(platform,value)).find(Boolean)||null;
  if(!handle)handle=[record.uploader_url,record.author_url,record.channel_url].map(value=>profileUsername(platform,value)).find(Boolean)||null;
  if(!handle&&platform==='threads'&&method==='verified-browser-caption'){
    try {handle=username(platform,new URL(record.webpage_url).pathname.match(/^\/@([^/]+)\/post\//)?.[1]);}catch{}
  }
  const attachments=new Set();
  const add=value=>{if(typeof value==='string'&&value.length<=2048)attachments.add(value);};
  for(const value of [record.thumbnail,record.media_url,record.media_url_https])add(value);
  for(const list of [record.formats,record.requested_formats,record.thumbnails,record.media?.photos,record.media?.videos,record.media?.all]){
    if(Array.isArray(list))for(const item of list.slice(0,128))add(item?.url);
  }
  if(method==='gallery-dl')add(record.url);
  const shortMedia=new Set(),expansions=new Map();
  for(const list of [record.entities?.media,record.extended_entities?.media]){
    if(Array.isArray(list))for(const item of list.slice(0,128)){
      if(typeof item?.url==='string')shortMedia.add(item.url);
      add(item?.media_url_https);add(item?.media_url);
    }
  }
  for(const list of [record.entities?.urls,record.raw_text?.facets]){
    if(Array.isArray(list))for(const item of list.slice(0,128)){
      const short=item?.url||item?.original,expanded=item?.unwound_url||item?.expanded_url||item?.replacement;
      if(typeof short==='string'&&typeof expanded==='string')expansions.set(short,expanded);
    }
  }
  const redundantUrls=urlTokens(text).filter(url=>{
    const expanded=expansions.get(url);
    return shortMedia.has(url)||attachments.has(url)||Boolean(expanded&&attachments.has(expanded))||samePostUrl(target.platform,expanded||url,target.id,identify,target.url);
  }).slice(0,64);
  return {username:handle,redundantUrls};
}
function creatorLine(creator,handle,platform) {
  const value=username(platform,handle)||String(creator||'').trim().replace(/^@+/,'');
  const visible=value.length>256?fit(value,255)+'…':value;
  return value&&!/^unknown creator$/i.test(value)?`**${safeText('@'+visible)}**`:'';
}
function secondaryLine(dateText,sharedBy) {
  return [dateText,sharedBy?`Shared by ${sharedBy}`:null].filter(Boolean).join(' · ');
}
function mergeDisplayMetadata(primary,fallback) {
  return {username:primary?.username||fallback?.username||null,
    redundantUrls:[...new Set([...(primary?.redundantUrls||[]),...(fallback?.redundantUrls||[])])].slice(0,64)};
}
// Remove a standalone trailing hashtag block or a trailing group of 2+ tags.
// A single inline hashtag can be part of a sentence and is deliberately retained.
function stripTrailingHashtags(text) {
  const value=String(text||'');
  const suffix=value.match(/(?:^|\s)([#＃][\p{L}\p{M}\p{N}_]+(?:\s+[#＃][\p{L}\p{M}\p{N}_]+)*)\s*$/u);
  if(!suffix)return value;
  const prefix=value.slice(0,suffix.index);
  const tags=suffix[1].match(/[#＃][\p{L}\p{M}\p{N}_]+/gu);
  if(tags.length===1&&prefix.trim()&&!/\n[ \t]*$/.test(prefix+suffix[0].slice(0,1)))return value;
  return prefix.trimEnd();
}
function captionSection(evidence,text,limit,context={},verbatim=false) {
  const clean=stripTrailingHashtags(cleanCaption(text,context));if(!clean)return '';
  const heading=`${DIVIDER}\n${CAPTION_LABEL}\n\n`;
  let body,excerpt=evidence.excerpt,kind=evidence.kind;
  if(verbatim)body=safeText(clean);
  else {
    const rendered=present(evidence,clean,Math.max(100,limit-heading.length-60));
    const match=rendered.match(/^(Original post:|Excerpt from original post[^\n]*:)\n/);
    excerpt ||= Boolean(match?.[1].startsWith('Excerpt'));
    body=match?rendered.slice(match[0].length):rendered;
  }
  let annotation=excerpt?`*${kind==='title'?'Title excerpt':'Excerpt'} · more at source*\n\n`:'';
  if(heading.length+annotation.length+body.length>limit){
    annotation='*Excerpt · more at source*\n\n';
    body=fit(body,Math.max(0,limit-heading.length-annotation.length-1)).replace(/\\$/,'')+'…';
  }
  return heading+annotation+body;
}
module.exports={DIVIDER,CAPTION_LABEL,username,cleanCaption,stripTrailingHashtags,projectDisplayMetadata,creatorLine,secondaryLine,captionSection,mergeDisplayMetadata};
