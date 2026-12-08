const test = require('node:test');
const assert = require('node:assert/strict');
const { sendYouTubeStreamingPreview } = require('./mediaHandler');
const { buildYouTubeCard, maskedYouTubeLink } = require('../modules/media/youtubeSharePresentation');
const { extractYouTubeId } = require('../modules/media/youtube');
const shareStore = require('../stores/shareStore');

function fixture(url, comment) {
  const sent = [];
  const message = {
    id: 'source', author: { id: '456' }, content: comment ? `${comment}\n${url}` : url,
    channel: { id: 'room', send: async payload => {
      const output = { id: `out-${sent.length}`, channelId: 'room', payload };
      sent.push(output); return output;
    } },
    suppressEmbeds: async () => {},
  };
  const { cardText } = buildYouTubeCard(message, url, { _raw: {
    id: extractYouTubeId(url), title: 'Actual video title 🥹',
    description: 'Unwanted caption #tag #tag2', uploader: 'Decorative name',
  } });
  return { message, cardText, sent };
}

for (const url of [
  'https://youtube.com/shorts/MyPD5ClZU8M',
  'https://www.youtube.com/watch?v=MyPD5ClZU8M',
  'https://youtu.be/MyPD5ClZU8M',
  'https://www.youtube.com/watch?v=abcdefghijk&t=600',
]) for (const comment of [null, 'My  exact comment ❤️\nsecond line #STAY #SKZ']) {
  test(`YouTube title-only layout, masked original link and ${comment ? 'comment' : 'single sharer'}: ${url}`, async t => {
    const f = fixture(url, comment), tracked = [], add = shareStore.addOutputMessage;
    shareStore.addOutputMessage = (...args) => tracked.push(args);
    t.after(() => { shareStore.addOutputMessage = add; });
    const ids = await sendYouTubeStreamingPreview(f.message, {originalUrl:url, cardText:f.cardText});
    assert.equal(f.sent.length, 3, 'heading, native preview request, one title-only card');
    const [header, player, info] = f.sent.map(row => row.payload);
    assert.equal(header.content, `YouTube\n${comment ? `**<@456> says:** ${comment}` : 'Shared by <@456>'}`);
    assert.equal(player.content, maskedYouTubeLink(url));
    assert.equal(player.embeds, undefined, 'Discord supplies the original native player');
    assert.equal(player.flags, undefined, 'never suppress native preview');
    assert.equal(player.files, undefined, 'never replace native preview with reuploaded media');
    assert.equal(player.components[0].components[0].data.url, url);
    assert.equal(player.components[0].components[0].data.label, 'View on YouTube');
    assert.deepEqual(info.embeds[0].data, {description:'Actual video title 🥹'});
    assert.equal(info.components, undefined, 'no duplicate button on information card');
    assert.deepEqual(ids, tracked.map(row => row[1]));
    assert.equal((header.content.match(/<@456>/g) || []).length, 1);
    assert.doesNotMatch(info.embeds[0].data.description, /Shared by|ORIGINAL CAPTION|Decorative|playing|YouTube\./);
    assert.equal(f.sent.filter(row => row.payload.content === url).length, 0);
    for (const row of f.sent) assert.deepEqual(row.payload.allowedMentions, {parse:[]});
  });
}

test('YouTube partial-send failure cleans up the heading and native preview request', async () => {
  const url = 'https://youtube.com/shorts/MyPD5ClZU8M', f = fixture(url), deleted = [];
  let calls = 0;
  f.message.channel.send = async () => {
    if (++calls === 3) throw Error('title send failed');
    const id = `out-${calls}`; return {id, delete:async () => deleted.push(id)};
  };
  await assert.rejects(sendYouTubeStreamingPreview(f.message, {originalUrl:url, cardText:f.cardText}), /title send failed/);
  assert.deepEqual(deleted, ['out-1', 'out-2']);
});

test('intentional source deletion does not associate replacement outputs with the deleted source', async t => {
  const f = fixture('https://youtube.com/shorts/MyPD5ClZU8M'), tracked = [], add = shareStore.addOutputMessage;
  shareStore.addOutputMessage = (...args) => tracked.push(args);
  t.after(() => { shareStore.addOutputMessage = add; });
  await sendYouTubeStreamingPreview(f.message, {originalUrl:f.message.content, cardText:f.cardText, trackOutputMessages:false});
  assert.deepEqual(tracked, []);
});

test('long YouTube member comments remain verbatim above native preview and all outputs are tracked', async t => {
  const url = 'https://youtube.com/shorts/MyPD5ClZU8M', comment = '🙂'.repeat(1100) + '  exact\ncomment';
  const f = fixture(url, comment), tracked = [], add = shareStore.addOutputMessage;
  shareStore.addOutputMessage = (...args) => tracked.push(args);
  t.after(() => { shareStore.addOutputMessage = add; });
  const ids = await sendYouTubeStreamingPreview(f.message, {originalUrl:url, cardText:f.cardText});
  const player = f.sent.findIndex(row => row.payload.content === maskedYouTubeLink(url));
  assert.ok(player > 1);
  assert.equal(f.sent.slice(0, player).map(row => row.payload.content).join(''), f.cardText.header);
  assert.ok(f.sent.slice(0, player).every(row => row.payload.content.length <= 2000));
  assert.equal(f.sent.at(-1).payload.embeds[0].data.description, 'Actual video title 🥹');
  assert.deepEqual(ids, tracked.map(row => row[1]));
});

test('missing verified title omits an empty information card, preserving preview request and source button', async () => {
  const url = 'https://youtube.com/shorts/MyPD5ClZU8M', f = fixture(url);
  f.cardText.footer = '';
  await sendYouTubeStreamingPreview(f.message, {originalUrl:url, cardText:f.cardText, trackOutputMessages:false});
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].payload.content, maskedYouTubeLink(url));
  assert.equal(f.sent[1].payload.components[0].components[0].data.url, url);
});
