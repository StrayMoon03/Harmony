const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  MessageFlags,
} = require("discord.js");

const {
  findInstagramLinks,
  extractInstagramId,
} = require("../modules/media/instagram");
const {
  isInstagramShareLink,
  resolveInstagramShareUrl,
} = require("../modules/media/instagramShare");
const {
  findFacebookLinks,
  extractFacebookId,
  isFacebookShareAlias,
} = require("../modules/media/facebook");
const {
  normalizeFacebookUrl,
} = require("../modules/media/facebookNormalize");
const {
  findTikTokLinks,
  extractTikTokId,
} = require("../modules/media/tiktok");
const {
  normalizeTikTokUrl,
} = require("../modules/media/tiktokNormalize");
const {
  findXLinks,
  extractXId,
} = require("../modules/media/x");
const {
  findYouTubeLinks,
  extractYouTubeId,
} = require("../modules/media/youtube");
const {
  findThreadsLinks,
  extractThreadsId,
} = require("../modules/media/threads");
const shareStore = require("../stores/shareStore");

const INVALID_LINK_MESSAGE = "I couldn’t recognize that link. Please use an Instagram, Facebook, TikTok, X, YouTube, or Threads post link.";

const data = new SlashCommandBuilder()
  .setName("harmony-forget")
  .setDescription("Allow a previously shared social post to be shared again")
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addStringOption((option) =>
    option
      .setName("link")
      .setDescription("The Instagram, Facebook, TikTok, X, YouTube, or Threads link")
      .setRequired(true)
  );

async function resolveShareKey(input) {
  const instagramUrl = findInstagramLinks(input)[0];
  if (instagramUrl) {
    // Share links are resolved to the real shortcode so they match the key
    // the normal share flow stored.
    const resolvedUrl = isInstagramShareLink(instagramUrl)
      ? await resolveInstagramShareUrl(instagramUrl)
      : instagramUrl;
    return {
      platform: "instagram",
      mediaId: extractInstagramId(resolvedUrl),
    };
  }

  const facebookUrl = findFacebookLinks(input)[0];
  if (facebookUrl) {
    // The normal share flow keeps verified Facebook /share aliases as-is so
    // browser retrieval can resolve them within the lifecycle budget. Use the
    // same key here; resolving first would produce a different media ID.
    const normalizedUrl = isFacebookShareAlias(facebookUrl)
      ? facebookUrl
      : await normalizeFacebookUrl(facebookUrl);
    return {
      platform: "facebook",
      mediaId:
        extractFacebookId(normalizedUrl) ||
        extractFacebookId(facebookUrl) ||
        `url:${normalizedUrl}`,
    };
  }

  const tiktokUrl = findTikTokLinks(input)[0];
  if (tiktokUrl) {
    const normalizedUrl = await normalizeTikTokUrl(tiktokUrl);
    return {
      platform: "tiktok",
      mediaId: extractTikTokId(normalizedUrl),
    };
  }

  const xUrl = findXLinks(input)[0];
  if (xUrl) {
    return {
      platform: "x",
      mediaId: extractXId(xUrl),
    };
  }

  const youtubeUrl = findYouTubeLinks(input)[0];
  if (youtubeUrl) {
    return {
      platform: "youtube",
      mediaId: extractYouTubeId(youtubeUrl),
    };
  }

  const threadsUrl = findThreadsLinks(input)[0];
  if (threadsUrl) {
    return {
      platform: "threads",
      mediaId: extractThreadsId(threadsUrl),
    };
  }

  return null;
}

async function forgetSharedPost(input, guildId) {
  const key = await resolveShareKey(input);
  if (!key || !key.mediaId) return { status: "invalid", key: null };
  const removed = shareStore.remove(key.platform, key.mediaId, guildId);
  return { status: removed ? "removed" : "not_found", key };
}

async function execute(interaction) {
  await interaction.deferReply({
    flags: MessageFlags.Ephemeral,
  });

  const link = interaction.options.getString("link", true).trim();

  try {
    const result = await forgetSharedPost(link, interaction.guildId);

    if (result.status === "invalid") {
      await interaction.editReply({
        content: INVALID_LINK_MESSAGE,
      });
      return;
    }

    await interaction.editReply({
      content: result.status === "removed"
        ? "That post has been removed from Harmony’s memory and can be shared again."
        : "Harmony doesn’t currently have that post saved in her memory.",
    });
  } catch (error) {
    console.error("Harmony forget command error:", error);

    await interaction.editReply({
      content:
        "I couldn’t remove that post from Harmony’s memory. Please check the Railway logs.",
    }).catch(() => {});
  }
}

module.exports = {
  data,
  execute,
  resolveShareKey,
  forgetSharedPost,
  INVALID_LINK_MESSAGE,
};
