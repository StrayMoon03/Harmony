const {requestText}=require('./common'),{policyFor}=require('./policy'),{parsePage}=require('./officialPage'),sonyMedia=require('./sonyMedia');
const normalized=s=>String(s).normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
async function enrich(item,{fetchImpl,budget,pageLimit=4}={}){
 const evidence=[],failures=[],visited=new Set([item.url]);
 const queue=(item.metadata?.links||[]).filter(u=>policyFor(u)&&!u.includes('youtube.com/')).map(url=>({url,parent:item.url,depth:1}));let fetched=0;
 while(queue.length&&fetched<pageLimit){
  const next=queue.shift();if(visited.has(next.url))continue;visited.add(next.url);
  if(budget&&(budget.remaining<=1||Date.now()>=budget.deadline)){failures.push('linked_detail_budget_pending');break;}fetched++;
  try{
   const sonyIndex=/^https:\/\/www\.sonymusic\.co\.jp\/artist\/StrayKids\/media\/?$/.test(next.url);
   const response=await requestText(sonyIndex?sonyMedia.endpoint():next.url,{fetchImpl,budget});let records;
   try{records=sonyIndex?sonyMedia.parseMedia(response.text).items:parsePage(response.text,next.url);
    if(sonyIndex&&records.length>1){const title=normalized(item.title);records=records.filter(r=>[r.metadata.publisher,r.metadata.programme].filter(Boolean).some(label=>title.includes(normalized(label))));
     if(!records.length)failures.push('linked_index_needs_record_match');
     const published=String(item.publishedAt||'').slice(0,10),future=/^\d{4}-\d{2}-\d{2}$/.test(published)?records.filter(r=>r.metadata.sourceDate>=published):[];if(future.length)records=future;
    }
   }catch(e){failures.push(e.message);continue;}
   for(const r of records){evidence.push({...next,title:r.title,...(sonyIndex?{mediaRecordId:r.id,recordUrl:r.url}:{}),text:r.summary.slice(0,10000),timingText:r.metadata.timingText.slice(0,10000),timezone:r.metadata.sourceTimezone});
    if(next.depth<2)for(const url of r.metadata.links)if(policyFor(url)&&!url.includes('youtube.com/')&&!visited.has(url))queue.push({url,parent:next.url,depth:next.depth+1});
   }
  }catch(e){if(e.retryAfterMs>0)throw e;failures.push(/^[a-z_0-9]+$/.test(e.message)?e.message:'linked_detail_unavailable');}
 }
 if(queue.length)failures.push('linked_detail_budget_pending');const meta=item.metadata||{};
 const linkedTiming=evidence.map(e=>`${e.title}\nAll times ${e.timezone||'unknown'}\n${e.timingText}\nAll times unknown`).join('\n');
 return {...item,metadata:{...meta,linkedEvidence:evidence,linkedFailures:[...new Set(failures)],baseTimingText:meta.baseTimingText||meta.timingText||item.summary,timingText:[meta.baseTimingText||meta.timingText||item.summary,linkedTiming].filter(Boolean).join('\n'),timingIncomplete:Boolean(meta.timingIncomplete||evidence.some(e=>e.text.length>=10000))}};
}
module.exports={enrich};
