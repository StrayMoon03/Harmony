// Read JSON data only. Never execute a remote script or use upload date as airtime.
function playerData(html){
 const m=/(?:var\s+)?ytInitialPlayerResponse\s*=\s*/.exec(html);if(!m)return null;const start=m.index+m[0].length;if(html[start]!=='{')return null;
 let depth=0,string=false,escape=false;for(let i=start;i<html.length;i++){const c=html[i];if(string){if(escape)escape=false;else if(c==='\\')escape=true;else if(c==='"')string=false;continue;}
  if(c==='"')string=true;else if(c==='{')depth++;else if(c==='}'&&!--depth){try{return JSON.parse(html.slice(start,i+1));}catch{return null;}}
 }return null;
}
function scheduledTiming(html,videoId,channelId){
 const data=playerData(html);if(data?.videoDetails?.videoId!==videoId||data.videoDetails.channelId!==channelId)return null;
 const start=data.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.startTimestamp;
 if(typeof start!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(start)||!Number.isFinite(Date.parse(start)))return null;
 const instant=new Date(start).toISOString();return {originalStart:start,instant,timingText:'Premiere: '+instant.slice(0,10)+' '+instant.slice(11,16)+' UTC'};
}
module.exports={scheduledTiming};
