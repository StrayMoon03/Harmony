// Read-only original-source timing evidence. No translation, storage or publication.
const MAX_TEXT = 60000;
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const MONTH = MONTHS.map(m => m + '|' + m.slice(0,3)).join('|');
const DATE = () => new RegExp(`(?<!\\d)(?:(\\d{4})\\s*[-/.]\\s*(\\d{1,2})\\s*[-/.]\\s*(\\d{1,2})(?!\\d)|(?:(\\d{4})[年년]\\s*)?(\\d{1,2})[月월]\\s*(\\d{1,2})[日일]|\\b(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b|\\b(\\d{1,2})\\s+(${MONTH})\\.?(?:,?\\s+(\\d{4}))?\\b|(?<![\\d/])(\\d{1,2})/(\\d{1,2})(?![\\d/]))`, 'gi');
const PUBLICATION = /\b(?:published|publication|posted|announcement date|announced on|was announced)\b|掲載日|投稿日|公開日|発表日|게시일|발표일/i;
const UNCERTAIN = /\b(?:tentative|preliminary|provisional|unconfirmed|tbc|tbd|postponed|subject to change|not on|not scheduled for|no longer scheduled|previous|prior|earlier|historical)\b|last year|日程未定|開催未定|延期|仮日程|昨年|날짜 미정|연기|이전|지난/i;
const FUTURE_UNKNOWN = /\b(?:additional|future|new|rescheduled|another)\s+(?:event\s+)?(?:dates?|events?|broadcasts?)\b.{0,65}\b(?:pending|unknown|soon|later|to be announced|will be announced|to follow|coming soon)\b|\b(?:event|broadcast|appearance|livestream)\s+dates?\s*:?\s*(?:tba|tbd|not announced)|日程は後日|新たな日程|추후 일정/i;
const CLOSE = /\b(?:deadline|closes?|ends?|expired|until|through|due|by|before)\b|締切|締め切り|期限|受付終了|販売終了|まで|마감|까지/i;
const OPEN = /\b(?:opens?|starts?|begins?)\b|on sale|開始|から|시작|부터/i;
const RANGE = /^\s*(?:[-–—~〜～]|to|through|until|から|부터)\s*$/i;
const day = (y,m,d) => `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
function validDate(d) { return /^\d{4}-\d{2}-\d{2}$/.test(d || '') && Number.isFinite(Date.parse(d+'T00:00:00Z')) && new Date(d+'T00:00:00Z').toISOString().slice(0,10) === d; }
function metadata(source) { try { return typeof source.metadata === 'string' ? JSON.parse(source.metadata) : source.metadata || {}; } catch { return {}; } }
function meaning(text) {
  text=text.replace(/SKZ[ -]REPLAY/gi,'SKZ release series');
  // Transactions outrank incidental event/product names. They never become event starts.
  const transaction = [
    [/tickets?|ticketing|チケット|티켓|예매/i,'Ticket sales'],
    [/\bapplications?|\bapply\b|応募|申込|申し込み|受付|신청|응모/i,'Application'],
    [/registrations?|fan.?club.{0,12}join|登録|등록|접수/i,'Registration'],
    [/pre[- ]?orders?|予約販売|예약\s*판매/i,'Preorder'],
    [/\borders?\b|注文|주문/i,'Order'],
    [/reservations?|予約|예약/i,'Reservation'],
  ].filter(([re])=>re.test(text)).map(([,label])=>label);
  const baseTransaction = transaction.includes('Ticket sales') ? 'Ticket sales' : transaction.includes('Application') ? 'Application' : transaction[0];
  let base = baseTransaction;
  if (!base) {
    if (/replay|rebroadcast|アーカイブ|再放送|다시\s*보기|재방송/i.test(text)) base='Replay';
    else if (/(?:listening|watch)[- ]*part(?:y|ies)|リスニング.?パーティ|리스닝.?파티/i.test(text)) base='Listening party';
    else if (/livestream|live[- ]?stream|生配信|ライブ配信|라이브|생방송/i.test(text)) base='Livestream';
    else if (/winner|results|当選|당첨/i.test(text)) base='Results';
    else if (/broadcast|television|放送|방송/i.test(text)) base='Broadcast';
    else if (/appearance|出演|출연/i.test(text)) base='Appearance';
    else if (/premiere|プレミア公開|動画公開|프리미어|영상\s*공개/i.test(text)) base='Premiere';
    else if (/release(?: date|s|d)?|発売|リリース|발매/i.test(text)) base='Release';
    else if (/\b(?:events?|concerts?|fan meetings?|fan events?)\b(?:\s*[:：]|\s+dates?\b|.{0,30}\b(?:on|held|takes place|scheduled)\b)|開催|公演|日程|イベント|world tour|공연|팬미팅|행사|일정/i.test(text)) base='Event';
    else if (/deadline|締切|期限|마감/i.test(text)) base='Deadline';
  }
  if (!base && /^(?:Event|Concert|Fan meeting)s?\s*[:：]?$/i.test(text.trim())) base='Event';
  if (!base) return null;
  const closing=CLOSE.test(text), opening=OPEN.test(text);
  return { base, transactional:!!baseTransaction, closing, opening,
    label: closing ? base==='Deadline' ? base : base+' deadline' : baseTransaction && opening ? base+' opens' : base };
}
function dateTokens(text) {
  const tokens=[...text.matchAll(DATE())].map(m=>{
    const year=m[1]||m[4]||m[9]||m[12];
    const month=m[1]?m[2]:m[5]?m[5]:m[7]?MONTHS.findIndex(x=>x.startsWith(m[7].toLowerCase()))+1:m[11]?MONTHS.findIndex(x=>x.startsWith(m[11].toLowerCase()))+1:m[13];
    const date=m[1]?m[3]:m[5]?m[6]:m[7]?m[8]:m[11]?m[10]:m[14];
    return {year:year?Number(year):null,month:Number(month),day:Number(date),index:m.index,end:m.index+m[0].length,
      ambiguousNumeric:!!m[13] && Number(m[14])<=12 && !/MM\/DD/i.test(text)};
  });
  // Abbreviated final endpoint only in an explicitly separated range.
  for (let i=0;i<tokens.length;i++) {
    const t=tokens[i],tail=text.slice(t.end,tokens[i+1]?.index);
    const m=/^\s*(?:[-–—~〜～]|to|through|until|から|부터)\s*(\d{1,2})(?:日|일|\b)(?!\s*[:月월])/i.exec(tail);
    if(m) { tokens.splice(++i,0,{year:t.year,month:t.month,day:Number(m[1]),index:t.end+m[0].indexOf(m[1]),end:t.end+m[0].length}); }
  }
  return tokens;
}
const WEEKDAY=/^\s*(?:[(（]([^()（）]+)[)）]|\b(Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)\b)/i;
function weekdayValid(t,text) {
  const m=WEEKDAY.exec(text.slice(t.end)); if(!m||!t.date)return true;
  const value=(m[1]||m[2]).toLowerCase().replace(/曜日|요일/g,'');
  const names=[['sun','sunday','日','일'],['mon','monday','月','월'],['tue','tuesday','火','화'],['wed','wednesday','水','수'],['thu','thursday','木','목'],['fri','friday','金','금'],['sat','saturday','土','토']];
  const expected=names.findIndex(n=>n.includes(value)); return expected<0||new Date(t.date+'T00:00:00Z').getUTCDay()===expected;
}
function resolveDates(tokens,source,window) {
  const explicit=[...new Set(tokens.map(t=>t.year).filter(Boolean))];
  if(window&&tokens[0].month<=tokens[1].month&&explicit.length===1)tokens.forEach(t=>t.year||=explicit[0]);
  const pub=String(source.published_at||source.publishedAt||'').slice(0,10);
  const rollover=window&&tokens[0].month>tokens[1].month&&tokens.some(t=>!t.year);
  for(const t of tokens) {
    if(!t.year&&!rollover&&source.authority==='official'&&validDate(pub)) {
      const candidate=day(Number(pub.slice(0,4)),t.month,t.day);
      const delta=Math.abs(Date.parse(candidate)-Date.parse(pub))/86400000;
      // Nearby same-year context only. Do not choose an adjacent year at rollover.
      if(validDate(candidate)&&delta<=45)t.year=Number(pub.slice(0,4));
    }
    const d=t.year?day(t.year,t.month,t.day):null;t.date=!t.ambiguousNumeric&&validDate(d)?d:null;
  }
}
function stripClock(text) { return text.replace(/[(（](?:[A-Za-z]+|[月火水木金土日월화수목금토일])(?:曜日|요일)?[)）]/g,'')
  .replace(/\b(?:at\s*)?\d{1,2}:\d{2}\s*(?:AM|PM)?\s*(?:JST|KST|UTC)?/gi,'').replace(/(?:오전|오후|午前|午後)?\s*\d{1,2}[시時]\s*(?:\d{1,2}[분分])?/g,''); }
function parseClock(text) {
  let clean=text.replace(/^\.\s*/,'').replace(WEEKDAY,'').trim();
  clean=clean.replace(/^T(?=\d)/,'');
  const m=/^(?:at\s*|[（(]\s*)?(?:(오전|오후|午前|午後)\s*)?(\d{1,2})(?::(\d{2})|[시時]\s*(?:(\d{1,2})[분分])?|(?=\s*(?:AM|PM)\b))(?:\s*(AM|PM))?/i.exec(clean);
  if(!m)return {time:null,length:0};
  let hour=Number(m[2]),minute=Number(m[3]||m[4]||0),meridiem=m[1]||m[5];
  if(meridiem&&((hour<1&&!(/^am$/i.test(meridiem)&&hour===0))||hour>12))return {invalid:true};
  if(meridiem)hour=hour%12+(/pm|오후|午後/i.test(meridiem)?12:0);
  if(hour>=24&&hour<=29&&minute<=59&&!meridiem)return {time:String(hour-24).padStart(2,'0')+':'+String(minute).padStart(2,'0'),dayOffset:1,extended:hour!==24||minute!==0,length:m[0].length,rest:clean.slice(m[0].length)};
  if(hour>23||minute>59)return {invalid:true};
  return {time:String(hour).padStart(2,'0')+':'+String(minute).padStart(2,'0'),length:m[0].length,rest:clean.slice(m[0].length)};
}
function zoneFor(text) {
  const iso=/^(?::00(Z|[+-]\d{2}:?\d{2})|Z$)(?!\d)/i.exec(text.trim());
  if(iso) {
    if(!iso[1]||iso[1].toUpperCase()==='Z')return 'UTC';
    const value=iso[1].includes(':')?iso[1]:iso[1].slice(0,3)+':'+iso[1].slice(3);
    const [h,min]=value.slice(1).split(':').map(Number);
    return h<=14&&min<60&&!(h===14&&min)?value:null;
  }
  const zones=[];let m;
  const re=/\b(?:UTC|GMT)\s*([+-])(\d{1,2})(?::?(\d{2}))?|\b(JST|KST|UTC|GMT|EST|EDT|ET|PST|PDT|PT)\b|日本時間|韓国時間|한국\s*시간|日本標準時|대한민국\s*표준시|\b(?:Asia|America|Europe|Australia)\/[A-Za-z_]+(?:\/[A-Za-z_]+)?\b/gi;
  for(m of text.matchAll(re)) {
    if(m[1]) {const h=Number(m[2]),min=Number(m[3]||0);if(h>14||min>59||(h===14&&min))return null;zones.push(m[1]+String(h).padStart(2,'0')+':'+String(min).padStart(2,'0'));}
    else if(m[4])zones.push(({JST:'Asia/Tokyo',KST:'Asia/Seoul',UTC:'UTC',GMT:'UTC',EST:'-05:00',EDT:'-04:00',ET:'America/New_York',PST:'-08:00',PDT:'-07:00',PT:'America/Los_Angeles'})[m[4].toUpperCase()]);
    else zones.push(/日本/.test(m[0])?'Asia/Tokyo':/韓国|한국|대한민국/.test(m[0])?'Asia/Seoul':m[0]);
  }
  const unique=[...new Set(zones)];return unique.length===1?unique[0]:null;
}
function instantFor(date,time,timezone) {
  if(!validDate(date)||!/^\d{2}:\d{2}$/.test(time||'')||!timezone)return null;
  const wanted=date+'T'+time, naive=Date.parse(wanted+':00Z');
  if(/^[+-]\d{2}:\d{2}$/.test(timezone)) {const [h,m]=timezone.slice(1).split(':').map(Number);return new Date(naive-(timezone[0]==='-'?-1:1)*(h*60+m)*60000).toISOString();}
  try {
    const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const parts=ms=>Object.fromEntries(fmt.formatToParts(new Date(ms)).map(p=>[p.type,p.value]));
    const offsets=new Set([-36,0,36].map(hours=>{const ms=naive+hours*3600000,p=parts(ms);return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`)-ms;}));
    const matches=[...offsets].map(offset=>naive-offset).filter(ms=>{const p=parts(ms);return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`===wanted;});
    // DST gap/fold is not one confirmed instant. Leave it for owner verification.
    return matches.length===1?new Date(matches[0]).toISOString():null;
  }catch{return null;}
}
function easternFor(date,time,timezone) {
  const instant=instantFor(date,time,timezone);if(!instant)return null;
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZoneName:'short'}).formatToParts(new Date(instant)).map(p=>[p.type,p.value]));
  return {date:`${p.year}-${p.month}-${p.day}`,time:`${p.hour}:${p.minute}`,zone:p.timeZoneName,instant};
}
function isEventStart(entry) {
  return entry.kind === 'event' || (entry.kind === 'window' && entry.endDate === entry.date &&
    ['Event', 'Broadcast', 'Livestream', 'Appearance', 'Premiere', 'Listening party'].includes(entry.subject));
}
// A repeated generic Event label is not a second candidate for the exact same
// start/window. Preserve distinct purposes and all contradictory timing. Within
// compatible descriptions, prefer the specific label and retain both excerpts.
function deduplicateTiming(entries) {
  const buckets = new Map();
  for (const entry of entries) {
    const key = JSON.stringify([entry.date, entry.time, entry.timezone, entry.kind,
      entry.endDate, entry.endTime, entry.endTimezone]);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(entry);
  }
  return [...buckets.values()].flatMap(bucket => {
    const subjects = [...new Set(bucket.map(e => e.subject))];
    const specific = subjects.filter(subject => subject !== 'Event');
    const activity = new Set(['Event', 'Broadcast', 'Livestream', 'Appearance', 'Premiere', 'Listening party']);
    const compatible = bucket.every(isEventStart) && subjects.every(s => activity.has(s)) &&
      (specific.length <= 1 || specific.every(s => ['Broadcast', 'Livestream'].includes(s)));
    const groups = compatible ? [bucket] : subjects.map(subject => bucket.filter(e => e.subject === subject));
    return groups.map(group => {
      const preferred = group.find(e => e.subject === 'Livestream') ||
        group.find(e => e.subject !== 'Event') || group[0];
      return { ...preferred, rescheduled: group.some(e => e.rescheduled),
        evidence: [...new Set(group.map(e => e.evidence))].join('\n') };
    });
  });
}
function extractSourceTiming(source={}) {
  const meta=metadata(source),body=typeof meta.timingText==='string'?meta.timingText:String(source.summary||'');
  const title=String(source.title||''),text=title+'\n'+body;
  if(text.length>MAX_TEXT||meta.timingIncomplete)return {entries:[],uncertain:true,incomplete:true,openings:[],closings:[]};
  const entries=[],openings=[],closings=[],unknownDates=[];let uncertain=FUTURE_UNKNOWN.test(text),heading='';
  const titleMeaning=meaning(title);
  let documentZone=meta.sourceTimezone || null;
  // Preserve HTML row boundaries supplied by adapters; do not split decimal dates.
  const lines=text.normalize('NFKC').replace(/https?:\/\/[^\s<>]+/giu,'').split(/[。！？!?;；\n]|\.(?=\s+[A-Za-z]|$)/u);
  for(let line=0;line<lines.length;line++) {
    const clause=lines[line].trim();if(!clause)continue;
    const tokens=dateTokens(clause),direct=meaning(clause);
    if(/(?:all times|すべての時刻|모든 시간)/i.test(clause)) {documentZone=zoneFor(clause);heading='';}
    if(PUBLICATION.test(clause)) {if(tokens.length&&direct)uncertain=true;heading='';continue;}
    if(/\b(?:previous|prior|earlier|historical)\b|last year|昨年|이전|지난/i.test(clause)) {heading='';continue;}
    if(UNCERTAIN.test(clause)) {uncertain=true;heading='';continue;}
    if(!tokens.length) {
      if(direct&&/\d{4}[-/.]\d{1,2}|\btba\b|\btbd\b|未定|미정/i.test(clause))uncertain=true;
      if(direct&&clause.length<=120)heading=clause;
      else if(!/^(?:Date|Time|Time zone|日付|日時|時間|날짜|시간)\b|page|ページ|페이지|presale|선예매/i.test(clause))heading='';
      continue;
    }
    const semantic=direct||meaning(heading)||(titleMeaning&&!titleMeaning.transactional?titleMeaning:null);
    if(!semantic) {resolveDates(tokens,source,false);unknownDates.push(...tokens.map(t=>t.date));continue;}
    if(/\brelease\b.*\band\b.*\bevent\b|\bevent\b.*\band\b.*\brelease\b/i.test(clause)) {uncertain=true;continue;}
    const between=tokens.length===2?stripClock(clause.slice(tokens[0].end,tokens[1].index)):'';
    const window=tokens.length===2&&RANGE.test(between);
    resolveDates(tokens,source,window);
    if(tokens.some(t=>!t.date||!weekdayValid(t,clause))||(window&&tokens[0].date>tokens[1].date)) {uncertain=true;continue;}
    if(tokens.some((t,i)=>/本日|오늘|\btoday\b/i.test(clause.slice(tokens[i-1]?.end||0,t.index)) && t.date!==String(source.published_at||source.publishedAt||'').slice(0,10))) {uncertain=true;continue;}
    // A clause with competing purposes is not resolved using the title's category.
    const localMeanings=tokens.map((t,i)=>{
      const after=clause.slice(t.end,tokens[i+1]?.index).replace(WEEKDAY,'').trim();
      const before=clause.slice(tokens[i-1]?.end||0,t.index);
      return semantic.base !== 'Replay' && (/^(?:に\s*)?(?:発売|リリース|발매)/i.test(after)||/(?:Release(?: date)?|発売日|발매일)\s*[:：]?\s*$/i.test(before)) ? meaning('Release') : semantic;
    });
    if(tokens.length>1&&!window&&semantic.transactional&&/\bevent\s+(?:on|date)|開催日|방송일/i.test(clause)) {uncertain=true;continue;}
    const times=tokens.map((t,i)=>{
      let tail=clause.slice(t.end,tokens[i+1]?.index);
      if(!tail.trim()&&tokens.length===1&&/^\s*(?:Time|時間|시간)\s*[:：]/i.test(lines[line+1]||''))tail=(lines[++line]||'').replace(/^\s*(?:Time|時間|시간)\s*[:：]/i,'');
      if(tokens.length===1 && /^\s*(?:Time zone|Timezone|タイムゾーン|시간대)\s*[:：]/i.test(lines[line+1]||'')) tail+=' '+lines[++line];
      let time=parseClock(tail.replace(/^\s*\|\s*/,''));
      const timezone=zoneFor((time.rest||tail).split(/[,、。]/)[0])||zoneFor(heading)||documentZone;
      if(time.extended && !(timezone==='Asia/Tokyo' && ['Broadcast','Appearance','Replay'].includes(semantic.base)))return {invalid:true};
      // Dual-zone official notation: retain the first zone/time only when its
      // alternate clock confirms the same instant. Never arbitrarily choose.
      const firstZone=zoneFor((time.rest||'').split('|')[0]);
      if(time.time&&firstZone&&/\|/.test(time.rest||'')) {
        const alt=parseClock(time.rest.slice(time.rest.indexOf('|')+1).trim());
        const altZone=zoneFor(alt.rest||'');
        if(alt.time&&altZone) {
          const roll=(d,c)=>c.dayOffset?new Date(Date.parse(d+'T00:00:00Z')+86400000).toISOString().slice(0,10):d;
          const a=instantFor(roll(t.date,time),time.time,firstZone),b=instantFor(roll(t.date,alt),alt.time,altZone);
          if(a&&a===b)return {...time,timezone:firstZone};
          return {invalid:true};
        }
      }
      return {...time,timezone};
    });
    if(window) { const commonZone=zoneFor(clause);if(commonZone) times.forEach(t=>t.timezone||=commonZone); }
    if(times.some(t=>t.invalid)){uncertain=true;continue;}
    const adjusted=/rescheduled|new date|変更後|振替|변경된|변경 후/i.test(clause);
    const cancelled=/\b(?:cancelled|canceled|cancellation)\b|中止|취소/i.test(clause);
    const rolledDate=(d,c)=>c?.dayOffset?new Date(Date.parse(d+'T00:00:00Z')+86400000).toISOString().slice(0,10):d;
    const make=(t,i)=>{ const purpose=window?semantic:localMeanings[i]; return {date:rolledDate(t.date,times[i]),time:times[i].time,timezone:times[i].timezone,label:purpose.label,
      kind:cancelled?'cancelled':purpose.closing?'deadline':purpose.transactional?'opening':purpose.base==='Replay'?'replay':purpose.base==='Results'?'notice':'event',
      subject:purpose.base,rescheduled:adjusted,evidence:clause}; };
    if(semantic.transactional&&!window&&!semantic.closing)openings.push(semantic.base);
    if(semantic.transactional&&(window||semantic.closing))closings.push(semantic.base);
    const sameDayEnd = tokens.length===1 && times[0].time && /^\s*[-–—~〜～]/.test(times[0].rest||'') ? parseClock(times[0].rest.replace(/^\s*[-–—~〜～]\s*/,'')) : null;
    if(sameDayEnd?.extended && !(times[0].timezone==='Asia/Tokyo' && ['Broadcast','Appearance','Replay'].includes(semantic.base))) {uncertain=true;continue;}
    if(sameDayEnd?.invalid || (sameDayEnd?.time && !sameDayEnd.dayOffset && sameDayEnd.time<times[0].time)) {uncertain=true;continue;}
    if(adjusted && window && /\bfrom\b/i.test(clause)) entries.push({...make(tokens[1],1),kind:'event',label:semantic.base+' (rescheduled)'});
    else if(sameDayEnd?.time) {
      entries.push({...make(tokens[0],0),kind:'window',label:semantic.base,endDate:rolledDate(tokens[0].date,sameDayEnd),endTime:sameDayEnd.time,endTimezone:times[0].timezone});
      if(semantic.transactional)closings.push(semantic.base);
    }
    else if(window)entries.push({...make(tokens[0],0),kind:'window',label:semantic.base,endDate:rolledDate(tokens[1].date,times[1]),endTime:times[1].time,endTimezone:times[1].timezone});
    else entries.push(...tokens.map(make));
  }
  if(unknownDates.length) {
    const known=new Set(entries.flatMap(e=>[e.date,e.endDate].filter(Boolean)));
    if(unknownDates.some(d=>!d||!known.has(d))) uncertain=true;
  }
  const unique=deduplicateTiming(entries);
  return {entries:unique,uncertain,incomplete:false,openings,closings};
}
module.exports={extractSourceTiming,instantFor,easternFor,validDate,MAX_TEXT,isEventStart};
