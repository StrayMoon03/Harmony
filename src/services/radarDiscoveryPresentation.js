// Preliminary display labels only. Never changes calendar eligibility or stored classification.
const NAMES={'jype-notice':'JYPE Notice','sony-info':'Sony Music Japan','youtube-uploads':'Official Stray Kids YouTube'};
function safeSource(s){
  try{const u=new URL(s.canonical_url);if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||u.href.length>2048)return false;
    return s.provider==='sony-info'&&u.hostname==='www.sonymusic.co.jp'&&/^\/artist\/StrayKids\/info\/\d+\/?$/.test(u.pathname)||
      s.provider==='jype-notice'&&u.hostname==='straykids.jype.com'&&(/^\/notice\/[\w-]+\/?$/.test(u.pathname)||u.pathname==='/Default/NoticeView'&&/^\d+$/.test(u.searchParams.get('AnSeq')||''))||
      s.provider==='youtube-uploads'&&u.hostname==='www.youtube.com'&&u.pathname==='/watch'&&/^[\w-]{11}$/.test(u.searchParams.get('v')||'');
  }catch{return false;}
}
function discoveryLabel(source){
  const text=String(source?.title||'')+'\n'+String(source?.summary||'').slice(0,16000);
  const unconfirmed=/[?？]|\b(?:not|no|unconfirmed|rumou?r|possibly|possible|might|may|could|cancelled|canceled)\b|未定|未確認|中止|미정|취소/i.test(text);
  // Require explicit assertion and official provenance, never the provider/category alone.
  const statement=/(?:will (?:be (?:live[- ]?streamed|streamed live)|live[- ]?stream)|livestream (?:is )?confirmed|(?:生配信|生中継)(?:が)?(?:決定|を実施)|(?:생중계|라이브 방송).{0,12}(?:확정|진행))/i.exec(text);
  if(source?.authority==='official'&&safeSource(source)&&!unconfirmed&&statement){
    const start=Math.max(0,statement.index-100),end=Math.min(text.length,statement.index+statement[0].length+200);
    return {label:'Confirmed Livestream',status:'Confirmed',confirmationEvidence:text.slice(start,end)};
  }
  if(/\b(?:television|tv|broadcast)\b|テレビ|TV出演|テレビ出演|テレビ放送|방송|TV 출연/i.test(text))return {label:'Possible TV Appearance',status:'Needs Research',confirmationEvidence:''};
  if(/fan[- ]?(?:meet(?:ing)?|event)|ファンミーティング|팬미팅|팬 이벤트/i.test(text))return {label:'Possible Fan Event',status:'Needs Research',confirmationEvidence:''};
  return {label:'New Announcement',status:'Unclassified',confirmationEvidence:''};
}
function announcement(source){
  if(!source||source.active===0||source.authority!=='official'||!safeSource(source))throw Error('discovery_source_not_supported');
  const {label,confirmationEvidence}=discoveryLabel(source);
  const result={title:source.title,sourceName:NAMES[source.provider],url:source.canonical_url,provider:source.provider,itemId:String(source.item_id),contentHash:source.content_hash,
    summary:String(source.summary||'').slice(0,16000),summaryTruncated:String(source.summary||'').length>16000,label,confirmationEvidence};
  if(typeof result.title!=='string'||!result.title.trim()||result.title.length>6000||result.summary.length>16000||result.itemId.length>256)throw Error('discovery_evidence_exceeds_limit');
  return result;
}
module.exports={discoveryLabel,announcement,safeSource};
