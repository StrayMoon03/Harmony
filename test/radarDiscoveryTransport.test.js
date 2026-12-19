const test=require('node:test'),assert=require('node:assert/strict');
const transport=require('../src/services/radarDiscoveryTransport');
const protocol=require('../src/services/visualTrackerProtocol');
const {config,validAck}=require('../src/services/radarDiscoveryDelivery');
const secret='synthetic-private-network-secret-0000000000';
const env={HARMONY_RADAR_DISCOVERY_ENABLED:'true',HARMONY_RADAR_DISCOVERY_GUILD_ID:'1516896083358253338',HARMONY_RADAR_DISCOVERY_SECRET:secret,HARMONY_RADAR_DISCOVERY_URL:transport.PRIVATE_URL};
test('only pinned Railway private receiver gets the HTTP exception',()=>{assert.equal(transport.endpoint(transport.PRIVATE_URL).hostname,'youtiful-stay-discoveries.railway.internal');assert.equal(config(env).url,transport.PRIVATE_URL);assert.equal(transport.endpoint('https://hub.example/api/radar/discoveries').protocol,'https:');});
for(const value of [
 'http://hub.example/api/radar/discoveries','http://127.0.0.1:8080/api/radar/discoveries','http://[::1]:8080/api/radar/discoveries',
 'http://169.254.169.254/latest/meta-data','http://metadata.google.internal/api/radar/discoveries',
 'http://other-service.railway.internal:8080/api/radar/discoveries',
 'http://youtiful-stay-discoveries.railway.internal.evil.example:8080/api/radar/discoveries',
 'http://youtiful-stay-discoveries.railway.internal:80/api/radar/discoveries',
 'http://youtiful-stay-discoveries.railway.internal:8081/api/radar/discoveries',
 transport.PRIVATE_URL+'?redirect=https://evil.example',transport.PRIVATE_URL+'#fragment',
 transport.PRIVATE_URL.replace('/api/radar/discoveries','/tracker-calendar/approve'),
 transport.PRIVATE_URL.replace('http://','http://user:password@'),
 transport.PRIVATE_URL.replace('.internal:','.internal.:') ,
 transport.PRIVATE_URL.replace('youtiful','%79outiful'),transport.PRIVATE_URL.replace('/api/','/foo/../api/'),
 transport.PRIVATE_URL+'/',transport.PRIVATE_URL.replace('http://','HTTP://'),
 transport.PRIVATE_URL.replace('http://','file://'),transport.PRIVATE_URL.replace('http://','ftp://'),
 'https://hub.example/api/radar/discoveries?query=1','https://user:password@hub.example/api/radar/discoveries',
])test('rejects unsafe/nonpinned discovery destination '+value,async()=>{let calls=0;assert.throws(()=>transport.endpoint(value));await assert.rejects(transport.post(value,'{}',secret,async()=>{calls++;}));assert.equal(calls,0);});
test('all shared existing integration transports retain HTTPS enforcement',async()=>{for(const value of [transport.PRIVATE_URL,'http://hub.example/tracker-calendar/approve']){assert.throws(()=>protocol.endpoint(value));let calls=0;await assert.rejects(protocol.post(value,'{}',secret,()=>{calls++;}));assert.equal(calls,0);}});
test('private request preserves HMAC, replay window, no-redirect and timeout protections',async t=>{
 const original=AbortSignal.timeout.bind(AbortSignal);t.mock.method(AbortSignal,'timeout',ms=>{assert.equal(ms,15000);return original(ms);});
 const raw='{"synthetic":true}';let calls=0;
 await transport.post(transport.PRIVATE_URL,raw,secret,async(u,o)=>{calls++;assert.equal(u.href,transport.PRIVATE_URL);assert.equal(o.method,'POST');assert.equal(o.redirect,'error');assert.equal(o.body,raw);assert.ok(o.signal instanceof AbortSignal);assert.equal(protocol.verify(secret,'POST',u.pathname,raw,o.headers),true);assert.equal(protocol.verify(secret,'POST',u.pathname,raw,o.headers,Number(o.headers['x-tracker-time'])+300001),false);assert.equal(protocol.verify(secret,'POST',u.pathname,raw+' ',o.headers),false);return new Response('{"stored":true}');});assert.equal(calls,1);
});
test('redirects, failed requests, invalid UTF-8/JSON and oversized acknowledgments reject safely',async()=>{
 for(const response of [new Response('{}',{status:302,headers:{location:'https://evil.example'}}),new Response('{}',{status:503}),new Response('{bad'),new Response(new Uint8Array([255])),new Response('x'.repeat(65537))])await assert.rejects(transport.post(transport.PRIVATE_URL,'{}',secret,async()=>response));
 await assert.rejects(transport.post(transport.PRIVATE_URL,'{}',secret,async()=>({ok:true,redirected:true})),/redirect/);
 let calls=0;await assert.rejects(transport.post(transport.PRIVATE_URL,'x'.repeat(65537),secret,()=>{calls++;}));assert.equal(calls,0);
});
test('private URL does not bypass signature checks on stored acknowledgments',()=>{
 const state={raw:'{}',revision:1},ack={discovery_id:'radar-1516896083358253338-1',revision:1,envelope_sha256:protocol.hash('{}'),outcome:'stored',signature:'a'.repeat(64)};
 assert.equal(validAck({secret},ack,state,ack.discovery_id),false);
});
