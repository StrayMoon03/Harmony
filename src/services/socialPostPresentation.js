const EVENT = /\b(?:event|concert|livestream|broadcast|fansign|fanmeeting|performance|appearance|showcase|fan meeting)\b/i;
const PUBLICATION = /\b(?:publication|published|posted|posting date|upload(?:ed)?|announced on|announcement date|album release|release date)\b/i;
const FACT = /\d|https?:|\b(?:time|date|venue|location|tickets?|register|deadline|cancel\w*|postpon\w*|reschedul\w*|free|sold out|address|price|not |except|only|closed|open|bring|must|required|tentative|unconfirmed|subject to change|TBA|TBD)\b/i;
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
function validDate(y,m,d) {
  const iso=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(iso)&&Number.isFinite(Date.parse(iso))&&new Date(iso).toISOString().startsWith(iso)?iso:null;
}
function dateIn(text) {
  text=text.replace(/https?:\/\/[^\s<>]+/g,'');
  const numeric=[...text.matchAll(/\b(\d{4})\s*[-/.年년]\s*(\d{1,2})\s*[-/.月월]\s*(\d{1,2})(?:[日일])?/g)];
  const names=[...text.matchAll(new RegExp(`\\b(${MONTHS.join('|')})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`,'gi'))];
  if(numeric.length+names.length!==1)return null;
  const n=numeric[0];if(n)return validDate(n[1],n[2],n[3]);
  const e=names[0];return validDate(e[3],MONTHS.findIndex(m=>m.toLowerCase()===e[1].toLowerCase())+1,e[2]);
}
function eastern(date,time,zone) {
  const naive=Date.parse(`${date}T${time}:00Z`);
  let instant;
  if(/^[-+]\d{2}:\d{2}$/.test(zone)) {
    const [h,m]=zone.slice(1).split(':').map(Number);if(h>14||m>59)return null;
    instant=naive-(zone[0]==='-'?-1:1)*(h*60+m)*60000;
  } else {
    const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const parts=ms=>Object.fromEntries(fmt.formatToParts(new Date(ms)).map(p=>[p.type,p.value]));
    const offsets=new Set([-36,0,36].map(h=>{const ms=naive+h*3600000,p=parts(ms);return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`)-ms;}));
    const matches=[...offsets].map(offset=>naive-offset).filter(ms=>{const p=parts(ms);return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`===`${date}T${time}`;});
    if(matches.length!==1)return null;instant=matches[0];
  }
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZoneName:'short'}).formatToParts(new Date(instant)).map(p=>[p.type,p.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} ${p.timeZoneName}`;
}
function conversions(text) {
  // URL paths/query strings can contain publication dates and unrelated clocks.
  text=text.replace(/https?:\/\/[^\s<>]+/g,'');
  if(!EVENT.test(text))return [];
  const lines=text.split(/\n|(?<=[.!?])\s+/).filter(s=>!PUBLICATION.test(s));
  const zones={KST:'+09:00',JST:'+09:00',UTC:'+00:00',GMT:'+00:00',EST:'-05:00',EDT:'-04:00',ET:'America/New_York'};
  const result=[];
  for(const line of lines) {
    // Ambiguous, cancelled, tentative or relative timing stays literal only.
    if(/tomorrow|today|yesterday|cancel|postpon|tentative|tbc|tbd|not\s+on|CST|CDT|PST|PDT|album|release|ticket|sale|registration|deadline|\b(?:UTC|GMT)\s*[+-]/i.test(line))continue;
    const date=dateIn(line);if(!date)continue;
    const times=[...line.matchAll(/\b(?:(\d{1,2}):(\d{2})\s*(AM|PM)?|(\d{1,2})\s*(AM|PM))\b/gi)];
    const zoneNames=[...line.matchAll(/\b(KST|JST|UTC|GMT|EST|EDT|ET)\b/gi)].map(m=>m[1].toUpperCase());
    if(times.length!==1||new Set(zoneNames).size!==1)continue;
    const match=times[0],hour=match[1]||match[4],minute=match[2]||'00',ampm=match[3]||match[5];let h=Number(hour);
    if(Number(minute)>59||h>23||(ampm&&(h<1||h>12)))continue;
    if(ampm)h=h%12+(ampm.toUpperCase()==='PM'?12:0);
    const value=eastern(date,`${String(h).padStart(2,'0')}:${minute}`,zones[zoneNames[0]]);
    if(value)result.push(`Eastern: ${value}`);
  }
  return [...new Set(result)];
}
function fit(text,limit) {
  let out='';for(const {segment} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text)) {if(out.length+segment.length>limit)break;out+=segment;}return out;
}
function safeText(text) {
  // Keep literal source links readable/clickable, including @ in social URLs.
  return text.split(/(https?:\/\/[^\s<>]+)/g).map(part=>{
    if(/^https?:\/\//.test(part))return `<${part}>`;
    return part.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'')
      .replace(/@(everyone|here)\b/g,'@\u200b$1').replace(/<@([!&]?\d+)>/g,'<@\u200b$1>')
      .replace(/([\\*_~`|>\[\]])/g,'\\$1');
  }).join('');
}
function present(evidence,english,limit=2800) {
  const blocks=english.split(/\n+/).flatMap(line=>[...new Intl.Segmenter('en',{granularity:'sentence'}).segment(line)].map(s=>s.segment.trim())).filter(Boolean);
  let ordered=blocks;
  if(EVENT.test(english)) {
    const timing=b=>{
      const body=b.replace(/https?:\/\/[^\s<>]+/g,'');
      return !PUBLICATION.test(body)&&(dateIn(body)||/\b\d{1,2}(?::\d{2}|\s*(?:AM|PM))\b/i.test(body));
    };
    ordered=[...blocks.filter(timing),...blocks.filter(b=>!timing(b)&&FACT.test(b)&&!PUBLICATION.test(b)),...blocks.filter(b=>!timing(b)&&(!FACT.test(b)||PUBLICATION.test(b)))];
  }
  let selected=ordered;
  if(english.length>500) {
    // Without a generative model, absence of keywords is NOT proof that a
    // sentence lacks facts. Remove only exact repetition and obvious standalone
    // greeting/hashtag boilerplate; retain all other sentences, even above 500.
    const seen=new Set();
    selected=ordered.filter((block,index)=>{
      if(seen.has(block))return false;seen.add(block);
      return index===0||!(/^(?:hello(?: STAY)?|hi(?: STAY)?|thank you(?: STAY)?|thanks(?: STAY)?)[!.❤️🖤\s]*$/i.test(block)||/^(?:#[\p{L}\p{N}_]+\s*)+$/u.test(block));
    });
  }
  const abbreviated=evidence.excerpt||selected.length<blocks.length;
  const prefix=evidence.kind==='title'?'Excerpt from original post (title):\n':abbreviated?'Excerpt from original post:\n':'Original post:\n';
  const body=[...conversions(english),...selected].join('\n');
  const safe=safeText(body);
  if(prefix.length+safe.length<=limit)return prefix+safe;
  // Embed cap always wins; never present a cut extract as complete information.
  const label='Excerpt from original post (more at source):\n';
  return label+fit(safe,limit-label.length-1).replace(/\\$/,'')+'…';
}
module.exports = { present, conversions, dateIn, eastern, safeText, fit };
