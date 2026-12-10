const {requestText,contentDigest}=require('./common');
const {buildEndpoint,normalizeRecord}=require('../calendarDiscoverySources/strayKidsJypeScheduleAdapter');
async function fetchItems({source,now,fetchImpl,budget}){
 const start=new Date(now),end=new Date(+start+120*86400000);
 const response=await requestText(buildEndpoint(start.toISOString().slice(0,10),end.toISOString().slice(0,10)),{fetchImpl,budget}),p=JSON.parse(response.text);
 const rows=Array.isArray(p)?p:['data','schedules','items','results'].map(k=>p[k]).find(Array.isArray);if(!rows||rows.length>500)throw Error('jype_schedule_shape_changed');
 const items=rows.map(record=>{
  const c=normalizeRecord(record,{retrievedAt:now}).candidate;if(!c)return null;const m=JSON.parse(c.sourceMetadata);
  const local=String(m.scheduledAt||c.proposedEventDate).match(/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?/)?.[0].replace('T',' ');
  const timezone=m.timezone||(m.explicitOffset==='Z'?'UTC':m.explicitOffset?'UTC'+m.explicitOffset:null),label=m.category==='RELEASE'?'Release':m.category==='SHOW'?'Broadcast':'Event';
  const text=`${label}: ${local}${timezone?' '+timezone:''}`;
  return {id:String(record.id),url:c.sourceUrl,title:c.title,summary:text,publishedAt:null,metadata:{timingText:text,sourceCategory:label,location:m.location,links:[],officialSchedule:m,bodyHash:contentDigest(JSON.stringify(record))}};
 }).filter(Boolean);return {items,limitation:`${rows.length-items.length} records lack supported date/time/category; public 120-day window only.`};
}
module.exports={key:'jype-schedule',fetchItems};
