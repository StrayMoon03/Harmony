const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const run = promisify(execFile);
const { projectDisplayMetadata } = require('./socialPostAttribution');
const { extractXId } = require('../modules/media/x');
const { extractInstagramId } = require('../modules/media/instagram');
const { extractThreadsId } = require('../modules/media/threads');
const { extractTikTokId } = require('../modules/media/tiktok');
const { extractFacebookId } = require('../modules/media/facebook');
const { extractYouTubeId } = require('../modules/media/youtube');
const extractors = { x: extractXId, instagram: extractInstagramId, threads: extractThreadsId,
  tiktok: extractTikTokId, facebook: extractFacebookId, youtube: extractYouTubeId };
const hosts = { x: ['x.com','twitter.com'], instagram: ['instagram.com'], threads: ['threads.net','threads.com'],
  tiktok: ['tiktok.com'], facebook: ['facebook.com','fb.watch'], youtube: ['youtube.com','youtu.be'] };
const routes={x:/^\/[^/]+\/status\/\d+(?:\/(?:photo|video)\/\d+)?\/?$/i,
  instagram:/^\/(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+\/?$/i,
  threads:/^\/(?:@[^/]+\/post|t)\/[A-Za-z0-9_-]+\/?$/i,
  tiktok:/^\/@[^/]+\/(?:video|photo)\/\d+\/?$/i};

function identity(platform, value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !hosts[platform]?.some(host => url.hostname === host || ['www','m','mobile'].some(p => url.hostname === `${p}.${host}`))) return null;
    if(routes[platform]&&!routes[platform].test(url.pathname))return null;
    if ((platform === 'facebook' && /\/share\//.test(url.pathname)) || url.hostname === 'fb.watch') return null;
    const id = extractors[platform]?.(url.href);
    if(platform==='threads'&&/^\/share\//.test(url.pathname))return null;
    return id ? { platform, id, url: url.href } : null;
  } catch { return null; }
}

function requestIdentity(platform,value) {
  const exact=identity(platform,value);if(exact)return exact;
  try {
    const url=new URL(value);
    if(url.protocol!=='https:'||url.username||url.password||url.port)return null;
    if((platform==='facebook'&&((['facebook.com','www.facebook.com','m.facebook.com'].includes(url.hostname)&&/^\/share\/(?:[vrp]\/)?[A-Za-z0-9_-]+\/?$/.test(url.pathname))||url.hostname==='fb.watch'))||
      (platform==='threads'&&['threads.com','threads.net','www.threads.com','www.threads.net'].includes(url.hostname)&&/^\/share\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)))return {platform,id:null,url:url.href,alias:true};
  }catch{}
  return null;
}

// Read only a record's OWN caption, never recurse into quotes, replies or recommendations.
function evidenceFrom(record, target, method, {displayOnly=false}={}) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  if(target.alias) {
    // The existing extractor followed the submitted alias. Require its own canonical
    // post URL; an alias token is never confused with a native post ID.
    if(record.original_url) {
      try {if(new URL(record.original_url).href!==target.url)return null;}catch{return null;}
    }
    const canonical=[record.webpage_url,record.permalink,record.post_url].map(url=>identity(target.platform,url)).find(Boolean);
    if(!canonical)return null;
    return evidenceFrom(record,canonical,method,{displayOnly});
  }
  const urls = [record.webpage_url, record.permalink, record.post_url, record.tweet_url, record.url]
    .map(value => identity(target.platform, value)).filter(Boolean);
  if (urls.some(value => value.id !== target.id)) return null;
  const ids = (target.platform === 'instagram' || target.platform === 'threads'
    ? [record.shortcode, record.post_shortcode, record.code, record.display_id]
    : [target.platform === 'x' ? record.tweet_id ?? record.rest_id ?? record.id :
      target.platform === 'facebook' ? record.post_id ?? record.video_id ?? record.id : record.id ?? record.video_id])
    .filter(value => value !== undefined && value !== null).map(String);
  if (ids.length && ids.some(id => id !== target.id)) return null;
  if (!urls.some(value => value.id === target.id) && !ids.includes(target.id)) return null;
  if(displayOnly)return projectDisplayMetadata(record,target,method,[record.full_text,record.raw_text?.text,
    record.caption?.text,record.caption,record.desc,record.content,record.text,record.description]
    .filter(value=>typeof value==='string').join('\n').slice(0,12000),identity);
  let text = [record.full_text, target.platform==='x'?record.raw_text?.text:null,
    typeof record.caption === 'object' ? record.caption?.text : record.caption,
    target.platform==='tiktok'?record.desc:null, record.content, record.text, record.description]
    .find(value => typeof value === 'string' && value.trim());
  const titleOnly=!text&&target.platform==='youtube'&&typeof record.title==='string';
  if(titleOnly)text=record.title;
  if (!text || /^(?:video|photo|reel|post|watch|instagram|tiktok|facebook|youtube|threads|x)(?:\s+(?:by|on)\s+@?\S+)?[.!]?$/i.test(text.trim())) return null;
  if(/^(?:sign in|log in|discover videos|watch (?:this|more)|see (?:photos|videos)|join (?:facebook|instagram)|explore (?:photos|videos))/i.test(text.trim()))return null;
  let preview=false;
  if(/^\s*[\d,.KMB]+\s+likes?\b.*\bcomments?\b/i.test(text)) {
    const caption=text.match(/:\s*["“]([\s\S]+)["”]\s*$/);
    if(!caption)return null;
    text=caption[1];preview=true;
  }
  // A title is not a substitute for a caption. HTML previews are not accepted.
  text = text.replace(/\r\n?/g, '\n').trim();
  if (/<(?:html|script|body)\b/i.test(text)) return null;
  const cut = text.length > 12000;
  const excerpt = titleOnly || preview || cut || record.truncated === true || record.is_truncated === true || /(?:…|\.\.\.)\s*$/.test(text);
  if (cut) text = text.slice(0,11900).replace(/[\uD800-\uDBFF]$/,'');
  const timestamp = Number(record.timestamp || record.created_timestamp || record.taken_at);
  const instant=new Date(timestamp > 1e12 ? timestamp : timestamp * 1000);
  const publishedAt = timestamp > 0 && Number.isFinite(instant.getTime()) ? instant.toISOString() :
    typeof record.created_at === 'string' && Number.isFinite(Date.parse(record.created_at)) ? new Date(record.created_at).toISOString() : null;
  return { platform: target.platform, postId: target.id, text, excerpt, kind:titleOnly?'title':'caption', method, publishedAt,
    display:projectDisplayMetadata(record,target,method,text,identity) };
}

function displayFromSource(platform,url,metadata) {
  try {const target=requestIdentity(String(platform).toLowerCase(),url);return target?evidenceFrom(metadata?._raw||metadata,target,'primary-metadata',{displayOnly:true}):null;}catch{return null;}
}

function galleryEvidence(data, target) {
  const found = [];
  let visited = 0;
  function walk(value, depth = 0) {
    if (++visited > 3000 || depth > 10 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) { for (const child of value) walk(child, depth + 1); return; }
    const evidence = evidenceFrom(value, target, 'gallery-dl');
    if (evidence) found.push(evidence);
    // Once a metadata object is encountered, its nested quotes/replies are never candidates.
    if (Object.keys(value).some(key => ['description','content','full_text','caption','text'].includes(key))) return;
    for (const child of Object.values(value)) walk(child, depth + 1);
  }
  walk(data);
  if (!found.length || new Set(found.map(row => row.text)).size !== 1) return null;
  return found[0];
}

async function cookiePath(platform) {
  const file = process.env[`${platform.toUpperCase()}_COOKIES`] ||
    path.resolve(__dirname, `../${platform}-cookies.txt`);
  try { const stat=await fs.stat(file);return stat.isFile()&&stat.size<=1048576?file:null; } catch { return null; }
}

async function metadataJob(platform,work) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'harmony-social-metadata-'));
  try {
    await fs.chmod(root,0o700);
    const source=await cookiePath(platform);
    let cookie=null;
    if(source) {cookie=path.join(root,'session.txt');await fs.copyFile(source,cookie);await fs.chmod(cookie,0o600);}
    return await work({cookie,cache:path.join(root,'extractor-cache.sqlite')});
  }finally{await fs.rm(root,{recursive:true,force:true}).catch(()=>{});}
}

// Existing tools/services only, metadata-only, no browser replay or media download.
function fallbackMethods(target, { exec = run, fetchImpl = globalThis.fetch } = {}) {
  const opts = signal => ({ signal, timeout: 1400, killSignal: 'SIGKILL', maxBuffer: 512 * 1024, windowsHide: true });
  const methods = [];
  if (target.platform === 'x') methods.push(async function fxTwitter(signal) {
    const response = await fetchImpl(`https://api.fxtwitter.com/status/${target.id}`, {
      signal, redirect: 'error', headers:{'User-Agent':'Harmony-media-fallback'},
    });
    if (!response.ok) throw Error('fallback_http');
    let size = 0; const chunks=[];
    for await (const chunk of response.body) { size += chunk.byteLength; if (size > 262144) throw Error('fallback_size'); chunks.push(chunk); }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return data.code === 200 ? evidenceFrom(data.tweet, target, 'fxtwitter') : null;
  });
  if (!['youtube','threads'].includes(target.platform)) methods.push(async function galleryMetadata(signal) {
    return metadataJob(target.platform,async({cookie,cache})=>{
      const args = ['--config-ignore','--no-input','--no-download','--no-postprocessors','--retries','0','--http-timeout','1',
        '--cache-file',cache,'-o','cookies-update=false','-j', ...(cookie ? ['--cookies', cookie] : []), '--', target.url];
      const { stdout } = await exec(process.env.GALLERYDL_PATH || 'gallery-dl', args, opts(signal));
      return galleryEvidence(JSON.parse(stdout), target);
    });
  });
  methods.push(async function ytDlpMetadata(signal) {
    return metadataJob(target.platform,async({cookie})=>{
      const args = ['--ignore-config','--no-cache-dir','--dump-single-json','--no-playlist','--no-warnings','--skip-download',
        '--socket-timeout','1','--retries','0','--extractor-retries','0', ...(cookie ? ['--cookies', cookie] : []), '--', target.url];
      const { stdout } = await exec(process.env.YTDLP_PATH || 'yt-dlp', args, opts(signal));
      return evidenceFrom(JSON.parse(stdout), target, 'yt-dlp-fallback');
    });
  });
  return methods;
}
module.exports = { identity, requestIdentity, evidenceFrom, galleryEvidence, fallbackMethods, displayFromSource };
