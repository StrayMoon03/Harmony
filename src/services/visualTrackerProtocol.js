const crypto = require('node:crypto');
const VERSION = 'visual-tracker/1';
const hash = raw => crypto.createHash('sha256').update(raw).digest('hex');
function headers(secret, method, path, raw, timestamp = String(Date.now())) {
  return { 'content-type': 'application/json', 'x-tracker-time': timestamp,
    'x-tracker-signature': crypto.createHmac('sha256', secret).update(`${method}\n${path}\n${timestamp}\n${hash(raw)}`).digest('hex') };
}
function verify(secret, method, path, raw, incoming, now = Date.now()) {
  if (typeof secret !== 'string' || secret.length < 32 || !/^\d{13}$/.test(incoming['x-tracker-time'] || '') ||
      Math.abs(now - Number(incoming['x-tracker-time'])) > 300000) return false;
  const expected = headers(secret, method, path, raw, incoming['x-tracker-time'])['x-tracker-signature'];
  const supplied = incoming['x-tracker-signature'];
  return /^[a-f0-9]{64}$/.test(supplied || '') && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(supplied));
}
function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}
async function read(request) {
  const chunks = []; let size = 0;
  for await (const chunk of request) { const bytes = Buffer.from(chunk); size += bytes.length; if (size > 131072) throw new Error('payload_too_large'); chunks.push(bytes); }
  return Buffer.concat(chunks);
}
function endpoint(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('invalid_endpoint');
  return url;
}
async function post(url, raw, secret, fetchImpl = fetch) {
  const u = endpoint(url);
  const response = await fetchImpl(u, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: headers(secret, 'POST', u.pathname, raw), body: raw });
  if (!response.ok) throw new Error('delivery_failed');
  const reader=response.body?.getReader(); if (!reader) throw new Error('invalid_receipt');
  const chunks=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>131072){await reader.cancel();throw new Error('invalid_receipt');}chunks.push(Buffer.from(value));}
  return parse(Buffer.concat(chunks));
}
function parse(raw) { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.isBuffer(raw)?raw:Buffer.from(raw))); }
module.exports = { parse, VERSION, hash, headers, verify, json, read, endpoint, post };
