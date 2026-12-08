const { createHash } = require('node:crypto');
const cheerio = require('cheerio');
const hash = value => createHash('sha256').update(value).digest('hex');
const CJK = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const escape = text => text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
// Literal facts/names survive translation. Markers are checked before restoration.
const KEEP = /https?:\/\/[^\s<>]+|\b(?:Stray Kids|Bang Chan|Lee Know|Changbin|Hyunjin|Felix|Seungmin|I\.N|HAN|SKZ|STAY|KST|JST|UTC|GMT|EST|EDT|ET|CST|CDT|PST|PDT)\b|스트레이\s*키즈|ストレイキッズ|[#@](?:한|ハン)(?!\p{L})|방찬|리노|창빈|현진|필릭스|승민|아이엔|バンチャン|リノ|チャンビン|ヒョンジン|フィリックス|スンミン|アイエン|\d+(?:[.:/+-]\d+)*/giu;
function protect(text) {
  const values = [];
  const masked = text.replace(KEEP, value => {
    const token = `HARMONYKEEP${String(values.length).padStart(4,'0')}END`;
    values.push({ token, value }); return token;
  });
  const html = escape(masked).replace(/HARMONYKEEP\d{4}END/g, token => `<span class="notranslate">${token}</span>`).replace(/\n/g,'<br>');
  return { html, values };
}
function restore(html, values) {
  const $ = cheerio.load(html, null, false);
  $('br').replaceWith('\n');
  let text = $.root().text();
  for (const { token } of values) if (text.split(token).length !== 2) throw Error('translation_fact_marker');
  const residue = values.reduce((s,{token})=>s.replace(token,''),text);
  if (/HARMONYKEEP|\d/.test(residue)) throw Error('translation_added_fact');
  // Do not publish a partly translated Korean/Japanese body as English.
  if (CJK.test(residue)) throw Error('translation_incomplete');
  for (const { token, value } of values) text = text.replace(token,()=>value);
  return text.trim();
}

function createTranslator({ env = process.env, fetchImpl = globalThis.fetch, clock = Date.now } = {}) {
  let active = 0, cooldown = 0;
  const calls = [];
  return {
    identity() { return env.AZURE_TRANSLATOR_KEY ? hash(env.AZURE_TRANSLATOR_KEY).slice(0,16) : 'unavailable'; },
    async translate(text, { signal, reserve }) {
      if (!CJK.test(text)) return text;
      if (!env.AZURE_TRANSLATOR_KEY) throw Error('translator_unavailable');
      const input = protect(text);
      // Separate paragraphs/sentences let Azure autodetect each language in mixed posts.
      const parts=input.html.split(/<br>|(?<=[。！？])|(?<=[.!?])\s+/u).filter(s=>s.trim());
      if(input.html.length>45000||parts.length>128)throw Error('translator_input_size');
      while (calls.length && calls[0].at <= clock()-60000) calls.shift();
      if (active >= 2 || calls.length >= 20 || calls.reduce((n,v)=>n+v.chars,0) + input.html.length > 20000 || clock() < cooldown) throw Error('translator_rate_limit');
      if (!reserve(input.html.length)) throw Error('translator_daily_budget');
      calls.push({at:clock(),chars:input.html.length});
      active++;
      try {
        const response = await fetchImpl('https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&to=en&textType=html', {
          method:'POST', redirect:'error', signal,
          headers:{'Content-Type':'application/json; charset=UTF-8','Ocp-Apim-Subscription-Key':env.AZURE_TRANSLATOR_KEY,
            ...(env.AZURE_TRANSLATOR_REGION ? {'Ocp-Apim-Subscription-Region':env.AZURE_TRANSLATOR_REGION} : {})},
          body:JSON.stringify(parts.map(Text=>({Text}))),
        });
        if (!response.ok) {
          if ([401,403,429].includes(response.status) || response.status>=500) {
            const header=response.headers?.get('retry-after');
            const seconds=Number(header);
            const retry=Number.isFinite(seconds)?seconds*1000:Date.parse(header)-clock();
            cooldown=clock()+Math.max(60000,Number.isFinite(retry)?retry:60000);
          }
          throw Error(`translator_http_${response.status}`);
        }
        let size=0; const chunks=[];
        for await(const chunk of response.body) {size+=chunk.byteLength;if(size>131072)throw Error('translator_response_size');chunks.push(chunk);}
        const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!Array.isArray(data)||data.length!==parts.length) throw Error('translator_response_invalid');
        const translated=data.map(row=>row?.translations?.find(value=>value.to==='en')?.text);
        if(translated.some(text=>typeof text!=='string'||!text.trim()))throw Error('translator_response_invalid');
        const html=translated.join('\n');
        if(html.length>60000)throw Error('translator_response_invalid');
        return restore(html,input.values);
      } finally { active--; }
    },
  };
}
module.exports = { createTranslator, protect, restore, CJK, hash };
