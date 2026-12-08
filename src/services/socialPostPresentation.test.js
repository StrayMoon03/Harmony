const test=require('node:test');
const assert=require('node:assert/strict');
const {present,conversions,safeText}=require('./socialPostPresentation');
test('short English information is complete, without an empty or invented section',()=>{
  assert.equal(present({excerpt:false},'Hello STAY!'),'Original post:\nHello STAY!');
});
test('event timing comes before explanation and publication dates remain separate',()=>{
  const text='A special concert announcement for STAY.\nPublished 2026-12-08.\nConcert 2027-06-18 19:30 KST at Venue A.';
  const out=present({excerpt:false},text);
  assert.ok(out.indexOf('Concert 2027')<out.indexOf('A special concert'));
  assert.ok(out.includes('Eastern: 2027-06-18 06:30 EDT'));
  assert.ok(out.includes('Published 2026-12-08'));
});
test('winter conversion honors EST and crossing the original date boundary',()=>{
  assert.deepEqual(conversions('Concert 2026-12-08 09:00 JST.'),['Eastern: 2026-12-07 19:00 EST']);
});
test('date/time information outranks price and 12-hour times convert only with explicit zones',()=>{
  const out=present({excerpt:false},'Tickets cost $45.\nConcert June 18, 2027 at 7 PM KST.\nPublished 2026-12-08.');
  assert.ok(out.indexOf('Concert June')<out.indexOf('Tickets cost'));
  assert.ok(out.includes('Eastern: 2027-06-18 06:00 EDT'));
});
test('meaningful sentences without keyword matches are never silently discarded by shortening',()=>{
  const text='Hello STAY! '.repeat(60)+'\nSeoul Olympic Hall.\nChildren need an accompanying adult.\nArrive early.';
  const out=present({excerpt:false},text);
  for(const fact of ['Seoul Olympic Hall.','Children need an accompanying adult.','Arrive early.'])assert.ok(out.includes(fact));
});
test('publication timestamps and dates embedded only in URLs never become event conversions',()=>{
  assert.deepEqual(conversions('Concert details below.\nPublication date: 2026-12-08 12:00 KST.'),[]);
  assert.deepEqual(conversions('Concert information https://example.com/2027-06-18/19:00/KST'),[]);
  const out=present({excerpt:false},'Concert information https://example.com/2027-06-18/19:00/KST\nConcert 2027-06-19 10:00 CST.');
  assert.ok(out.indexOf('Concert 2027-06-19')<out.indexOf('Concert information'));
});
for(const text of ['Concert 2027-06-18 19:30.','Concert June 18 19:30 KST.','Concert 2027-06-18 19:30 CST.','Concert 2027-06-18 19:30 UTC+0900.',
  'Concert today at 19:30 KST.','Concert tomorrow 2027-06-18 19:30 KST.','Concert 2027-06-18 and 2027-06-19 19:30 KST.',
  'Concert cancelled 2027-06-18 19:30 KST.','Concert tickets deadline 2027-06-18 19:30 KST.',
  'Concert announcement.\nAlbum release date 2027-06-18 19:30 KST.',
  'Concert 2027-02-30 19:30 KST.','Concert 2027-11-07 01:30 ET.'])test(`no guessed Eastern time: ${text}`,()=>{
    assert.deepEqual(conversions(text),[]);
  });
test('long post shortening retains facts, restrictions and cancellation information',()=>{
  const text='A lovely day with STAY. '.repeat(35)+'\nTickets cost $45.\nVenue: City Hall.\nOnly members may apply.\nThe earlier event is cancelled.';
  const out=present({excerpt:false},text);
  assert.ok(out.startsWith('Excerpt from original post:'));
  for(const fact of ['Tickets cost $45.','Venue: City Hall.','Only members may apply.','The earlier event is cancelled.'])assert.ok(out.includes(fact));
  assert.ok(out.length<text.length);
});
test('verified excerpt is labelled even when short; huge factual posts cannot exceed embed budget',()=>{
  assert.ok(present({excerpt:true},'Confirmed first line.').startsWith('Excerpt'));
  const out=present({excerpt:false},Array.from({length:1000},(_,n)=>`Concert ${n} tickets cost $45.`).join(' '),1024);
  assert.ok(out.length<=1024);assert.ok(out.startsWith('Excerpt'));assert.ok(out.endsWith('…'));
});
test('source text cannot ping members or use markdown to impersonate information, and source links survive',()=>{
  const out=safeText('@everyone <@123> **fake** [bad](x) https://www.tiktok.com/@creator/video/123');
  assert.ok(!out.includes('@everyone'));assert.ok(!out.includes('<@123>'));assert.ok(out.includes('\\*\\*fake'));
  assert.ok(out.includes('https://www.tiktok.com/@creator/video/123'));
});
