const test = require('node:test');
const assert = require('node:assert/strict');
const {buildYouTubeCard, verifiedVideoTitle, maskedYouTubeLink} = require('./youtubeSharePresentation');
const url = 'https://youtube.com/shorts/MyPD5ClZU8M';

test('YouTube uses its configured logo and says wording while preserving personal whitespace/emojis', t => {
  const old = process.env.HARMONY_PLATFORM_YOUTUBE_ID;
  process.env.HARMONY_PLATFORM_YOUTUBE_ID = '123456789012345678';
  t.after(() => { if(old===undefined)delete process.env.HARMONY_PLATFORM_YOUTUBE_ID;else process.env.HARMONY_PLATFORM_YOUTUBE_ID=old; });
  const comment = 'My  exact message ❤️\n\nkeep this #STAY #SKZ';
  const raw = {id:'MyPD5ClZU8M',title:'Actual video title',uploader:'Creator',description:'Caption'};
  const message = {content:`${comment}\n<${url}>`,author:{id:'456'}};
  const before = JSON.stringify(raw);
  const {cardText, safeToDelete} = buildYouTubeCard(message,url,{_raw:raw});
  assert.equal(cardText.header,`<:youtube:123456789012345678> YouTube\n**<@456> says:** ${comment}`);
  assert.equal(cardText.footer,'Actual video title');
  assert.equal(cardText.buttonUrl,url);assert.equal(safeToDelete,true);
  assert.doesNotMatch(cardText.footer,/Creator|Caption|Shared by|playing/);
  assert.equal(JSON.stringify(raw),before);
});

test('YouTube title requires matching post identity; missing/wrong metadata never fabricates a card', () => {
  assert.equal(verifiedVideoTitle(null,url),null);
  assert.equal(verifiedVideoTitle({title:'Unverified title'},url),null);
  assert.equal(verifiedVideoTitle({_raw:{id:'abcdefghijk',title:'Wrong post'}},url),null);
  assert.equal(verifiedVideoTitle({_raw:{id:'MyPD5ClZU8M',webpage_url:'https://youtu.be/abcdefghijk',title:'Conflict'}},url),null);
  assert.equal(verifiedVideoTitle({webpage_url:url,title:'Original title'},url),'Original title');
  assert.equal(verifiedVideoTitle({_raw:{id:'MyPD5ClZU8M',title:'Actual 🥹 #STAY'}},url),'Actual 🥹 #STAY','do not invent or rewrite the original title');
});

test('YouTube title is safe and bounded without importing caption metadata or pings', () => {
  const title = '**Title** @everyone <@456> 🥹 '.repeat(400);
  const out = verifiedVideoTitle({_raw:{id:'MyPD5ClZU8M',title}},url);
  assert.ok(out.length<=4096);assert.ok(out.endsWith('…'));
  assert.doesNotMatch(out,/@everyone|<@456>/);
  assert.ok(out.includes('🥹'));assert.ok(out.includes('\\*\\*Title\\*\\*'));
});

test('masked YouTube link keeps the same destination, including meaningful timestamps and playlists', () => {
  const link = 'https://www.youtube.com/watch?v=MyPD5ClZU8M&t=90&list=abc';
  assert.equal(maskedYouTubeLink(link),`[YouTube](${link})`);
  assert.equal(maskedYouTubeLink(link+'&x=(test)'),`[YouTube](${link}&x=%28test%29)`);
  assert.ok(!maskedYouTubeLink(link).includes('<'),'angle brackets would suppress the native unfurl');
});

test('punctuation-only remainder keeps original deletion safeguards', () => {
  const result = buildYouTubeCard({content:`... ${url}`,author:{id:'456'}},url,null);
  assert.equal(result.safeToDelete,false);
  assert.ok(result.cardText.header.endsWith('Shared by <@456>'));
  assert.equal(result.cardText.footer,'');
});
