const { XMLParser, XMLValidator } = require("fast-xml-parser");
const { requestText, conditionalHeaders, contentDigest, publicUrl } = require("./common");
const { extractYouTubeId } = require("../../modules/media/youtube");
// Verified from the official @StrayKids page's canonical channel link, 2026-11-18.
const accountId = "UC9rMiEjNaCSsebs31MRDCRA";
const url = "https://www.youtube.com/feeds/videos.xml?channel_id=" + accountId;
function validTimestamp(value) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}
function parseFeed(xml, channelId = accountId) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error("youtube_feed_invalid_xml");
  const data = new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(xml);
  const feedChannelId = data.feed?.["yt:channelId"];
  if (!data.feed || ![channelId, channelId.replace(/^UC/, "")].includes(feedChannelId)) {
    throw new Error("youtube_feed_channel_mismatch");
  }
  const entries = data.feed.entry ? [].concat(data.feed.entry) : [];
  return entries.map((entry) => {
    const id = String(entry["yt:videoId"] || "");
    if (entry["yt:channelId"] !== channelId || extractYouTubeId("https://www.youtube.com/watch?v=" + id) !== id) {
      throw new Error("youtube_video_identity_invalid");
    }
    return {
      id, url: "https://www.youtube.com/watch?v=" + id,
      aliases: ["https://youtu.be/" + id], title: String(entry.title || "Official Stray Kids upload"),
      summary: String(entry["media:group"]?.["media:description"] || ""),
      publishedAt: validTimestamp(entry.published), updatedAt: validTimestamp(entry.updated),
      metadata: {
        timingText: String(entry["media:group"]?.["media:description"] || "").slice(0, 60000),
        timingIncomplete: String(entry["media:group"]?.["media:description"] || "").length > 60000,
        channelId, links: ["https://www.youtube.com/watch?v=" + id],
        images: [publicUrl(entry["media:group"]?.["media:thumbnail"]?.["@_url"])].filter(Boolean),
        bodyHash: contentDigest(entry["media:group"]?.["media:description"] || ""),
      },
    };
  });
}
async function fetchItems({ source, since, fetchImpl, budget }) {
  const result = await requestText(source.source_url, { fetchImpl, budget, headers: conditionalHeaders(source) });
  if (result.status === 304) return { notModified: true };
  const entries=parseFeed(result.text,source.account_id);let watched=0;
  for(const item of entries) {
    if(watched>=2 || budget && budget.remaining<=1)break;
    if(!/premiere|livestream|live[- ]stream|生配信|プレミア|생방송/i.test(item.title+' '+item.summary))continue;
    watched++;
    try {const page=await requestText(item.url,{fetchImpl,budget});const scheduled=require('./youtubeSchedule').scheduledTiming(page.text,item.id,source.account_id);
      if(scheduled)item.metadata={...item.metadata,scheduledBroadcast:scheduled,timingText:item.metadata.timingText+'\n'+scheduled.timingText};
      else item.metadata.scheduleLimitation='youtube_schedule_not_verified';
    }catch(error){if(error.retryAfterMs>0)throw error;item.metadata.scheduleLimitation='youtube_schedule_unavailable';}
  }
  const dates = entries.map((item) => item.publishedAt).filter(Boolean).sort();
  const coverage = dates[0] && dates[0] <= since;
  return {
    items: entries.filter((item) => !item.publishedAt || item.publishedAt >= since || item.updatedAt >= since),
    etag: result.etag, lastModified: result.lastModified,
    cursor: entries[0]?.id || source.cursor,
    limitation: [coverage?null:"YouTube feed history does not establish full requested coverage. No API catch-up is enabled.",...new Set(entries.map(i=>i.metadata.scheduleLimitation).filter(Boolean))].filter(Boolean).join(' ') || null,
  };
}
module.exports = {
  key: "youtube-uploads", accountId, url,
  accountMetadata: { currentUrl: "https://www.youtube.com/@StrayKids", verifiedAt: "2026-11-18", verification: "official channel canonical link" },
  parseFeed, fetchItems,
};
