const test = require("node:test");
const assert = require("node:assert/strict");
const { sendYouTubeStreamingPreview } = require("./mediaHandler");
const { formatMediaCard } = require("../modules/media/formatter");
const shareStore = require("../stores/shareStore");

test("long YouTube streaming preview uses Harmony header, player, and details layout", async (t) => {
  const sent = [];
  const trackedOutputs = [];
  const originalAddOutputMessage = shareStore.addOutputMessage;
  shareStore.addOutputMessage = (...args) => trackedOutputs.push(args);
  t.after(() => { shareStore.addOutputMessage = originalAddOutputMessage; });
  let originalEmbedsSuppressed = false;
  const originalUrl = "https://www.youtube.com/watch?v=abcdefghijk";
  const cardText = formatMediaCard({
    platform: "YouTube",
    creator: "DICON",
    originalDate: "2026-11-16T00:00:00.000Z",
    originalUrl,
    sharedById: "member-1",
    memberComment: "Today's video!",
  });
  const message = {
    id: "source-message-1",
    channel: {
      id: "channel-1",
      send: async (payload) => {
        const output = { id: `output-${sent.length + 1}`, channelId: "channel-1", payload };
        sent.push(output);
        return output;
      },
    },
    reply: async () => assert.fail("streaming player should use a standalone message"),
    suppressEmbeds: async (value) => { originalEmbedsSuppressed = value; },
  };

  const ids = await sendYouTubeStreamingPreview(message, {
    originalUrl,
    cardText,
    durationMinutes: 42,
  });

  assert.deepEqual(sent.map((item) => item.payload.content || "player"), [
    cardText.header,
    originalUrl,
    "player",
  ]);
  assert.deepEqual(ids, ["output-1", "output-2", "output-3"]);
  assert.equal(sent[2].payload.embeds[0].data.color, 0xff0000);
  assert.doesNotMatch(sent[2].payload.embeds[0].data.description, /plays through YouTube|remain full length/);
  assert.match(sent[2].payload.embeds[0].data.description, /\*\*@DICON\*\*\nNov 16, 2026/);
  assert.doesNotMatch(sent[2].payload.embeds[0].data.description, /Shared by|<@member-1>/);
  assert.match(sent[0].payload.content, /\*\*<@member-1>:\*\* Today's video!/);
  assert.doesNotMatch(sent[2].payload.embeds[0].data.description, /Today's video!/);
  assert.equal(sent[2].payload.components[0].components[0].data.url, originalUrl);
  assert.equal(originalEmbedsSuppressed, true);
  assert.deepEqual(trackedOutputs, [
    ["source-message-1", "output-1", "channel-1"],
    ["source-message-1", "output-2", "channel-1"],
    ["source-message-1", "output-3", "channel-1"],
  ]);
});

test("intentionally deleted YouTube source does not associate its replacement card with the source", async (t) => {
  const trackedOutputs = [];
  const sent = [];
  const originalAddOutputMessage = shareStore.addOutputMessage;
  shareStore.addOutputMessage = (...args) => trackedOutputs.push(args);
  t.after(() => { shareStore.addOutputMessage = originalAddOutputMessage; });

  const message = {
    id: "source-message-being-replaced",
    channel: {
      id: "channel-1",
      send: async (payload) => {
        const output = {
          id: `output-${sent.length + 1}`,
          channelId: "channel-1",
          payload,
        };
        sent.push(output);
        return output;
      },
    },
    suppressEmbeds: async () => {},
  };

  const ids = await sendYouTubeStreamingPreview(message, {
    originalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
    cardText: { header: "YouTube", footer: "Shared by member", buttonUrl: null },
    durationMinutes: 42,
    trackOutputMessages: false,
  });

  assert.equal(ids.length, 3);
  assert.deepEqual(trackedOutputs, []);
});

test("YouTube streaming layout removes partial output if a later send fails", async () => {
  const deleted = [];
  let calls = 0;
  const message = {
    channel: {
      id: "channel-1",
      send: async () => {
        calls += 1;
        if (calls === 2) throw new Error("send failed");
        const id = `sent-${calls}`;
        return { id, delete: async () => { deleted.push(id); } };
      },
    },
    reply: async () => assert.fail("streaming player should use a standalone message"),
  };

  await assert.rejects(
    sendYouTubeStreamingPreview(message, {
      originalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
      cardText: { header: "YouTube", footer: "Shared by member", buttonUrl: null },
      durationMinutes: 42,
    }),
    /send failed/
  );
  assert.deepEqual(deleted, ["sent-1"]);
});

test('long YouTube member comments stay before the player and every output remains tracked',async t=>{
  const add=shareStore.addOutputMessage, tracked=[];
  shareStore.addOutputMessage=(...args)=>tracked.push(args); t.after(()=>{shareStore.addOutputMessage=add;});
  const comment='🙂'.repeat(985)+'ok',url='https://www.youtube.com/watch?v=abcdefghijk';
  const card=formatMediaCard({platform:'YouTube',sharedById:'123456789012345678',memberComment:comment,originalUrl:url,creator:'official'});
  const sent=[];const message={id:'long-source',channel:{id:'room',send:async payload=>{
    const out={id:`out-${sent.length}`,payload,channelId:'room'}; sent.push(out);return out;
  }},suppressEmbeds:async()=>{}};
  const ids=await sendYouTubeStreamingPreview(message,{originalUrl:url,cardText:card,durationMinutes:42});
  const player=sent.findIndex(out=>out.payload.content===url);
  assert.ok(player>1);
  assert.equal(sent.slice(0,player).map(out=>out.payload.content).join(''),card.header);
  assert.ok(sent.slice(0,player).every(out=>out.payload.content.length<=2000));
  assert.equal(sent.at(-1).payload.components[0].components[0].data.url,url);
  assert.doesNotMatch(sent.at(-1).payload.embeds[0].data.description,/🙂|says:/);
  assert.deepEqual(tracked.map(row=>row[1]),ids);
});

for (const originalUrl of [
  'https://youtube.com/shorts/MyPD5ClZU8M',
  'https://www.youtube.com/watch?v=MyPD5ClZU8M',
  'https://youtu.be/MyPD5ClZU8M',
  'https://www.youtube.com/watch?v=abcdefghijk&t=600',
]) for (const memberComment of [null, 'My comment ❤️']) test(`YouTube fallback preserves direct URL and attribution without a playback claim: ${originalUrl} ${Boolean(memberComment)}`, async () => {
  const { extractYouTubeId, findYouTubeLinks } = require('../modules/media/youtube');
  const { shouldKeepOriginalYouTubePreview } = require('../modules/media/youtubeDownloader');
  assert.equal(findYouTubeLinks(originalUrl)[0], originalUrl);
  assert.ok(extractYouTubeId(originalUrl));
  for (const linkOnlyReason of ['long-video', 'upcoming-live', 'download-unavailable']) {
    assert.equal(shouldKeepOriginalYouTubePreview({linkOnly:true, linkOnlyReason}), true);
  }
  const sent=[];
  const cardText=formatMediaCard({platform:'YouTube',creator:'official',originalUrl,sharedById:'456',memberComment});
  await sendYouTubeStreamingPreview({channel:{id:'room',send:async payload=>{
    sent.push(payload);return {id:`out-${sent.length}`,channelId:'room'};
  }},suppressEmbeds:async()=>{}},{originalUrl,cardText,trackOutputMessages:false});
  const player=sent[1],footer=sent[2];
  assert.equal(sent.length,3,'guidance belongs in the existing footer, never another message');
  assert.equal(footer.embeds[0].data.description, cardText.footer+'\n\nHaving trouble playing the video here? Try watching it on YouTube.');
  assert.equal(player.content, originalUrl, 'same URL as a direct share; no guessed watch/embed rewrite');
  assert.equal(player.embeds, undefined, 'Discord supplies the native video preview');
  assert.equal(player.flags, undefined, 'do not suppress the native preview or its title to clean hashtags');
  assert.equal(player.files, undefined, 'no downloaded/reuploaded workaround');
  assert.equal(footer.components[0].components[0].data.url, originalUrl);
  assert.equal(footer.components[0].components[0].data.label,'View on YouTube');
  assert.equal(footer.embeds[0].data.description.includes('Shared by <@456>'), !memberComment);
  assert.doesNotMatch(JSON.stringify(sent), /plays through YouTube|remain full length/);
  assert.equal(sent.filter(payload=>payload.content===originalUrl).length,1);
  assert.deepEqual(player.allowedMentions,{parse:[]});
});
