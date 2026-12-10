const {policyFor}=require('./policy'),youtube=require('./youtubeUploads');
function definition(value){
 const u=new URL(value);if(!policyFor(u.href)||u.hash||u.href.length>512)throw Error('Use a supported public official source URL.');
 if(u.hostname==='www.youtube.com'){
  if(u.pathname!=='/feeds/videos.xml'||u.searchParams.get('channel_id')!==youtube.accountId||[...u.searchParams].length!==1)throw Error('This channel has not been verified in the official-source registry.');return youtube;
 }
 u.searchParams.sort();const key=u.hostname==='straykids.jype.com'&&u.pathname==='/schedule'?'jype-schedule':u.hostname==='www.sonymusic.co.jp'&&/\/media\/?$/.test(u.pathname)?'sony-media':'official-page';
 return {key,accountId:u.href,url:u.href,accountMetadata:{verification:'reviewed public publisher policy',timezone:policyFor(u.href).timezone||null}};
}
module.exports={definition};
