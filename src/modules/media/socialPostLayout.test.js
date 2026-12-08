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
        assert.deepEqual(ids,['out-1','out-2']);
        assert.equal(outputs[0].payload.content,card.header);
        if (comment) assert.ok(card.header.endsWith(`\n**<@123>:** ${comment}`));
        else assert.doesNotMatch(card.header,/says:|\n/);
        assert.deepEqual(outputs[0].payload.allowedMentions,{parse:[]});
        assert.deepEqual(outputs.flatMap(o=>o.payload.files),paths);
        assert.deepEqual(outputs.flatMap(o=>o.bytes),paths.map((_,n)=>`original bytes ${n}`));
        const footer=outputs[1].payload;
        assert.equal(outputs[0].payload.embeds,undefined);
        assert.ok(outputs.every(out=>out.payload.files.length>0));
        assert.equal(footer.files.length,2);
        assert.equal(footer.embeds[0].data.description, '**@straykids**\nSep 20, 2026' + (comment ? '' : ' · Shared by <@123>'));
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
      assert.ok(embed.description.endsWith('**ORIGINAL CAPTION**\n\nOriginal source text'));
      assert.equal(embed.fields,undefined);
      assert.equal(embed.description.includes('Shared by <@123>'),!comment);
      assert.equal((JSON.stringify(payload).match(/<@123>/g)||[]).length,1);
      assert.equal(embed.timestamp,undefined);
      assert.ok(embed.description.startsWith('Sep 20, 2026'));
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

for(const failAt of [0,1,2,3]) test(`partial long-comment gallery is removed when send ${failAt+1} fails`,async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'social-rollback-'));
  // One overflow heading plus three media batches; the last includes attribution.
  const files=Array.from({length:23},(_,n)=>({path:path.join(root,`${n}.jpg`)}));
  await Promise.all(files.map(({path})=>fs.writeFile(path,'original photo')));
  const card=formatMediaCard({platform:'Instagram',sharedById:'123456789012345678',memberComment:'🙂'.repeat(985)+'ok',originalUrl:'https://example.com/source'});
  const outputs=[];
  const input={channel:{messages:{fetch:async id=>outputs.find(o=>o.id===id)},send:async payload=>{
    if(outputs.length===failAt) throw Error('simulated delivery failure');
    const out={id:`sent-${outputs.length}`,payload,delete:async()=>{out.deleted=true;}};outputs.push(out);return out;
  }}};
  try {
    await assert.rejects(uploadMedia(input,files,card,root),/simulated delivery failure/);
    assert.equal(outputs.length,failAt); assert.ok(outputs.every(o=>o.deleted));
    await assert.rejects(fs.access(root),{code:'ENOENT'});
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test('empty or whitespace-only comments retain exactly one Shared by attribution in both renderers',()=>{
  for(const memberComment of [undefined,null,'',' \n\t']) {
    const options={platform:'X',sharedById:'123',creator:'official',handle:'official',originalDate:'2026-09-20T12:00:00Z',originalUrl:'https://x.com/a/status/1',memberComment};
    const card=formatMediaCard(options);
    assert.equal(card.header,'X');
    assert.equal(card.footer,'**@official**\nSep 20, 2026 · Shared by <@123>');
    const payload=buildTextPostMessage({...options,text:'Original source text'});
    assert.equal(payload.content,'X');
    assert.equal(payload.embeds[0].data.fields,undefined);
    assert.ok(payload.embeds[0].data.description.includes('Shared by <@123>'));
  }
});

for (const platform of ['Facebook','Instagram','TikTok','Threads','X','YouTube']) {
  for (const memberComment of [null,'Look! ❤️🖤']) {
    test(`${platform}: ordinary uploaded video and attribution share one message (${memberComment ? 'comment' : 'no comment'})`,async()=>{
      const root=await fs.mkdtemp(path.join(os.tmpdir(),'social-grouped-'));
      const video=path.join(root,'original.mp4');
      const bytes=Buffer.from('unchanged source video');
      await fs.writeFile(video,bytes);
      const outputs=[];
      const card=formatMediaCard({platform,creator:'official',originalDate:'2026-12-08T12:00:00Z',originalUrl:'https://example.com/source',sharedById:'123',memberComment});
      try {
        const ids=await uploadMedia({channel:{send:async payload=>{
          assert.deepEqual(await fs.readFile(payload.files[0]),bytes);
          // Simulate a slow upload: there must be no later attribution send.
          await new Promise(resolve=>setTimeout(resolve,5));
          outputs.push(payload);return {id:'grouped'};
        }}},[{path:video}],card,root,{embedColor:0xff0000});
        assert.deepEqual(ids,['grouped']);
        assert.equal(outputs.length,1);
        const payload=outputs[0];
        assert.equal(payload.content,card.header);
        assert.deepEqual(payload.files,[video]);
        assert.equal(payload.embeds[0].data.description,card.footer);
        assert.equal(payload.embeds[0].data.color,0xff0000);
        assert.equal(payload.components[0].components[0].data.url,'https://example.com/source');
        assert.deepEqual(payload.allowedMentions,{parse:[]});
        assert.equal(payload.reply,undefined);
        assert.equal(payload.flags,undefined); // Keep legacy attachment/embed rendering.
        assert.equal((JSON.stringify(payload).match(/<@123>/g)||[]).length,1);
        if(memberComment) assert.equal(payload.content,`${card.header.split('\n')[0]}\n**<@123>:** ${memberComment}`);
        else assert.match(card.footer,/Shared by <@123>/);
      } finally {await fs.rm(root,{recursive:true,force:true});}
    });
  }
}

for (const count of [1,10,11,20]) test(`${count}-photo gallery has no separate attribution message and preserves every attachment`,async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'social-boundary-'));
  const files=Array.from({length:count},(_,n)=>({path:path.join(root,`${n}.jpg`)}));
  await Promise.all(files.map(({path},n)=>fs.writeFile(path,`photo ${n}`)));
  const outputs=[];
  try {
    const card=formatMediaCard({platform:'Instagram',sharedById:'123',originalUrl:'https://example.com/source'});
    await uploadMedia({channel:{send:async payload=>{outputs.push(payload);return {id:String(outputs.length)};}}},files,card,root);
    assert.equal(outputs.length,Math.ceil(count/10));
    assert.ok(outputs.every(out=>out.files.length>0 && out.files.length<=10));
    assert.deepEqual(outputs.flatMap(out=>out.files),files.map(file=>file.path));
    assert.equal(outputs[0].content,card.header);
    assert.equal(outputs.filter(out=>out.content).length,1);
    assert.equal(outputs.filter(out=>out.embeds).length,1);
    assert.equal(outputs.at(-1).embeds[0].data.description,card.footer);
    assert.equal(outputs.at(-1).components.length,1);
    assert.ok(outputs.slice(0,-1).every(out=>out.components===undefined));
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test('overflow member comment stays complete before media with attribution on that same media message',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'social-overflow-'));
  const file=path.join(root,'photo.jpg');await fs.writeFile(file,'photo');
  const card=formatMediaCard({platform:'Instagram',creator:'official',sharedById:'123456789012345678',memberComment:'🙂'.repeat(985)+'ok'});
  const outputs=[];
  try {
    await uploadMedia({channel:{send:async payload=>{outputs.push(payload);return {id:String(outputs.length)};}}},[{path:file}],card,root);
    assert.equal(outputs.length,splitPostHeading(card.header).length);
    assert.equal(outputs.map(out=>out.content).join(''),card.header);
    assert.ok(outputs.every(out=>out.content.length<=2000));
    assert.ok(outputs.slice(0,-1).every(out=>!out.files && !out.embeds));
    assert.deepEqual(outputs.at(-1).files,[file]);
    assert.equal(outputs.at(-1).embeds[0].data.description,card.footer);
    assert.deepEqual(outputs.at(-1).components,[]);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test('legacy string cards keep their original upload and mention policy',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'social-legacy-'));
  const file=path.join(root,'photo.jpg');await fs.writeFile(file,'photo');
  const outputs=[];
  try {
    await uploadMedia({channel:{send:async payload=>{outputs.push(payload);return {id:'legacy'};}}},[{path:file}],'Original legacy card',root);
    assert.equal(outputs.length,1);
    assert.equal(outputs[0].content,undefined);
    assert.equal(outputs[0].embeds[0].data.description,'Original legacy card');
    assert.equal(outputs[0].components,undefined);
    assert.deepEqual(outputs[0].allowedMentions,{repliedUser:false});
  } finally {await fs.rm(root,{recursive:true,force:true});}
});
