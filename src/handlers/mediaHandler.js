const {
  isHandledMediaTimeout,
  withMediaLifecycle,
  sendStandaloneNotice,
  deleteOriginalAfterSuccess,
  suppressOriginalEmbeds,
} = require("../modules/media/messageLifecycle");
const FACEBOOK_LIFECYCLE_CUTOFF_MS = 90000;
const INSTAGRAM_LIFECYCLE_CUTOFF_MS = 120000;
const THREADS_LIFECYCLE_CUTOFF_MS = 90000;
// X posts can carry up to 20 videos/photos; yt-dlp fetches each entry in
// sequence, so multi-video posts routinely need more than the 20s default.
const X_LIFECYCLE_CUTOFF_MS = 90000;
const fs = require("node:fs/promises");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");
const { getMediaInfo } = require("../services/ytDlp");
const { buildYouTubeCard, maskedYouTubeLink } = require("../modules/media/youtubeSharePresentation");
const { displayFromSource } = require("../services/socialPostRetrieval");
const { mergeDisplayMetadata } = require('../services/socialPostAttribution');
const { enrichCard, enrichTextCard } = require("../services/socialPostInformation");
const { downloadMedia } = require("../modules/media/downloader");
const {
  downloadFacebookMedia,
} = require("../modules/media/facebookDownloader");
const {
  downloadTikTokMedia,
  shouldKeepOriginalTikTokPreview,
  requiresTikTokStreamingFallback,
  getTikTokUploadOptions,
} = require("../modules/media/tiktokDownloader");
const { classify } = require("../modules/media/classifier");
const { formatMediaCard, extractOriginalDate, splitPostHeading } = require("../modules/media/formatter");
const { buildTextPostMessage } = require("../modules/media/textPostCard");
const { extractMemberComment } = require("../modules/media/memberComment");
const { platformHeart } = require("../modules/media/emojiConfig");
const { uploadMedia } = require("../modules/media/uploader");
const {
  findInstagramLinks,
  extractInstagramId,
  findInstagramPreviewUrl,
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
  isTikTokLiveUrl,
} = require("../modules/media/tiktok");
const {
  normalizeTikTokUrl,
} = require("../modules/media/tiktokNormalize");
const {
  createTikTokTiming,
  asStepRunner,
} = require("../modules/media/tiktokTiming");
const {
  findXLinks,
  extractXId,
} = require("../modules/media/x");
const {
  downloadXMedia,
} = require("../modules/media/xDownloader");
const {
  findYouTubeLinks,
  extractYouTubeId,
  isYouTubeShort,
} = require("../modules/media/youtube");
const {
  downloadYouTubeMedia,
  shouldKeepOriginalYouTubePreview,
} = require("../modules/media/youtubeDownloader");
const {
  findThreadsLinks,
  extractThreadsId,
  matchesThreadsPreview,
} = require("../modules/media/threads");
const {
  downloadThreadsMedia,
} = require("../modules/media/threadsDownloader");
const { resolveCreator } = require("../modules/media/creator");
const shareStore = require("../stores/shareStore");
const { formatDiscordTimestamp } = require("../utils/discordTimestamp");
const { logMediaError } = require("../services/errorInboxService");
const { publicFailureText } = require("../services/mediaErrorReasons");
const { recordSocialSuccess, recordSocialAuthFailure } = require("../services/operationsStatusService");

function recordMediaHealth(platform, result) {
  const hasAuthFailure = ["session", "owner"].includes(result?.socialAuthFailureKind);
  if (hasAuthFailure) {
    recordSocialAuthFailure(platform, new Date().toISOString(), result.socialAuthFailureKind, result.socialAuthFailureCategory);
  }
  if (!hasAuthFailure) {
    recordSocialSuccess(platform, new Date().toISOString(), { authenticated: result?.authenticated === true });
  }
}

function buildSuccessfulCard(message, processedUrl, options, metadata) {
  if (options.platform === "YouTube") return buildYouTubeCard(message, options.originalUrl, metadata);
  const preservation = extractMemberComment(message.content, processedUrl);
  return {
    cardText: formatMediaCard({
      ...options,
      displayMetadata: mergeDisplayMetadata(displayFromSource(options.platform, options.originalUrl, metadata),options.displayMetadata),
      sharedById: message.author.id,
      memberComment: preservation.comment,
    }),
    safeToDelete: preservation.safeToDelete,
  };
}

/**
 * Posts Harmony's text card for a text-only post and records the share.
 * This is a success path: no error inbox entry or failure notice.
 * textPost must come from the exact, verified post.
 */
async function sendTextPostCard(message, lifecycle, {
  platform,
  platformName,
  mediaId,
  originalUrl,
  textPost,
  creator: storedCreator,
  metadata,
  postInformation,
  displayMetadata,
}) {
  const preservation = extractMemberComment(message.content, originalUrl);
  const payload = buildTextPostMessage({
    platform: platformName,
    text: textPost.text,
    displayName: textPost.displayName,
    handle: textPost.handle,
    avatarUrl: textPost.avatarUrl,
    displayMetadata: mergeDisplayMetadata(displayFromSource(platform, originalUrl, metadata),displayMetadata),
    originalUrl,
    originalDate: textPost.originalDate,
    sharedById: message.author.id,
    memberComment: preservation.comment,
  });
  await lifecycle.markRetrieved();
  await enrichTextCard(payload, { platform, url: originalUrl, metadata, postInformation, displayMetadata, textPost, signal: lifecycle.signal });
  const outputs = [];
  const headings = splitPostHeading(payload.content);
  try {
    for (const content of headings.slice(0, -1)) {
      outputs.push(await message.channel.send({ content, allowedMentions: payload.allowedMentions }));
    }
    outputs.push(await message.channel.send({ ...payload, content: headings.at(-1) }));
  } catch (error) {
    for (const output of outputs) await output.delete?.().catch(() => {});
    throw error;
  }
  const sent = outputs.at(-1);
  await deleteOriginalAfterSuccess(message, outputs.map(output => output.id), preservation.safeToDelete);
  const creator = storedCreator || (textPost.handle
    ? `@${String(textPost.handle).replace(/^@+/, "")}`
    : "Unknown creator");
  shareStore.insert({
    platform,
    mediaId,
    creator,
    sharedBy: message.member?.displayName ?? message.author.username,
    sharedById: message.author.id,
    messageId: sent.id,
    channelId: message.channel.id,
    guildId: message.guild?.id ?? null,
    url: originalUrl,
  });
  console.log(`${platformName} text-only post shared as a text card.`);
  return sent;
}

/**
 * Format a friendly "already shared" reply.
 *
 * @param {{ shared_by: string, shared_at: string }} record
 * @returns {string}
 */
function formatAlreadySharedReply(record, platform) {
  const dateLine = formatDiscordTimestamp(record.shared_at).replace(/:f>$/, ":D>");
  const member = record.shared_by_id
    ? `<@${record.shared_by_id}>`
    : `@${String(record.shared_by || "member").replace(/^@/, "")}`;
  return [
    "Already shared!",
    `By ${member} • ${dateLine}`,
    `Thank you, ${platformHeart(platform)} Harmony`,
  ].join("\n");
}

async function sendAlreadyShared(message, record, platform) {
  return sendStandaloneNotice(
    message,
    formatAlreadySharedReply(record, platform),
    "thanks",
    { autoDeleteMs: 5000 }
  );
}

/**
 * Sends the duplicate response before considering cleanup of the newly
 * submitted message. Only a link-only message is safe to delete; comments
 * and ambiguous text remain untouched so member-authored content cannot be
 * lost.
 */
async function sendAlreadySharedAndCleanup(message, record, platform, processedUrl) {
  const response = await sendAlreadyShared(message, record, platform);
  const preservation = extractMemberComment(message.content, processedUrl);
  if (preservation.safeToDelete && !preservation.comment) {
    await deleteOriginalAfterSuccess(message, [], true);
  }
  return response;
}

async function markRetrievedOrCleanup(lifecycle, downloadResult) {
  try {
    await lifecycle.markRetrieved();
  } catch (error) {
    if (downloadResult?.rawDir) {
      await fs.rm(downloadResult.rawDir, { recursive: true, force: true }).catch(() => {});
    } else {
      await Promise.all((downloadResult?.files || []).map((file) =>
        fs.unlink(file.path).catch(() => {})
      ));
    }
    throw error;
  }
}

async function uploadFacebookMediaOrPreserveOriginal(
  message,
  files,
  cardText,
  rawDir,
  upload = uploadMedia
) {
  try {
    return {
      preservedOriginal: false,
      sentMessageIds: await upload(message, files, cardText, rawDir),
    };
  } catch (error) {
    if (error?.code !== "HARMONY_MEDIA_TOO_LARGE") throw error;

    console.warn(
      "Facebook video cannot fit within Discord's upload limit; preserving the original Facebook player."
    );
    return {
      preservedOriginal: true,
      sentMessageIds: [],
    };
  }
}

/**
 * Sends a friendly error reply while keeping
 * technical details in the terminal.
 *
 * @param {import("discord.js").Message} message
 * @param {unknown} error
 */
async function replyWithHarmonyError(message, error, lifecycle) {
  // The lifecycle cutoff already reports timeout failures. If a downloader
  // finishes just after that cutoff, markRetrieved() surfaces the same timeout
  // here; returning first prevents a duplicate private incident.
  if (isHandledMediaTimeout(error, lifecycle)) return;

  console.error("Harmony media processing failed.", {
    category: error?.socialAuthFailureKind || "media_processing",
    name: error?.name === "AbortError" ? "AbortError" : "Error",
  });

  await logMediaError(message, error).catch(() => {
    console.error("Could not send the sanitized media failure report to Harmony’s error inbox.");
  });

  if (lifecycle && !(await lifecycle.finishFailure())) return;
  await sendStandaloneNotice(message, publicFailureText(error, message?.content), "failure", {
    autoDeleteMs: 5000,
  }).catch(() => {});
}

/**
 * Keeps Discord's typing indicator visible during longer media jobs.
 * Returns a function that stops future refreshes.
 *
 * @param {import("discord.js").Message} message
 * @returns {() => void}
 */
function startTypingIndicator(message) {
  let stopped = false;

  const refresh = () => {
    if (stopped) return;
    message.channel.sendTyping().catch((error) => {
      console.warn(
        "Could not refresh typing indicator:",
        error instanceof Error ? error.message : error
      );
    });
  };

  refresh();
  const timer = setInterval(refresh, 8000);
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/**
 * Sends Harmony's normal media-card layout around a native YouTube player:
 * platform header, playable YouTube preview, then creator/share details.
 *
 * @param {import("discord.js").Message} message
 * @param {{ originalUrl: string, cardText: string, durationMinutes: number|null }} options
 */
async function sendInstagramStreamingPreview(
  message,
  { originalUrl, cardText, previewUrl }
) {
  const linkMessage = await message.reply({
    content: originalUrl,
    allowedMentions: { repliedUser: false },
  });
  const embed = new EmbedBuilder()
    .setColor(0xfacc15)
    .setDescription([
      cardText,
      "",
      "This reel plays through Instagram so it keeps its original sound.",
    ].join("\n"));

  if (previewUrl) {
    embed.setImage(previewUrl);
  }

  const cardMessage = await message.channel.send({
    embeds: [embed],
    allowedMentions: { parse: [] },
  });

  shareStore.addOutputMessage(message.id, linkMessage.id, linkMessage.channelId);
  shareStore.addOutputMessage(message.id, cardMessage.id, cardMessage.channelId);
  await suppressOriginalEmbeds(message);
}

async function sendYouTubeStreamingPreview(
  message,
  { originalUrl, cardText, trackOutputMessages = true }
) {
  const sent = [];
  try {
    for (const content of splitPostHeading(cardText.header || "YouTube")) {
      const headerMessage = await message.channel.send({ content, allowedMentions: { parse: [] } });
      sent.push(headerMessage);
    }

    const sourceButtons = cardText.buttonUrl
      ? [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setLabel(cardText.buttonLabel || "View on YouTube")
          .setStyle(ButtonStyle.Link)
          .setURL(cardText.buttonUrl)
      )]
      : [];
    const playerMessage = await message.channel.send({
      content: maskedYouTubeLink(originalUrl),
      components: sourceButtons,
      allowedMentions: { parse: [] },
    });
    sent.push(playerMessage);

    if (cardText.footer) {
      const titleMessage = await message.channel.send({
        embeds: [new EmbedBuilder().setDescription(cardText.footer)],
        allowedMentions: { parse: [] },
      });
      sent.push(titleMessage);
    }

    if (trackOutputMessages) {
      for (const output of sent) {
        shareStore.addOutputMessage(message.id, output.id, output.channelId || message.channel.id);
      }
    }
    await suppressOriginalEmbeds(message);
    return sent.map((output) => output.id);
  } catch (error) {
    for (const output of sent) {
      if (output.delete) await output.delete().catch(() => {});
    }
    throw error;
  }
}

/**
 * Keeps long TikTok videos at their original quality instead of crushing
 * several minutes of video into Discord's small attachment limit.
 *
 * @param {import("discord.js").Message} message
 * @param {{ originalUrl: string, cardText: string, durationMinutes: number }} options
 */
async function sendTikTokStreamingPreview(
  message,
  { originalUrl, cardText, durationMinutes }
) {
  const linkMessage = await message.reply({
    content: originalUrl,
    allowedMentions: { repliedUser: false },
  });

  const cardMessage = await message.channel.send({
    embeds: [
      new EmbedBuilder()
        .setColor(0xff4fa3)
        .setDescription(
          [
            cardText,
            "",
            `This ${durationMinutes}-minute video plays through TikTok so it keeps its original quality and sound.`,
          ].join("\n")
        ),
    ],
    allowedMentions: { parse: [] },
  });

  shareStore.addOutputMessage(message.id, linkMessage.id, linkMessage.channelId);
  shareStore.addOutputMessage(message.id, cardMessage.id, cardMessage.channelId);

  await suppressOriginalEmbeds(message);
}

async function getThreadsDiscordEmbedFallback(message, originalUrl, resolvedUrl) {

  for (let attempt = 0; attempt < 4; attempt += 1) {
    let current = message;
    let fetchFailed = false;
    if (attempt > 0) {
      try {
        current = await message.fetch(true);
      } catch (error) {
        fetchFailed = true;
        console.warn(
          `Threads Discord embed fetch attempt ${attempt} failed:`,
          error instanceof Error ? error.message : error
        );
      }
    }

    const embed = current.embeds.find((item) => {
      const provider = String(item.provider?.name || "").toLowerCase();
      const url = String(item.url || "").toLowerCase();
      const belongsToPost = matchesThreadsPreview(item.url, originalUrl, resolvedUrl);
      return belongsToPost && (
        provider.includes("threads") ||
        url.includes("threads.com") ||
        url.includes("threads.net")
      );
    });

    if (embed) {
      const video = embed.video?.url || embed.video?.proxyURL;
      const image = embed.image?.url || embed.image?.proxyURL;
      const candidates = video ? [video] : image ? [image] : [];
      const titleCreator = String(embed.title || "")
        .replace(/\s+on Threads\s*$/i, "")
        .trim();

      if (candidates.length) {
        console.log("Threads Discord embed supplied exact-message media.");
        return {
          candidates,
          creator: embed.author?.name || titleCreator || null,
          finalUrl: embed.url || null,
        };
      }
    }

    if (attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  console.warn("Threads Discord embed fallback found no usable video or image media.");
  return null;
}

/**
 * Handles supported social-media links
 * in a Discord message.
 *
 * @param {import("discord.js").Message} message
 */
async function processMediaMessage(message, lifecycle, tiktokTimingRef) {
  if (message.author.bot) return;

  const instagramLinks =
    findInstagramLinks(message.content);

  const facebookLinks =
    findFacebookLinks(message.content);

  const tiktokLinks =
    findTikTokLinks(message.content);

  const xLinks =
    findXLinks(message.content);

  const youtubeLinks =
    findYouTubeLinks(message.content);

  const threadsLinks =
    findThreadsLinks(message.content);

  console.log("YouTube detection:", {
    content: message.content,
    youtubeLinks,
  });

  console.log("TikTok detection:", {
    content: message.content,
    tiktokLinks,
  });

  // =========================
  // Instagram
  // =========================

  if (instagramLinks.length > 0) {
    let originalUrl = instagramLinks[0];
    let mediaId = extractInstagramId(originalUrl);
    const platform = "instagram";
    let info = null;

    try {
      // Share links (instagram.com/share/...) carry a code that is not the
      // post shortcode. Resolve them logged-out to the real /reel/ or /p/
      // URL so dedupe and every downstream step use the real shortcode.
      // A failure throws into replyWithHarmonyError like any other failure.
      if (!mediaId && isInstagramShareLink(originalUrl)) {
        const shareUrl = originalUrl;
        originalUrl = await resolveInstagramShareUrl(shareUrl, {
          signal: lifecycle?.signal || undefined,
        });
        mediaId = extractInstagramId(originalUrl);
        console.log("Instagram share link resolved:", {
          shareUrl,
          resolvedUrl: originalUrl,
        });
      }

      if (!mediaId) {
        console.warn(
          "Could not extract Instagram media id from:",
          originalUrl
        );
        return;
      }

      const existing =
        shareStore.find(platform, mediaId, message.guild?.id ?? null);

      if (existing) {
        await lifecycle.markRetrieved();
        await sendAlreadySharedAndCleanup(message, existing, platform, originalUrl);

        return;
      }

      try {
        info = await getMediaInfo(originalUrl, {
          signal: lifecycle?.signal || undefined,
        });
      } catch {
        if (lifecycle?.signal?.aborted) throw lifecycle.signal.reason;
        console.warn(
          "Metadata unavailable. Continuing with download only."
        );
      }

      const downloadResult =
        await downloadMedia(originalUrl, {
          signal: lifecycle?.signal || undefined,
        });

      const classification = classify(
        downloadResult.files,
        originalUrl
      );

      if (classification.files.length === 0) {
        throw new Error(
          "No media files were downloaded."
        );
      }
      recordMediaHealth(platform, downloadResult);

      const creator = downloadResult.creator || resolveCreator(
        info,
        classification.files
      );

      const { cardText, safeToDelete } = buildSuccessfulCard(message, originalUrl, {
        platform: "Instagram",
        mediaType: classification.label,
        creator,
        originalUrl,
        originalDate: extractOriginalDate(info),
      }, info);

      await markRetrievedOrCleanup(lifecycle, downloadResult);
      await enrichCard(cardText, { platform: "instagram", url: originalUrl, metadata: info, signal: lifecycle.signal });
      const sentMessageIds = await uploadMedia(
        message,
        classification.files,
        cardText,
        downloadResult.rawDir,
        {
          embedColor: 0xfacc15,
          ensureAppleCompatibleVideo: true,
        }
      );
      await deleteOriginalAfterSuccess(message, sentMessageIds, safeToDelete);

      shareStore.insert({
        platform,
        mediaId,
        creator,
        sharedBy:
          message.member?.displayName ??
          message.author.username,
        sharedById: message.author.id,
        messageId: null,
        channelId: message.channel.id,
        guildId: message.guild?.id ?? null,
        url: originalUrl,
      });

      console.log(
        `Instagram ${classification.label} ` +
          `(${classification.files.length} file(s)) ` +
          `shared for ${message.author.username}`
      );
    } catch (error) {
      await replyWithHarmonyError(
        message,
        error,
        lifecycle
      );
    }

    return;
  }

  // =========================
  // Facebook
  // =========================

  if (facebookLinks.length > 0) {
    const originalUrl = facebookLinks[0];

    // The verified Facebook browser follows /share/ aliases itself. Avoid a
    // separate network resolution pass that consumes the lifecycle budget.
    const normalizedUrl = isFacebookShareAlias(originalUrl)
      ? originalUrl
      : await normalizeFacebookUrl(originalUrl);

    let mediaId =
      extractFacebookId(normalizedUrl) ||
      extractFacebookId(originalUrl);

    if (!mediaId) {
      mediaId = `url:${normalizedUrl}`;
      console.warn(
        "Facebook media id weak fallback for:",
        normalizedUrl
      );
    }

    const platform = "facebook";

    try {
      const existing =
        shareStore.find(platform, mediaId, message.guild?.id ?? null);

      if (existing) {
        await lifecycle.markRetrieved();
        await sendAlreadySharedAndCleanup(message, existing, platform, originalUrl);
        return;
      }

      let info = null;

      try {
        info =
          await getMediaInfo(normalizedUrl);
      } catch {
        console.warn(
          "Facebook metadata unavailable. Continuing with download only."
        );
      }

      const downloadResult =
        await downloadFacebookMedia(
          normalizedUrl,
          originalUrl
        );

      if (downloadResult.linkOnly) {
        const failure = new Error(downloadResult.failureReason || "FACEBOOK_UNVERIFIED_MEDIA");
        if (["session", "owner"].includes(downloadResult.socialAuthFailureKind)) {
          failure.socialAuthFailureKind = downloadResult.socialAuthFailureKind;
          failure.socialAuthFailureCategory = downloadResult.socialAuthFailureCategory;
        }
        throw failure;
      }

      const classification = classify(
        downloadResult.files,
        normalizedUrl
      );

      if (classification.files.length === 0) {
        throw new Error(
          "No media files were downloaded."
        );
      }
      recordMediaHealth("facebook", downloadResult);

      const creator =
        downloadResult.creator ||
        info?.uploader ||
        info?.creator ||
        "Unknown creator";

      const { cardText, safeToDelete } = buildSuccessfulCard(message, originalUrl, {
        platform: "Facebook",
        mediaType: classification.label,
        creator,
        originalUrl: normalizedUrl,
        originalDate: extractOriginalDate(info),
      }, info);

      await markRetrievedOrCleanup(lifecycle, downloadResult);
      await enrichCard(cardText, { platform: "facebook", url: normalizedUrl, metadata: info, signal: lifecycle.signal });
      const uploadResult = await uploadFacebookMediaOrPreserveOriginal(
        message,
        classification.files,
        cardText,
        downloadResult.rawDir
      );
      if (uploadResult.preservedOriginal) return;
      const sentMessageIds = uploadResult.sentMessageIds;

      await deleteOriginalAfterSuccess(message, sentMessageIds, safeToDelete);

      shareStore.insert({
        platform,
        mediaId,
        creator,
        sharedBy:
          message.member?.displayName ??
          message.author.username,
        sharedById: message.author.id,
        messageId: null,
        channelId: message.channel.id,
        guildId: message.guild?.id ?? null,
        url: normalizedUrl,
      });

      console.log(
        `Facebook ${classification.label} ` +
          `(${classification.files.length} file(s)) ` +
          `shared for ${message.author.username}`
      );
    } catch (error) {
      await replyWithHarmonyError(
        message,
        error,
        lifecycle
      );
    }

    return;
  }

  // =========================
  // TikTok
  // =========================

  if (tiktokLinks.length > 0) {
    const originalUrl = tiktokLinks[0];
    const platform = "tiktok";
    const timing = createTikTokTiming();
    if (tiktokTimingRef) tiktokTimingRef.current = timing;
    const runStep = asStepRunner(timing);

    try {
      let shortLink = false;
      try {
        const parsed = new URL(originalUrl);
        const hostname = parsed.hostname.toLowerCase();
        shortLink =
          hostname === "vm.tiktok.com" ||
          hostname === "vt.tiktok.com" ||
          (
            (hostname === "tiktok.com" ||
              hostname === "www.tiktok.com") &&
            parsed.pathname.startsWith("/t/")
          );
      } catch {
        shortLink = false;
      }

      const normalizedUrl =
        await runStep(
          "short_link_resolution",
          () => normalizeTikTokUrl(originalUrl),
          { shortLink }
        );

      if (isTikTokLiveUrl(normalizedUrl)) {
        throw new Error("TikTok live broadcasts cannot be archived as standalone media.");
      }

      const mediaId =
        extractTikTokId(normalizedUrl);

      if (!mediaId) {
        throw new Error(
          "Harmony could not determine the TikTok video ID."
        );
      }

      const existing =
        shareStore.find(platform, mediaId, message.guild?.id ?? null);

      if (existing) {
        await lifecycle.markRetrieved();
        timing.summary("already_shared");
        await sendAlreadySharedAndCleanup(message, existing, platform, originalUrl);

        return;
      }

      const isPhotoPost =
        /\/photo\/\d+/i.test(normalizedUrl);

      let info = null;

      // Photo posts: do not await the optional yt-dlp metadata probe before
      // download. On Error #489 that probe spent 4.7s and failed, and a
      // second gallery-dl creator lookup spent about 4s, so the 10 images
      // were ready only after the 20s cutoff and were discarded.
      // The probe still runs for photo posts after the retrieval cutoff is
      // cleared, so the card can keep the date and handle it already shows.
      if (!isPhotoPost) {
        try {
          // Metadata is optional; cap it so a slow probe cannot consume the
          // 20s retrieval budget before the download even starts.
          info =
            await runStep(
              "metadata_probe",
              () => getMediaInfo(normalizedUrl, { timeoutMs: 6000 }),
              { timeoutMs: 6000 }
            );
        } catch {
          console.warn(
            "TikTok metadata unavailable. Continuing with download only."
          );
        }
      }

      const durationSeconds = Number(info?.duration || 0);

      // TikTok photo-mode posts can expose the soundtrack duration in
      // metadata. That duration does not make the post a long video.
      if (!isPhotoPost && requiresTikTokStreamingFallback(durationSeconds)) {
        throw new Error("TikTok video requires its original platform link and cannot be replaced safely.");
      }

      const downloadResult =
        await runStep(
          "download",
          () => downloadTikTokMedia(normalizedUrl, timing)
        );

      // Photo-mode downloads intentionally have no video audio stream.
      // Keep their downloaded images and send them through the carousel
      // uploader instead of replacing them with a link-only video card.
      if (shouldKeepOriginalTikTokPreview(downloadResult, isPhotoPost)) {
        await fs.rm(downloadResult.rawDir, {
          recursive: true,
          force: true,
        }).catch(() => {});
        await lifecycle.markRetrieved();
        timing.summary("retrieved", { hasAudio: false, isPhotoPost });
        recordSocialSuccess(platform);
        console.warn(
          "TikTok download had no audio stream; preserving the original TikTok player."
        );
        return;
      }

      const classification = classify(
        downloadResult.files,
        normalizedUrl
      );

      if (classification.files.length === 0) {
        throw new Error(
          "No TikTok media files were downloaded."
        );
      }
      recordSocialSuccess(platform);

      await markRetrievedOrCleanup(lifecycle, downloadResult);

      if (isPhotoPost && !info) {
        try {
          info =
            await runStep(
              "metadata_probe",
              () => getMediaInfo(normalizedUrl, { timeoutMs: 6000 }),
              { timeoutMs: 6000 }
            );
        } catch {
          console.warn(
            "TikTok metadata unavailable. Continuing with download only."
          );
        }
      }

      const creator =
        downloadResult.creator ||
        info?.uploader ||
        info?.creator ||
        "Unknown creator";

      const { cardText, safeToDelete } = buildSuccessfulCard(message, originalUrl, {
        platform: "TikTok",
        mediaType: classification.label,
        creator,
        originalUrl: normalizedUrl,
        originalDate: extractOriginalDate(info) || downloadResult.originalDate,
      }, info);

      await enrichCard(cardText, { platform: "tiktok", url: normalizedUrl, metadata: info, signal: lifecycle.signal });
      timing.summary("retrieved", {
        isPhotoPost,
        fileCount: classification.files.length,
      });
      const sentMessageIds = await uploadMedia(
        message,
        classification.files,
        cardText,
        downloadResult.rawDir,
        {
          ...getTikTokUploadOptions(isPhotoPost),
          timing,
        }
      );
      await deleteOriginalAfterSuccess(message, sentMessageIds, safeToDelete);

      shareStore.insert({
        platform,
        mediaId,
        creator,
        sharedBy:
          message.member?.displayName ??
          message.author.username,
        sharedById: message.author.id,
        messageId: null,
        channelId: message.channel.id,
        guildId: message.guild?.id ?? null,
        url: normalizedUrl,
      });

      console.log(
        `TikTok ${classification.label} ` +
          `(${classification.files.length} file(s)) ` +
          `shared for ${message.author.username}`
      );
    } catch (error) {
      await replyWithHarmonyError(
        message,
        error,
        lifecycle
      );
    }

    return;
  }

  // =========================
  // X
  // =========================

  if (xLinks.length > 0) {
    const originalUrl = xLinks[0];
    const mediaId = extractXId(originalUrl);
    const platform = "x";

    if (!mediaId) {
      console.warn(
        "Could not extract X status id from:",
        originalUrl
      );
      return;
    }

    try {
      const existing =
        shareStore.find(platform, mediaId, message.guild?.id ?? null);

      if (existing) {
        await lifecycle.markRetrieved();
        await sendAlreadySharedAndCleanup(message, existing, platform, originalUrl);

        return;
      }

      const [downloadResult, infoResult] = await Promise.all([
        downloadXMedia(originalUrl),
        getMediaInfo(originalUrl).catch(() => null),
      ]);
      const info = infoResult;

      if (downloadResult.linkOnly) {
        if (downloadResult.text) {
          recordSocialSuccess(platform);
          await sendTextPostCard(message, lifecycle, {
            platform,
            platformName: "X",
            displayMetadata: downloadResult.displayMetadata,
            metadata: info,
            mediaId,
            originalUrl,
            creator: downloadResult.creator || "Unknown creator",
            textPost: {
              text: downloadResult.text,
              displayName: downloadResult.displayName || downloadResult.creator,
              handle: downloadResult.displayMetadata?.username || null,
              avatarUrl: null,
              originalDate: downloadResult.originalDate || extractOriginalDate(info),
            },
          });
          return;
        }
        throw new Error(
          "Harmony could not confirm this X post as text-only, and the exact post text was unavailable."
        );
      }

      const classification = classify(
        downloadResult.files,
        originalUrl
      );

      if (classification.files.length === 0) {
        throw new Error(
          "No X media files were downloaded."
        );
      }
      recordSocialSuccess(platform);

      const creator =
        downloadResult.creator ||
        "Unknown creator";

      // X serves animated GIFs as MP4; trust Twitter/X metadata only.
      let mediaType = classification.label;
      if (
        downloadResult.isGif &&
        classification.kind === "video"
      ) {
        mediaType = "GIF";
      }

      const { cardText, safeToDelete } = buildSuccessfulCard(message, originalUrl, {
        platform: "X",
        displayMetadata: downloadResult.displayMetadata,
        mediaType,
        creator,
        originalUrl,
        originalDate: downloadResult.originalDate || extractOriginalDate(info),
      }, info);

      await markRetrievedOrCleanup(lifecycle, downloadResult);
      await enrichCard(cardText, { platform: "x", url: originalUrl, metadata: info, displayMetadata: downloadResult.displayMetadata, signal: lifecycle.signal });
      try {
        var sentMessageIds = await uploadMedia(
          message,
          classification.files,
          cardText,
          downloadResult.rawDir,
          { embedColor: 0x000000 }
        );
      } catch (uploadError) {
        const sizeFailure = /compress|too large|size limit|under discord limit/i.test(
          String(uploadError?.message || uploadError)
        );
        if (!sizeFailure) throw uploadError;
        throw new Error("X media could not fit safely in a standalone Discord replacement.");
      }

      await deleteOriginalAfterSuccess(message, sentMessageIds, safeToDelete);

      shareStore.insert({
        platform,
        mediaId,
        creator,
        sharedBy:
          message.member?.displayName ??
          message.author.username,
        sharedById: message.author.id,
        messageId: null,
        channelId: message.channel.id,
        guildId: message.guild?.id ?? null,
        url: originalUrl,
      });

      console.log(
        `X ${classification.label} ` +
          `(${classification.files.length} file(s)) ` +
          `shared for ${message.author.username}`
      );
    } catch (error) {
      await replyWithHarmonyError(
        message,
        error,
        lifecycle
      );
    }

    return;
  }

  // =========================
  // YouTube
  // =========================

  if (youtubeLinks.length > 0) {
    const originalUrl = youtubeLinks[0];
    const mediaId = extractYouTubeId(originalUrl);
    const platform = "youtube";

    if (!mediaId) {
      console.warn(
        "Could not extract YouTube video id from:",
        originalUrl
      );
      return;
    }

    try {
      const existing =
        shareStore.find(platform, mediaId, message.guild?.id ?? null);

      if (existing) {
        await lifecycle.markRetrieved();
        await sendAlreadySharedAndCleanup(message, existing, platform, originalUrl);
        return;
      }

      console.log(
        `YouTube link accepted: ${mediaId}`
      );

      const [downloadResult, info] = await Promise.all([
        downloadYouTubeMedia(originalUrl),
        getMediaInfo(originalUrl).catch(() => null),
      ]);
      if (downloadResult.linkOnly) {
        if (shouldKeepOriginalYouTubePreview(downloadResult)) {
          await lifecycle.markRetrieved();
          recordMediaHealth("youtube", downloadResult);
          const creator = downloadResult.creator || resolveCreator(info, []);
          const { cardText, safeToDelete } = buildSuccessfulCard(message, originalUrl, {
            platform: "YouTube",
            mediaType: isYouTubeShort(originalUrl) ? "Short" : "Video",
            creator,
            originalUrl,
            originalDate: extractOriginalDate(info),
          }, info);
          const sentMessageIds = await sendYouTubeStreamingPreview(message, {
            originalUrl,
            cardText,
            // The original Discord message is intentionally deleted after the
            // replacement is sent. Associating the replacement with that
            // source would make messageDelete treat our own cleanup as a user
            // deletion and remove the replacement before the share is saved.
            trackOutputMessages: !safeToDelete,
          });
          await deleteOriginalAfterSuccess(message, sentMessageIds, safeToDelete);
          shareStore.insert({
            platform,
            mediaId,
            creator,
            sharedBy: message.member?.displayName ?? message.author.username,
            sharedById: message.author.id,
            messageId: null,
            channelId: message.channel.id,
            guildId: message.guild?.id ?? null,
            url: originalUrl,
          });
          console.log(
            "YouTube streaming video published with Harmony's media-card layout."
          );
          return;
        }
        throw new Error("YouTube media requires its original platform link and cannot be replaced safely.");
      }

      const classification = classify(
        downloadResult.files,
        originalUrl
      );

      if (classification.files.length === 0) {
        throw new Error(
          "No YouTube media files were downloaded."
        );
      }
      recordMediaHealth("youtube", downloadResult);

      const creator =
        downloadResult.creator ||
        "Unknown creator";

      const mediaType =
        isYouTubeShort(originalUrl)
          ? "Short"
          : classification.label;

      const { cardText, safeToDelete } = buildSuccessfulCard(message, originalUrl, {
        platform: "YouTube",
        mediaType,
        creator,
        originalUrl,
        originalDate: extractOriginalDate(info),
      }, info);

      await markRetrievedOrCleanup(lifecycle, downloadResult);
      try {
        var sentMessageIds = await uploadMedia(
          message,
          classification.files,
          cardText,
          downloadResult.rawDir,
          { embedColor: null }
        );
      } catch (uploadError) {
        console.warn(
          "YouTube attachment could not fit; switching to streaming preview:",
          uploadError instanceof Error
            ? uploadError.message
            : uploadError
        );

        throw new Error("YouTube media could not fit safely in a standalone Discord replacement.");
      }

      await deleteOriginalAfterSuccess(message, sentMessageIds, safeToDelete);

      shareStore.insert({
        platform,
        mediaId,
        creator,
        sharedBy:
          message.member?.displayName ??
          message.author.username,
        sharedById: message.author.id,
        messageId: null,
        channelId: message.channel.id,
        guildId: message.guild?.id ?? null,
        url: originalUrl,
      });

      console.log(
        `YouTube ${mediaType} ` +
          `(${classification.files.length} file(s)) ` +
          `shared for ${message.author.username}`
      );
    } catch (error) {
      await replyWithHarmonyError(
        message,
        error,
        lifecycle
      );
    }

    return;
  }

  // =========================
  // Threads
  // =========================

  if (threadsLinks.length > 0) {
    const originalUrl = threadsLinks[0];
    const mediaId = extractThreadsId(originalUrl);
    const platform = "threads";

    if (!mediaId) {
      console.warn(
        "Could not extract Threads post id from:",
        originalUrl
      );
      return;
    }

    try {
      const existing =
        shareStore.find(platform, mediaId, message.guild?.id ?? null);

      if (existing) {
        await lifecycle.markRetrieved();
        await sendAlreadySharedAndCleanup(message, existing, platform, originalUrl);
        return;
      }

      console.log(
        `Threads link accepted: ${mediaId}`
      );

      const [downloadResult, info] = await Promise.all([
        downloadThreadsMedia(originalUrl, {
          getDiscordEmbedFallback: (resolvedUrl) =>
            getThreadsDiscordEmbedFallback(message, originalUrl, resolvedUrl),
        }),
        getMediaInfo(originalUrl).catch(() => null),
      ]);
      if (downloadResult.textOnly && downloadResult.textPost) {
        recordMediaHealth("threads", downloadResult);
        await sendTextPostCard(message, lifecycle, {
          platform,
          platformName: "Threads",
          metadata: info,
          postInformation: downloadResult.postInformation,
          mediaId,
          originalUrl,
          textPost: downloadResult.textPost,
        });
        return;
      }
      const classification = classify(
        downloadResult.files,
        originalUrl
      );

      if (classification.files.length === 0) {
        throw new Error(
          "No Threads media files were downloaded."
        );
      }
      recordMediaHealth("threads", downloadResult);

      const creator =
        downloadResult.creator ||
        "Unknown creator";

      const { cardText, safeToDelete } = buildSuccessfulCard(message, originalUrl, {
        platform: "Threads",
        mediaType: classification.label,
        creator,
        originalUrl,
        originalDate: extractOriginalDate(info),
        footerNote: downloadResult.previewOnly
          ? "This is a preview image from the original Threads video."
          : undefined,
      }, info);

      await markRetrievedOrCleanup(lifecycle, downloadResult);
      await enrichCard(cardText, { platform: "threads", url: originalUrl, metadata: info, postInformation: downloadResult.postInformation,
        signal: lifecycle.signal, footerNote: downloadResult.previewOnly ? "This is a preview image from the original Threads video." : undefined });
      const sentMessageIds = await uploadMedia(
        message,
        classification.files,
        cardText,
        downloadResult.rawDir,
        { embedColor: 0xffffff }
      );

      await deleteOriginalAfterSuccess(message, sentMessageIds, safeToDelete);

      shareStore.insert({
        platform,
        mediaId,
        creator,
        sharedBy:
          message.member?.displayName ??
          message.author.username,
        sharedById: message.author.id,
        messageId: null,
        channelId: message.channel.id,
        guildId: message.guild?.id ?? null,
        url: originalUrl,
      });

      console.log(
        `Threads ${classification.label} ` +
          `(${classification.files.length} file(s)) ` +
          `shared for ${message.author.username}`
      );
    } catch (error) {
      await replyWithHarmonyError(
        message,
        error,
        lifecycle
      );
    }

    return;
  }
}

function mediaLifecycleCutoffMs(content) {
  if (findFacebookLinks(content).length) return FACEBOOK_LIFECYCLE_CUTOFF_MS;
  if (findInstagramLinks(content).length) return INSTAGRAM_LIFECYCLE_CUTOFF_MS;
  if (findThreadsLinks(content).length) return THREADS_LIFECYCLE_CUTOFF_MS;
  if (findXLinks(content).length) return X_LIFECYCLE_CUTOFF_MS;
  return undefined;
}

async function handleMediaMessage(message) {
  if (message.author.bot) return;
  const finders = [findInstagramLinks, findFacebookLinks, findTikTokLinks, findXLinks, findYouTubeLinks, findThreadsLinks];
  if (!finders.some((find) => find(message.content).length)) return;
  // Facebook and Instagram exact-post browser work is deliberately serialized
  // so concurrent shares cannot compete for the same browser session. The
  // Instagram lifecycle also cancels its queued/in-flight fallback on timeout;
  // X gets a longer window for multi-video posts; other platforms retain the
  // global 20-second cutoff.
  const cutoffMs = mediaLifecycleCutoffMs(message.content);
  const cancelWorkOnTimeout = findInstagramLinks(message.content).length > 0;
  const tiktokTimingRef = { current: null };
  return withMediaLifecycle(
    message,
    (lifecycle) => processMediaMessage(message, lifecycle, tiktokTimingRef),
    {
      cutoffMs,
      cancelWorkOnTimeout,
      onTimeout: (error) => {
        // Log-only attribution for the 20s TikTok retrieval cutoff.
        try { tiktokTimingRef.current?.timeout(); } catch { /* ignore */ }
        logMediaError(message, error);
      },
    }
  );
}

module.exports = {
  handleMediaMessage,
  mediaLifecycleCutoffMs,
  sendAlreadySharedAndCleanup,
  uploadFacebookMediaOrPreserveOriginal,
  sendYouTubeStreamingPreview,
  sendTextPostCard,
};
