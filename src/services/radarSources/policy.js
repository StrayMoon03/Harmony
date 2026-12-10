// Public publisher families only; user URLs cannot widen the network policy.
const POLICIES={
 'straykids.jype.com':{path:/^\/(?:notice(?:\/|$)|schedule(?:\/|$)|api\/schedules$)/,timezone:'Asia/Seoul'},
 'www.sonymusic.co.jp':{path:/^\/(?:artist\/StrayKids\/(?:info|media|live)(?:\/|$)|json\/v2\/artist\/StrayKids\/)/,timezone:'Asia/Tokyo'},
 'www.straykidsjapan.com':{path:/^\/(?:info|media|live)\//,timezone:'Asia/Tokyo'},
 'www.youtube.com':{path:/^\/(?:watch$|feeds\/videos\.xml$)/},
 'www.mjtv.jp':{path:/^\/straykids\/?$/,timezone:'Asia/Tokyo'},
 'www.m-on.jp':{path:/^\/(?:special|program)\//,timezone:'Asia/Tokyo'},
 'www.wowow.co.jp':{path:/^\/detail\//,timezone:'Asia/Tokyo'},
 'www.fujitv.co.jp':{path:/^\/(?:FNS|talkqueens|star)\//,timezone:'Asia/Tokyo'},
 'www.tbs.co.jp':{path:/^\/tv\//,timezone:'Asia/Tokyo'},
 'mnetjp.com':{path:/^\/program\//,timezone:'Asia/Tokyo'},
};
function policyFor(value){try{const u=new URL(value),p=POLICIES[u.hostname];return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&p?.path.test(u.pathname)?p:null;}catch{return null;}}
module.exports={policyFor};
