const test=require('node:test');
const assert=require('node:assert/strict');
const {createTranslator,protect,restore}=require('./socialPostTranslation');
const env={AZURE_TRANSLATOR_KEY:'fixture-not-a-real-key',AZURE_TRANSLATOR_REGION:'fixture-region'};
function provider(transform){return async(url,options)=>{
  assert.ok(url.startsWith('https://api.cognitive.microsofttranslator.com/translate?'));
  assert.equal(options.redirect,'error');assert.equal(options.headers['Ocp-Apim-Subscription-Key'],env.AZURE_TRANSLATOR_KEY);
  return new Response(JSON.stringify(JSON.parse(options.body).map(({Text})=>({translations:[{to:'en',text:transform(Text)}]}))));
};}
test('protects artist names, numbers, links and time zones while translating only source information',async()=>{
  const text='방찬 Stray Kids 공연 2027-06-18 19:30 KST https://example.com/tickets?id=123';
  const translator=createTranslator({env,fetchImpl:provider(html=>html.replace('공연','concert'))});
  let reserved=0;
  const out=await translator.translate(text,{signal:new AbortController().signal,reserve:n=>{reserved+=n;return true;}});
  assert.equal(out,text.replace('공연','concert'));assert.ok(reserved>=text.length);
});
for(const text of ['공연 안내','公演のお知らせ','공연 안내. 公演のお知らせ. Hello STAY'])test(`automatic Korean/Japanese/mixed translation: ${text}`,async()=>{
  const translator=createTranslator({env,fetchImpl:provider(html=>html.replace('공연 안내','Concert announcement').replace('公演のお知らせ','Concert announcement'))});
  const out=await translator.translate(text,{reserve:()=>true});
  assert.doesNotMatch(out,/[공연公演]/);
});
test('English bypasses Azure entirely',async()=>{
  const translator=createTranslator({env,fetchImpl:()=>assert.fail('English requires no provider')});
  assert.equal(await translator.translate('Hello STAY',{reserve:()=>assert.fail()}),'Hello STAY');
});
test('missing key, budget rejection, and untranslated output fail closed',async()=>{
  await assert.rejects(createTranslator({env:{}}).translate('공연',{reserve:()=>true}),/unavailable/);
  await assert.rejects(createTranslator({env}).translate('공연',{reserve:()=>false}),/daily_budget/);
  await assert.rejects(createTranslator({env,fetchImpl:provider(html=>html)}).translate('공연',{reserve:()=>true}),/incomplete/);
});
test('rejects invented numbers and changed/lost fact markers',()=>{
  const value=protect('공연 2027-06-18 KST');
  assert.throws(()=>restore(value.html.replace('공연','Concert 99'),value.values),/added_fact/);
  assert.throws(()=>restore('Concert',value.values),/fact_marker/);
  assert.throws(()=>restore(value.html+value.html,value.values),/fact_marker/);
});
test('hostile markup is encoded as text and cannot become HTML instructions',()=>{
  const value=protect('<script>alert("x")</script> 공연 @everyone');
  assert.ok(value.html.includes('&lt;script&gt;'));
  assert.equal(restore(value.html.replace('공연','Concert'),value.values),'<script>alert("x")</script> Concert @everyone');
});
test('429 cooldown honors retry-after and does not send another request',async()=>{
  let calls=0;
  const translator=createTranslator({env,fetchImpl:async()=>{calls++;return new Response('',{status:429,headers:{'retry-after':'120'}});}});
  await assert.rejects(translator.translate('공연',{reserve:()=>true}),/http_429/);
  await assert.rejects(translator.translate('공연',{reserve:()=>true}),/rate_limit/);
  assert.equal(calls,1);
});
test('malformed, oversized, or empty Azure responses are rejected without leaking provider content',async()=>{
  for(const response of [()=>new Response('private bad JSON'),()=>new Response('x'.repeat(131073)),()=>new Response('[]')]){
    await assert.rejects(createTranslator({env,fetchImpl:response}).translate('공연',{reserve:()=>true}));
  }
});
test('request and minute budgets reject overflow before calling Azure',async()=>{
  let now=0,calls=0;
  const translator=createTranslator({env,clock:()=>now,fetchImpl:provider(html=>{calls++;return html.replace('공연','Concert');})});
  for(let n=0;n<20;n++)await translator.translate('공연',{reserve:()=>true});
  await assert.rejects(translator.translate('공연',{reserve:()=>true}),/rate_limit/);assert.equal(calls,20);
  now=61000;await translator.translate('공연',{reserve:()=>true});assert.equal(calls,21);
  await assert.rejects(translator.translate('공연 123 '.repeat(3000),{reserve:()=>assert.fail('oversized request')}),/input_size/);
});
test('HTTP-date retry-after is honored without an early retry',async()=>{
  let now=Date.parse('2026-12-08T12:00:00Z'),calls=0;
  const translator=createTranslator({env,clock:()=>now,fetchImpl:async()=>{calls++;return new Response('',{status:429,headers:{'retry-after':'Tue, 08 Dec 2026 14:00:00 GMT'}});}});
  await assert.rejects(translator.translate('공연',{reserve:()=>true}),/http_429/);
  now+=3600000;await assert.rejects(translator.translate('공연',{reserve:()=>true}),/rate_limit/);assert.equal(calls,1);
});
test('Korean/Japanese band names and unambiguous HAN tags stay literal',()=>{
  const text='스트레이 키즈 ストレイキッズ #한 #ハン 공연';
  const input=protect(text);
  assert.equal(restore(input.html.replace('공연','Concert'),input.values),text.replace('공연','Concert'));
});
test('protected source URLs retain literal dollar replacement sequences',()=>{
  const input=protect('공연 https://example.com/path?$&value=$1');
  assert.equal(restore(input.html.replace('공연','Concert'),input.values),'Concert https://example.com/path?$&value=$1');
});
