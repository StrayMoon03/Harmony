const { requestIdentity, evidenceFrom, fallbackMethods } = require('./socialPostRetrieval');
const { createTranslator, CJK, hash } = require('./socialPostTranslation');
const { createCache } = require('../stores/socialPostInformationCache');
const { present, fit } = require('./socialPostPresentation');

async function bounded(work, ms, parent) {
  const controller = new AbortController();
  let timer;
  const abort = () => controller.abort();
  if(parent?.aborted)throw Error('enrichment_aborted');
  parent?.addEventListener('abort',abort,{once:true});
  const stopped = new Promise((_,reject)=>{
    controller.signal.addEventListener('abort',()=>reject(Error('enrichment_timeout')),{once:true});
    timer=setTimeout(()=>controller.abort(),ms);
  });
  try { return await Promise.race([Promise.resolve().then(()=>work(controller.signal)),stopped]); }
  finally { clearTimeout(timer);parent?.removeEventListener('abort',abort);controller.abort(); }
}

function createService({ cache=createCache(), translator=createTranslator(), methods=fallbackMethods,
  clock=Date.now, budgetMs=6000, attemptMs=1400, translationMs=2000,
  log=reason=>console.warn('[social information]',reason.platform,reason.code) }={}) {
  const pending=new Map();let active=0;
  function report(platform,code) { try {log({platform,code});}catch{} }
  async function enrich(input) {
    const platform=String(input.platform||'').toLowerCase();
    const target=requestIdentity(platform,input.url);
    if(!target) {report(platform,'source_identity_unavailable');return null;}
    if(active>=4) {report(platform,'enrichment_busy');return null;}
    active++;
    const started=clock();
    let evidence=null;
    try {
      try {evidence=evidenceFrom(input.metadata?._raw || input.metadata,target,'primary-metadata');}catch{report(platform,'metadata_invalid');}
      if(!evidence&&input.metadata)report(platform,'primary_text_unverified');
      const browser=evidenceFrom(input.postInformation,target,'verified-browser-caption');
      if(!browser&&input.postInformation)report(platform,'browser_text_unverified');
      if(browser&&(!evidence||evidence.excerpt||!browser.excerpt))evidence=browser;
      // Threads' existing exact-post text-only contract checks post code and author.
      if(!evidence && !target.alias && platform==='threads' && input.textPost?.text) evidence=evidenceFrom({
        code:target.id,text:input.textPost.text,truncated:input.textPost.text.length>=10000,
      },target,'verified-threads-text');
      let expectedId=evidence?.postId||target.id;
      if(!evidence||evidence.excerpt) {
        for(const method of methods(target)) {
          if(input.signal?.aborted)break;
          const remaining=budgetMs-(clock()-started)-translationMs;
          if(remaining<=0)break;
          try {
            const found=await bounded(method,Math.min(attemptMs,remaining),input.signal);
            if(!found)report(platform,`${method.name||'fallback'}_no_verified_text`);
            if(found && found.platform===platform && (!expectedId||found.postId===expectedId) && (!evidence || !found.excerpt || found.text.length>evidence.text.length)) { evidence=found;expectedId=found.postId; }
          }catch(error){
            const kind=error.code==='ENOENT'?'tool_missing':error.name==='SyntaxError'?'invalid_json':error.message==='enrichment_timeout'?'timeout':'unavailable';
            report(platform,`${method.name||'fallback'}_${kind}`);
          }
          if(evidence&&!evidence.excerpt)break;
        }
      }
      if(!evidence) {report(platform,'verified_text_unavailable');return null;}
      const key=hash(JSON.stringify(['social-v1',platform,evidence.postId,evidence.text,translator.identity()]));
      let row;
      try {row=cache.get(key);}catch{report(platform,'cache_read_failed');}
      if(row) {
        if(row.english)return {evidence,english:row.english};
        report(platform,row.reason||'cached_translation_failure');return null;
      }
      if(pending.has(key))return await pending.get(key);
      const job=(async()=>{
        let english,reason=null;
        try {
          english=CJK.test(evidence.text) ? await bounded(signal=>translator.translate(evidence.text,{
            signal,reserve:characters=>cache.reserve(characters),
          }),Math.max(1,Math.min(translationMs,budgetMs-(clock()-started))),input.signal) : evidence.text;
          if(typeof english!=='string'||!english.trim()||english.length>30000)throw Error('translator_response_invalid');
        }catch(error){reason=/^(?:translator_|translation_|enrichment_)[a-z_0-9]+$/.test(error.message)?error.message:'translation_failed';report(platform,reason);}
        try {cache.put(key,evidence,english||null,reason);}catch{report(platform,'cache_write_failed');}
        return english ? {evidence,english} : null;
      })();
      pending.set(key,job);
      try {return await job;}finally{pending.delete(key);}
    }catch{report(platform,'enrichment_failed');return null;}
    finally{active--;}
  }
  return { enrich };
}
const service=createService();

async function enrichCard(card,source,enrich=service.enrich) {
  // In-place presentation addition only. Never sends/edits Discord messages or media.
  try {
    const result=await enrich(source);if(!result)return;
    const note=source.footerNote;
    const suffix=note&&card.footer.endsWith(note)?note:'';
    const base=suffix?card.footer.slice(0,-suffix.length).trimEnd():card.footer;
    // Reserve space for the existing attribution and media note, including streaming copy.
    const room=Math.min(2800,3900-card.footer.length-2);
    if(room<100)return;
    card.footer=[base,present(result.evidence,result.english,room),suffix].filter(Boolean).join('\n');
  }catch{} // Even formatting/cache/provider defects must leave the share intact.
}
async function enrichTextCard(payload,source,enrich=service.enrich) {
  // English text-only posts already show their original body. Do not duplicate it.
  if(!CJK.test(source.textPost?.text||''))return;
  try {
    const result=await enrich(source);if(!result)return;
    const embed=payload.embeds[0];
    const data=embed.data;
    const used=(data.description||'').length+(data.author?.name||'').length+
      (data.fields||[]).reduce((n,f)=>n+f.name.length+f.value.length,0);
    const limit=Math.min(1024,5900-used-30);if(limit<100)return;
    embed.addFields({name:'Original post · English',value:fit(present(result.evidence,result.english,limit),limit)});
  }catch{}
}
module.exports={createService,bounded,enrichCard,enrichTextCard};
