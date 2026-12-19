// Discovery-only exception. Do not change visualTrackerProtocol's HTTPS policy.
const protocol=require('./visualTrackerProtocol');
const PRIVATE_URL='http://youtiful-stay-discoveries.railway.internal:8080/api/radar/discoveries';
const MAX_BYTES=65536;
function endpoint(value){
  if(typeof value!=='string')throw Error('invalid_discovery_endpoint');
  if(value===PRIVATE_URL)return new URL(value);
  // Exact string matching above rejects alternate ports, hosts, paths, encodings,
  // credentials, query/fragment additions and noncanonical URL normalizations.
  const u=protocol.endpoint(value);
  if(u.pathname!=='/api/radar/discoveries')throw Error('invalid_discovery_endpoint');
  return u;
}
async function post(value,raw,secret,fetchImpl=fetch){
  const u=endpoint(value); // Validate before signing or invoking the network.
  if(typeof raw!=='string'||Buffer.byteLength(raw)>MAX_BYTES)throw Error('discovery_payload_too_large');
  const response=await fetchImpl(u,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:protocol.headers(secret,'POST',u.pathname,raw),body:raw});
  if(!response.ok)throw Error('discovery_delivery_failed');
  // Fetch's redirect:error is primary; also reject a noncompliant injected fetch.
  if(response.redirected)throw Error('discovery_redirect_rejected');
  const reader=response.body?.getReader();if(!reader)throw Error('invalid_discovery_ack');
  const chunks=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>MAX_BYTES){await reader.cancel();throw Error('invalid_discovery_ack');}chunks.push(Buffer.from(value));}
  return protocol.parse(Buffer.concat(chunks));
}
module.exports={endpoint,post,PRIVATE_URL,MAX_BYTES};
