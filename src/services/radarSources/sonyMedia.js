// Endpoint/fields verified in Sony's own public media-index JavaScript.
const {createHash}=require('node:crypto');
const {plainText,timingContent,contentLinks,requestText,workBudget}=require('./common');
const URL='https://www.sonymusic.co.jp/artist/StrayKids/media/';
const endpoint=(offset=0)=>'https://www.sonymusic.co.jp/json/v2/artist/StrayKids/media/start/'+offset+'/count/20/callback/callback';
function parseMedia(raw){
 const m=/^\s*callback\(([\s\S]*)\);?\s*$/.exec(raw);if(!m)throw Error('sony_media_wrapper_changed');
 const p=JSON.parse(m[1]);if(!Number.isSafeInteger(p.total_count)||!p.items||!['tv','radio','web','magazine'].every(k=>Array.isArray(p.items[k])))throw Error('sony_media_shape_changed');
 const rows=Object.entries(p.items).flatMap(([category,v])=>v.map(row=>({...row,category})));
 const items=rows.map(row=>{
  const date=String(row.date||'').replaceAll('.','-');if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!row.media)throw Error('sony_media_record_invalid');
  const publisher=plainText(row.media),program=plainText(row.program||''),note=String(row.note||'');
  // No upstream occurrence ID: never fuzzy-merge a changed date into an old airing.
  const id=createHash('sha256').update(JSON.stringify([row.category,publisher,program,date])).digest('hex');
  const label=['tv','radio'].includes(row.category)?'Broadcast':row.category==='magazine'?'Release':null;
  const structured=label?`${label}: ${date}${row.startTime?' '+String(row.startTime).trim():''}${row.endTime?'–'+String(row.endTime).trim():''} JST`:'';
  const text=timingContent(note);
  return {id,url:URL+'?radarRecord='+id,aliases:[],title:'Stray Kids · '+(program||publisher),summary:plainText(note),publishedAt:null,
   metadata:{timingText:[structured,text.timingText].filter(Boolean).join('\n'),timingIncomplete:text.timingIncomplete,sourceTimezone:'Asia/Tokyo',sourceCategory:label||row.category,publisher,programme:program,sourceDate:date,links:contentLinks(note,URL),originalRecord:row,identityBasis:'publisher/programme/source-date; changed dates require owner association'}};
 });return {items,total:p.total_count};
}
async function fetchItems({source,fetchImpl,budget=workBudget()}){
 const state=source.traversal_state?JSON.parse(source.traversal_state):{offset:0},items=[];let complete=false;
 try{
  if(state.offset&&budget.remaining>2)items.push(...parseMedia((await requestText(endpoint(),{fetchImpl,budget})).text).items);
  while(!complete){const page=parseMedia((await requestText(endpoint(state.offset),{fetchImpl,budget})).text);items.push(...page.items);state.offset+=page.items.length;complete=!page.items.length||state.offset>=page.total;}
 }catch(e){if(e.message!=='source_budget_exhausted'&&e.name!=='TimeoutError')throw e;}
 return {items:[...new Map(items.map(i=>[i.id,i])).values()],continuation:complete?null:JSON.stringify(state),limitation:complete?'Sony supplies no occurrence IDs; ambiguous date changes require owner association.':'Sony media backfill continues within the saved request budget; coverage incomplete.'};
}
module.exports={key:'sony-media',endpoint,parseMedia,fetchItems};
