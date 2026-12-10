const cheerio=require('cheerio');
const {plainText,timingContent,contentLinks,contentDigest,requestText}=require('./common');
const {policyFor}=require('./policy');
function parsePage(html,url){
 const $=cheerio.load(html);$('script,style,noscript,nav,header,footer,form').remove();
 const root=$('main,article,.article-content,#main').first();if(!root.length)throw Error('official_page_shape_changed');
 const records=root.find('[data-event-id],.media-item,.mediaItem,.media-list > li,.media_list > li');
 const blocks=records.length?records.toArray().map(e=>$(e)):[root];
 return blocks.slice(0,50).map(block=>{
  const title=block.find('h1,h2,h3,.title,.tit').first().text().trim()||$('h1').first().text().trim(),summary=plainText(block.html());
  if(!title||!summary||!/Stray\s*Kids|ストレイキッズ|스트레이\s*키즈|SKZ/i.test(title+' '+summary))return null;
  const links=contentLinks(block.html(),url),detail=links.find(l=>policyFor(l)&&l!==url),id=block.attr('data-event-id')||detail||(!records.length?url:null);if(!id)return null;
  return {id,url:records.length?detail||url:url,aliases:[],title,summary,publishedAt:null,metadata:{...timingContent(block.html()),links,sourceTimezone:/^https:\/\/(?:www\.)?(?:mjtv\.jp|m-on\.jp|wowow\.co\.jp|fujitv\.co\.jp|tbs\.co\.jp|mnetjp\.com)\//.test(url)?policyFor(url)?.timezone||null:null,bodyHash:contentDigest(summary),evidenceUrl:url}};
 }).filter(Boolean);
}
async function fetchItems({source,fetchImpl,budget}){
 const response=await requestText(source.source_url,{fetchImpl,budget}),items=parsePage(response.text,source.source_url);
 if(!items.length)throw Error('official_records_unavailable');
 return {items,limitation:'Public HTML only; image/login/JavaScript-only schedules need verification. Unspecified reruns remain unknown.'};
}
module.exports={key:'official-page',parsePage,fetchItems};
