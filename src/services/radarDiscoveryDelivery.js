const crypto=require('node:crypto');
const protocol=require('./visualTrackerProtocol');
const radar=require('../stores/radarStore');
const inbox=require('../stores/trackerWorkspaceStore');
const {primarySource}=require('./radarPresentation');
const {eligibility}=require('./radarInboxEligibility');
const {announcement}=require('./radarDiscoveryPresentation');
const VERSION='radar-discovery/1';
function config(env=process.env){
  if(env.HARMONY_RADAR_DISCOVERY_ENABLED!=='true')return null;
  const c={secret:env.HARMONY_RADAR_DISCOVERY_SECRET,guild:env.HARMONY_RADAR_DISCOVERY_GUILD_ID,url:env.HARMONY_RADAR_DISCOVERY_URL,environment:env.HARMONY_RADAR_DISCOVERY_ENVIRONMENT||'production'};
  if(typeof c.secret!=='string'||c.secret.length<32||!/^\d{17,20}$/.test(c.guild)||!['production','test'].includes(c.environment))throw Error('discovery_configuration_incomplete');
  const u=protocol.endpoint(c.url);if(u.pathname!=='/api/radar/discoveries')throw Error('invalid_discovery_endpoint');
  return c;
}
function validAck(c,ack,state,id){
  if(!ack||ack.discovery_id!==id||ack.revision!==state.revision||ack.envelope_sha256!==protocol.hash(state.raw)||ack.outcome!=='stored'||!/^[a-f0-9]{64}$/.test(ack.signature||''))return false;
  const expected=crypto.createHmac('sha256',c.secret).update(JSON.stringify([VERSION,id,state.revision,ack.envelope_sha256,'stored'])).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected),Buffer.from(ack.signature));
}
const jobs=new Map();
async function exportDiscoveries(guild,{env=process.env,fetchImpl=fetch,now=new Date()}={}){
  const c=config(env);if(!c||c.guild!==guild)return;
  if(jobs.has(guild))return jobs.get(guild);
  const job=(async()=>{
    const cursor='discovery-export-cursor:'+guild,all=radar.listDiscoveries(guild),last=inbox.pollCursor(cursor)?.last;
    const start=(all.findIndex(d=>d.id===last)+1)%Math.max(1,all.length);let attempts=0;
    for(const d of [...all.slice(start),...all.slice(0,start)]){
      const key=`discovery-export:${guild}:${d.id}`,old=inbox.pollCursor(key),sources=radar.supportingSources(d.id);
      if(!eligibility(d,sources,{now}).visible)continue;
      if(old?.nextAttemptAt>now.getTime())continue;
      if(attempts>=5)break;
      let a;try{a=announcement(primarySource(d,sources));}catch{
        inbox.savePollCursor(key,{...old,error:'discovery_source_not_supported',nextAttemptAt:now.getTime()+3600000});continue;
      }
      const sourceHash=protocol.hash(JSON.stringify(a));
      if(old?.delivered&&old.sourceHash===sourceHash)continue;
      attempts++;
      let state=old;
      if(!state||state.sourceHash!==sourceHash){
        const revision=(state?.revision||0)+1;
        state={revision,sourceHash,delivered:false,attempts:0,raw:JSON.stringify({schema_version:VERSION,environment:c.environment,discovery_id:`radar-${guild}-${d.id}`,revision,sourceHash,announcement:a})};
        if(Buffer.byteLength(state.raw)>65536){inbox.savePollCursor(key,{...old,error:'discovery_payload_too_large',nextAttemptAt:now.getTime()+3600000});continue;}
        inbox.savePollCursor(key,state);
      }
      inbox.savePollCursor(cursor,{last:d.id});
      try{
        const ack=await protocol.post(c.url,state.raw,c.secret,fetchImpl);
        if(!validAck(c,ack,state,`radar-${guild}-${d.id}`))throw Error('invalid_discovery_ack');
        inbox.savePollCursor(key,{...state,delivered:true,error:null,nextAttemptAt:0});
      }catch{
        const failures=Math.min(10,(state.attempts||0)+1);
        inbox.savePollCursor(key,{...state,attempts:failures,error:'discovery_delivery_unconfirmed',nextAttemptAt:now.getTime()+Math.min(3600000,60000*2**(failures-1))});
      }
    }
  })();jobs.set(guild,job);try{await job;}finally{jobs.delete(guild);}
}
module.exports={VERSION,config,validAck,exportDiscoveries};
