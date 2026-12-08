const test = require("node:test");
const assert = require("node:assert/strict");
const { sendTextPostCard } = require("./mediaHandler");
const shareStore = require("../stores/shareStore");

test("text-only posts are shared as a card and recorded as a successful share", async (t) => {
  const inserted = [];
  const originalInsert = shareStore.insert;
  shareStore.insert = (row) => inserted.push(row);
  t.after(() => { shareStore.insert = originalInsert; });
  const url = "https://www.threads.com/@author/post/TEXT123";
  const sent = [];
  let retrieved = false;
  let deleted = false;
  const message = {
    id: "source-1",
    content: url,
    author: { id: "member-1", username: "member" },
    member: { displayName: "Member" },
    guild: { id: "guild-1" },
    channel: {
      id: "channel-1",
      send: async (payload) => { sent.push(payload); return { id: "card-1" }; },
    },
    delete: async () => { deleted = true; },
  };
  const lifecycle = {
    markRetrieved: async () => { retrieved = true; },
    finishFailure: async () => assert.fail("text card must not report a failure"),
  };

  await sendTextPostCard(message, lifecycle, {
    platform: "threads",
    platformName: "Threads",
    mediaId: "TEXT123",
    originalUrl: url,
    textPost: { text: "Only words here", handle: "author", displayName: "Author", originalDate: null },
  });

  assert.equal(retrieved, true);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].embeds[0].data.description.endsWith("Only words here"));
  assert.equal(sent[0].embeds[0].data.footer, undefined);
  assert.equal(deleted, true);
  assert.equal(inserted[0].messageId, "card-1");
  assert.equal(inserted[0].creator, "@author");
  assert.equal(inserted[0].mediaId, "TEXT123");
});

for(const fail of [false,true]) test(`long text-card comments ${fail ? 'roll back partial presentation on failure' : 'remain above the source card without truncation'}`, async t=>{
  const insert=shareStore.insert, rows=[];
  shareStore.insert=row=>rows.push(row); t.after(()=>{shareStore.insert=insert;});
  const url='https://x.com/a/status/1', comment='🙂'.repeat(985)+'ok';
  const sent=[]; let sourceDeleted=false;
  const message={id:'source-long',content:`${comment} ${url}`,author:{id:'123456789012345678',username:'Amy'},guild:{id:'guild'},member:{displayName:'Amy'},delete:async()=>{sourceDeleted=true;},channel:{id:'channel',send:async payload=>{
    if(fail && sent.length===1) throw Error('simulated send failure');
    const out={id:`out-${sent.length}`,payload,delete:async()=>{out.deleted=true;}};sent.push(out);return out;
  }}};
  const invoke=()=>sendTextPostCard(message,{markRetrieved:async()=>{}},{platform:'x',platformName:'X',mediaId:'1',originalUrl:url,textPost:{text:'Original source words',handle:'official'}});
  if(fail) { await assert.rejects(invoke,/simulated send failure/); assert.ok(sent[0].deleted); assert.equal(sourceDeleted,false); assert.equal(rows.length,0); }
  else {
    await invoke(); assert.ok(sent.length>1); assert.ok(sourceDeleted);
    assert.equal(sent.map(o=>o.payload.content).join(''),`X\n**<@123456789012345678>:** ${comment}`);
    assert.ok(sent.every(o=>o.payload.content.length<=2000));
    assert.ok(sent.slice(0,-1).every(o=>!o.payload.embeds));
    assert.ok(sent.at(-1).payload.embeds[0].data.description.endsWith('Original source words'));
    assert.equal(rows.length,1); assert.equal(rows[0].messageId,sent.at(-1).id);
  }
});

test('English X text-only posts use verified fallback display metadata without new enrichment or duplicate sharer attribution',async t=>{
  const insert=shareStore.insert;shareStore.insert=()=>{};t.after(()=>{shareStore.insert=insert;});
  const sent=[],url='https://x.com/actualuser/status/123';
  const message={id:'source',content:`My comment ❤️ ${url}`,author:{id:'456',username:'Member'},guild:{id:'guild'},
    channel:{id:'channel',send:async payload=>{sent.push(payload);return {id:'posted'};}},delete:async()=>{}};
  await sendTextPostCard(message,{markRetrieved:async()=>{}},{platform:'x',platformName:'X',mediaId:'123',originalUrl:url,
    textPost:{text:'Rev it up 🥵🥵 https://t.co/self',displayName:'🌟 Decorative name'},
    displayMetadata:{username:'actualuser',redundantUrls:['https://t.co/self']},originalDate:'2026-12-07'});
  assert.equal(sent.length,1);assert.equal(sent[0].embeds[0].data.author.name,'@actualuser');
  assert.ok(sent[0].embeds[0].data.description.includes('Rev it up 🥵🥵'));assert.ok(!sent[0].embeds[0].data.description.includes('https://t.co/self'));
  assert.ok(!sent[0].embeds[0].data.description.includes('Shared by'));assert.equal(sent[0].components[0].components[0].data.url,url);
});
