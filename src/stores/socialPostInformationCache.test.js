const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createCache}=require('./socialPostInformationCache');
test('cache retains original evidence across reopening, expires failures sooner and bounds records',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'social-evidence-')),filename=path.join(dir,'cache.sqlite');
  let now=1000,cache=createCache({filename,clock:()=>now});
  try {
    cache.put('body-hash',{text:'공연 2027-06-18',postId:'123'},'Concert 2027-06-18');cache.close();
    cache=createCache({filename,clock:()=>now});
    assert.equal(cache.get('body-hash').evidence.text,'공연 2027-06-18');
    assert.equal(cache.get('body-hash').english,'Concert 2027-06-18');
    cache.put('failure',{text:'공연'},null,'translator_unavailable');
    now+=61000;assert.equal(cache.get('failure'),undefined);assert.ok(cache.get('body-hash'));
    for(let n=0;n<520;n++){now++;cache.put(`key${n}`,{text:'Evidence'},'English');}
    assert.equal(cache.get('key0'),undefined);assert.ok(cache.get('key519'));
    assert.equal(fs.statSync(filename).mode&0o777,0o600);
  }finally{cache.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test('daily character budget survives reopening and resets only on next UTC day',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'social-budget-')),filename=path.join(dir,'cache.sqlite');
  let now=Date.parse('2026-12-08T12:00:00Z'),cache=createCache({filename,clock:()=>now});
  try{
    assert.ok(cache.reserve(99999));cache.close();cache=createCache({filename,clock:()=>now});
    assert.equal(cache.reserve(2),false);assert.ok(cache.reserve(1));
    now+=86400000;assert.ok(cache.reserve(100000));assert.equal(cache.reserve(1),false);
  }finally{cache.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test('default cache is separate from the existing Harmony database and rejects invalid budgets',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'social-isolated-')),primary=path.join(dir,'harmony.sqlite');
  const previous=process.env.HARMONY_DB_PATH;process.env.HARMONY_DB_PATH=primary;
  fs.writeFileSync(primary,'Existing data must stay byte-for-byte unchanged');
  const cache=createCache();
  try{
    cache.put('fixture',{text:'Original'},'English');
    assert.equal(fs.readFileSync(primary,'utf8'),'Existing data must stay byte-for-byte unchanged');
    assert.ok(fs.existsSync(path.join(dir,'social-post-information.sqlite')));
    for(const n of [-1,NaN,Infinity,0,0.5,100001])assert.equal(cache.reserve(n),false);
  }finally{cache.close();if(previous===undefined)delete process.env.HARMONY_DB_PATH;else process.env.HARMONY_DB_PATH=previous;fs.rmSync(dir,{recursive:true,force:true});}
});
