const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { formatMediaCard, splitPostHeading } = require('./formatter');
const { buildTextPostMessage } = require('./textPostCard');
const { uploadMedia } = require('./uploader');

for (const platform of ['Facebook','Instagram','TikTok','Threads','X','YouTube']) {
  for (const comment of [null, 'OMG  😍\nLook at this, <@456>! ❤️🖤']) {
    test(`${platform}: ${comment ? 'member comment before' : 'no comment above'} original ordered photo/video batches`, async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'social-layout-'));
      const paths = Array.from({length:12}, (_,n)=>path.join(root, `${n}.${n === 4 ? 'mp4' : 'jpg'}`));
      await Promise.all(paths.map((file,n)=>fs.writeFile(file, `original bytes ${n}`)));
      const outputs = [];
      const input = { channel:{send:async payload=>{
        const bytes = payload.files ? await Promise.all(payload.files.map(file=>fs.readFile(file,'utf8'))) : null;
        outputs.push({payload,bytes}); return {id:`out-${outputs.length}`};
      }} };
      const card = formatMediaCard({platform, creator:'straykids', originalUrl:'https://example.com/original', originalDate:'2026-09-20', sharedById:'123', memberComment:comment});
      try {
        const ids = await uploadMedia(input, paths.map(path=>({path})), card, root);
        assert.deepEqual(ids,['out-1','out-2','out-3','out-4']);
        assert.equal(outputs[0].payload.content,card.header);
        if (comment) assert.ok(card.header.endsWith(`\n**<@123>:** ${comment}`));
        else assert.doesNotMatch(card.header,/says:|\n/);
        assert.deepEqual(outputs[0].payload.allowedMentions,{parse:[]});
        assert.deepEqual(outputs.slice(1,3).flatMap(o=>o.payload.files),paths);
        assert.deepEqual(outputs.slice(1,3).flatMap(o=>o.bytes),paths.map((_,n)=>`original bytes ${n}`));
        const footer=outputs[3].payload;
        assert.equal(footer.embeds[0].data.description, '@straykids • Sep 20, 2026' + (comment ? '' : '\nShared by <@123>'));
        assert.equal((JSON.stringify(outputs.map(out=>out.payload)).match(/<@123>/g)||[]).length,1);
        assert.equal(footer.components[0].components[0].data.label,`View on ${platform}`);
        assert.equal(footer.components[0].components[0].data.url,'https://example.com/original');
        assert.deepEqual(footer.allowedMentions,{parse:[]});
        assert.doesNotMatch(JSON.stringify(footer),/summary|placeholder|says:|OMG/i);
      } finally { await fs.rm(root,{recursive:true,force:true}); }
    });
  }
  test(`${platform}: text-only card keeps original text and attribution with optional readable comment`,()=>{
    for(const comment of [null,'My original comment 😂\nSecond line']) {
      const payload=buildTextPostMessage({platform, text:'Original source text', handle:'straykids', originalDate:'2026-09-20T12:00:00Z', originalUrl:'https://example.com/original', sharedById:'123', memberComment:comment});
      if(comment) assert.ok(payload.content.endsWith(comment));
      else assert.doesNotMatch(payload.content,/says:/);
      const embed=payload.embeds[0].toJSON();
      assert.equal(embed.description,'Original source text');
      if(comment) assert.equal(embed.fields,undefined);
      else assert.equal(embed.fields[0].value,'Shared by <@123>');
      assert.equal((JSON.stringify(payload).match(/<@123>/g)||[]).length,1);
      assert.equal(embed.timestamp,'2026-09-20T12:00:00.000Z');
      assert.equal(embed.footer,undefined);
      assert.equal(payload.components[0].components[0].data.label,`View on ${platform}`);
    }
  });
}

test('near-limit comments retain every character and whole emojis in mobile-sized plain messages',()=>{
  const comment='🙂'.repeat(985)+'ok';
  const card=formatMediaCard({platform:'Instagram',sharedById:'123456789012345678',memberComment:comment});
  const parts=splitPostHeading(card.header);
  assert.ok(parts.length>1);
  assert.ok(parts.every(part=>part.length<=2000));
  assert.equal(parts.join(''),card.header);
  const boundaries=new Set([0,...Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(card.header),x=>x.index+x.segment.length)]);
  let offset=0;
  for(const part of parts) { offset+=part.length; assert.ok(boundaries.has(offset)); }
});

test('whitespace-only comments produce no blank comment section',()=>{
  assert.equal(formatMediaCard({platform:'X',sharedById:'123',memberComment:' \n\t'}).header,'X');
});

for(const failAt of [1,2,3]) test(`partial long-comment card is removed when send ${failAt+1} fails`,async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'social-rollback-'));
  const file=path.join(root,'photo.jpg'); await fs.writeFile(file,'original photo');
  const comment='🙂'.repeat(985)+'ok';
  const card=formatMediaCard({platform:'Instagram',sharedById:'123456789012345678',memberComment:comment,originalUrl:'https://example.com/source'});
  const outputs=[];
  const input={channel:{messages:{fetch:async id=>outputs.find(o=>o.id===id)},send:async payload=>{
    if(outputs.length===failAt) throw Error('simulated delivery failure');
    const out={id:`sent-${outputs.length}`,payload,delete:async()=>{out.deleted=true;}};outputs.push(out);return out;
  }}};
  try {
    await assert.rejects(uploadMedia(input,[{path:file}],card,root),/simulated delivery failure/);
    assert.equal(outputs.length,failAt); assert.ok(outputs.every(o=>o.deleted));
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test('empty or whitespace-only comments retain exactly one Shared by attribution in both renderers',()=>{
  for(const memberComment of [undefined,null,'',' \n\t']) {
    const options={platform:'X',sharedById:'123',creator:'official',handle:'official',originalDate:'2026-09-20T12:00:00Z',originalUrl:'https://x.com/a/status/1',memberComment};
    const card=formatMediaCard(options);
    assert.equal(card.header,'X');
    assert.equal(card.footer,'@official • Sep 20, 2026\nShared by <@123>');
    const payload=buildTextPostMessage({...options,text:'Original source text'});
    assert.equal(payload.content,'X');
    assert.equal(payload.embeds[0].data.fields.length,1);
    assert.equal(payload.embeds[0].data.fields[0].value,'Shared by <@123>');
  }
});
