const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} = require("discord.js");
const { asStepRunner } = require("./tiktokTiming");
const { splitPostHeading } = require("./formatter");

const execFileAsync = promisify(execFile);

/**
 * Default bot upload ceiling (bytes).
 * Discord bot REST uploads are often capped well below user nitro limits.
 * Override with DISCORD_MAX_UPLOAD_BYTES in the environment.
 */
const DEFAULT_MAX_UPLOAD_BYTES = 9 * 1024 * 1024;

const VIDEO_EXT = new Set([".mp4", ".mov", ".webm", ".mkv", ".m4v"]);

/**
 * Size tiers: width + relative video bitrate scale.
 * Outer loop tries these in order until the output fits maxBytes.
 */
const SIZE_ATTEMPTS = [
  { maxWidth: 1280, bitrateScale: 1.0 },
  { maxWidth: 960, bitrateScale: 0.7 },
  { maxWidth: 720, bitrateScale: 0.45 },
  { maxWidth: 480, bitrateScale: 0.28 },
  { maxWidth: 360, bitrateScale: 0.18 },
];

function isUnknownMessageReferenceError(error) {
  if (Number(error && error.code) !== 50035) return false;
  const reference =
    error && error.rawError && error.rawError.errors &&
    error.rawError.errors.message_reference;
  return Array.isArray(reference && reference._errors) &&
    reference._errors.some((item) =>
      item && item.code === "MESSAGE_REFERENCE_UNKNOWN_MESSAGE"
    );
}

async function sendUploadBatch(message, payload) {
  return message.channel.send(payload);
}

/**
 * @param {string} filePath
 * @returns {Promise<void>}
 */
async function safeUnlink(filePath) {
  if (!filePath) return;
  await fs.unlink(filePath).catch(() => {});
}

/**
 * @param {string[]} args
 * @returns {Promise<void>}
 */
async function runFfmpeg(args) {
  const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";
  await execFileAsync(ffmpegPath, args, {
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
}

/**
 * Probe duration in seconds (fallback 30s if unknown).
 * @param {string} filePath
 * @returns {Promise<number>}
 */
async function probeDurationSeconds(filePath) {
  const ffprobePath = process.env.FFPROBE_PATH || "ffprobe";
  try {
    const { stdout } = await execFileAsync(
      ffprobePath,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        filePath,
      ],
      { windowsHide: true, maxBuffer: 1024 * 1024 }
    );
    const n = Number.parseFloat(String(stdout).trim());
    if (Number.isFinite(n) && n > 0) return n;
  } catch {
    // fall through
  }
  return 30;
}

/**
 * True if the file has at least one audio stream.
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
async function hasAudioStream(filePath) {
  const ffprobePath = process.env.FFPROBE_PATH || "ffprobe";
  try {
    const { stdout } = await execFileAsync(
      ffprobePath,
      [
        "-v",
        "error",
        "-select_streams",
        "a",
        "-show_entries",
        "stream=index",
        "-of",
        "csv=p=0",
        filePath,
      ],
      { windowsHide: true, maxBuffer: 1024 * 1024 }
    );
    return String(stdout).trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Single FFmpeg compression attempt (video + optional audio).
 * Input flags are placed before -i.
 * Stage 1 uses this with mode "with-audio" — behavior unchanged
 * (no -max_error_rate override).
 *
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {number} videoBitrateKbps
 * @param {number} audioBitrateKbps
 * @param {number} maxWidth
 * @param {"with-audio"|"video-only"} mode
 */
async function runCompressionAttempt(
  inputPath,
  outputPath,
  videoBitrateKbps,
  audioBitrateKbps,
  maxWidth,
  mode = "with-audio"
) {
  await safeUnlink(outputPath);

  const vf = `scale='min(${maxWidth},iw)':-2`;
  const vBitrate = `${videoBitrateKbps}k`;
  const aBitrate = `${audioBitrateKbps}k`;

  /** @type {string[]} */
  const args = [
    "-y",
    "-loglevel",
    "error",
    "-fflags",
    "+genpts+igndts+discardcorrupt",
    "-err_detect",
    "ignore_err",
    "-i",
    inputPath,
    "-map",
    "0:v:0",
    "-vf",
    vf,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-b:v",
    vBitrate,
    "-maxrate",
    vBitrate,
    "-bufsize",
    `${videoBitrateKbps * 2}k`,
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
  ];

  // Final video-only recovery is deliberately more tolerant of
  // malformed source packets. This is used only after audio-preserving
  // attempts have failed.
  if (mode === "video-only") {
    const inputIndex = args.indexOf("-i");
    args.splice(
      inputIndex,
      0,
      "-max_error_rate",
      "1.0"
    );
  }

  if (mode === "with-audio") {
    args.push(
      "-map",
      "0:a:0?",
      "-af",
      "aresample=async=1:first_pts=0",
      "-ar",
      "44100",
      "-ac",
      "2",
      "-c:a",
      "aac",
      "-b:a",
      aBitrate
    );
  } else {
    args.push("-an");
  }

  args.push(outputPath);
  await runFfmpeg(args);
}

/**
 * Recover audio by decoding to PCM WAV with a high error-rate tolerance,
 * then mux with re-encoded video and clean AAC.
 *
 * -max_error_rate 1.0 is applied ONLY here (not on stage 1).
 *
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {number} videoBitrateKbps
 * @param {number} audioBitrateKbps
 * @param {number} maxWidth
 */
async function runCompressionViaPcmAudio(
  inputPath,
  outputPath,
  videoBitrateKbps,
  audioBitrateKbps,
  maxWidth
) {
  await safeUnlink(outputPath);

  const wavPath = `${outputPath}.recover.wav`;
  const vf = `scale='min(${maxWidth},iw)':-2`;
  const vBitrate = `${videoBitrateKbps}k`;
  const aBitrate = `${audioBitrateKbps}k`;

  try {
    await safeUnlink(wavPath);

    // Extract whatever PCM samples FFmpeg can salvage from malformed AAC.
    await runFfmpeg([
      "-y",
      "-loglevel",
      "error",
      "-fflags",
      "+genpts+igndts+discardcorrupt",
      "-err_detect",
      "ignore_err",
      "-max_error_rate",
      "1.0",
      "-i",
      inputPath,
      "-vn",
      "-af",
      "aresample=async=1:first_pts=0",
      "-ar",
      "44100",
      "-ac",
      "2",
      "-f",
      "wav",
      wavPath,
    ]);

    // Re-encode video; audio comes from the clean WAV → clean AAC.
    await runFfmpeg([
      "-y",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-i",
      wavPath,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-vf",
      vf,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-b:v",
      vBitrate,
      "-maxrate",
      vBitrate,
      "-bufsize",
      `${videoBitrateKbps * 2}k`,
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      aBitrate,
      "-ar",
      "44100",
      "-ac",
      "2",
      "-movflags",
      "+faststart",
      "-shortest",
      outputPath,
    ]);
  } finally {
    await safeUnlink(wavPath);
  }
}

/**
 * Recovery ladder for one size tier:
 * 1) normal video+audio (truthful: only if source and output have audio)
 * 2) PCM audio recovery (-max_error_rate 1.0)
 * 3) video-only
 *
 * Modes:
 * - with-audio          source AND output contain audio
 * - video-only-source   source had no audio track
 * - pcm-recovered-audio malformed audio recovered via PCM
 * - video-only          source had audio but recovery failed
 *
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {number} videoBitrateKbps
 * @param {number} audioBitrateKbps
 * @param {number} maxWidth
 * @returns {Promise<{ path: string, mode: string }>}
 */
async function compressForDiscord(
  inputPath,
  outputPath,
  videoBitrateKbps,
  audioBitrateKbps,
  maxWidth
) {
  const sourceHasAudio = await hasAudioStream(inputPath);

  // Source genuinely has no audio track — do not claim with-audio.
  if (!sourceHasAudio) {
    try {
      await runCompressionAttempt(
        inputPath,
        outputPath,
        videoBitrateKbps,
        audioBitrateKbps,
        maxWidth,
        "video-only"
      );
      console.log(
        `Compression mode: video-only-source (${maxWidth}p, ~${videoBitrateKbps}k) — download had no audio track`
      );
      return { path: outputPath, mode: "video-only-source" };
    } catch (err) {
      console.warn(
        "Compression (video-only-source) failed:",
        err.message || err
      );
      await safeUnlink(outputPath);
      throw err;
    }
  }

  // Stage 1 — normal tolerant encode (no -max_error_rate)
  try {
    await runCompressionAttempt(
      inputPath,
      outputPath,
      videoBitrateKbps,
      audioBitrateKbps,
      maxWidth,
      "with-audio"
    );
    const outHasAudio = await hasAudioStream(outputPath);
    if (outHasAudio) {
      console.log(
        `Compression mode: with-audio (${maxWidth}p, ~${videoBitrateKbps}k)`
      );
      return { path: outputPath, mode: "with-audio" };
    }
    console.warn(
      "Stage 1 finished but output has no audio stream — trying PCM recovery"
    );
    await safeUnlink(outputPath);
  } catch (err) {
    console.warn(
      "Compression attempt 1 (with-audio) failed:",
      err.message || err
    );
    await safeUnlink(outputPath);
  }

  // Stage 2 — PCM recovery (max_error_rate 1.0)
  try {
    await runCompressionViaPcmAudio(
      inputPath,
      outputPath,
      videoBitrateKbps,
      audioBitrateKbps,
      maxWidth
    );
    const outHasAudio = await hasAudioStream(outputPath);
    if (outHasAudio) {
      console.log(
        `Compression mode: pcm-recovered-audio (${maxWidth}p, ~${videoBitrateKbps}k)`
      );
      return { path: outputPath, mode: "pcm-recovered-audio" };
    }
    console.warn("PCM recovery produced no audio stream — falling back");
    await safeUnlink(outputPath);
  } catch (err) {
    console.warn(
      "Compression attempt 2 (pcm audio) failed:",
      err.message || err
    );
    await safeUnlink(outputPath);
  }

  // Stage 3 — silent video (decode/recovery failed despite source audio)
  await runCompressionAttempt(
    inputPath,
    outputPath,
    videoBitrateKbps,
    audioBitrateKbps,
    maxWidth,
    "video-only"
  );
  console.warn(
    `Compression mode: video-only (${maxWidth}p, ~${videoBitrateKbps}k) — no usable audio`
  );
  return { path: outputPath, mode: "video-only" };
}

/**
 * Probes whether a video is safe for playback in Discord on iPhones.
 * Discord's iOS player is most reliable with MP4 + H.264/yuv420p + AAC.
 *
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
async function isAppleCompatibleVideo(filePath) {
  if (path.extname(filePath).toLowerCase() !== ".mp4") return false;

  const ffprobePath = process.env.FFPROBE_PATH || "ffprobe";

  try {
    const { stdout } = await execFileAsync(
      ffprobePath,
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,codec_name,pix_fmt",
        "-of",
        "json",
        filePath,
      ],
      { windowsHide: true, maxBuffer: 1024 * 1024 }
    );

    const streams = JSON.parse(String(stdout)).streams || [];
    const video = streams.find((stream) => stream.codec_type === "video");
    const audioStreams = streams.filter(
      (stream) => stream.codec_type === "audio"
    );

    return Boolean(
      video &&
        video.codec_name === "h264" &&
        video.pix_fmt === "yuv420p" &&
        audioStreams.every((stream) => stream.codec_name === "aac")
    );
  } catch (err) {
    console.warn(
      "Video compatibility probe failed; converting defensively:",
      err.message || err
    );
    return false;
  }
}

/**
 * Converts only incompatible videos to an iPhone-safe Discord MP4.
 * Photos and already-compatible videos pass through untouched.
 *
 * @param {string} filePath
 * @returns {Promise<string>}
 */
async function ensureAppleCompatibleVideo(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (!VIDEO_EXT.has(ext)) return filePath;

  if (await isAppleCompatibleVideo(filePath)) {
    console.log(
      `iPhone compatibility: already compatible (${path.basename(filePath)})`
    );
    return filePath;
  }

  const outputPath = path.join(
    path.dirname(filePath),
    `${path.basename(filePath, ext)}-iphone-compatible.mp4`
  );

  await safeUnlink(outputPath);

  console.log(
    `iPhone compatibility: converting ${path.basename(filePath)} to H.264/AAC MP4`
  );

  await runFfmpeg([
    "-y",
    "-loglevel",
    "error",
    "-fflags",
    "+genpts+igndts+discardcorrupt",
    "-err_detect",
    "ignore_err",
    "-filter_threads",
    "1",
    "-i",
    filePath,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-vf",
    "scale='min(720,iw)':-2,format=yuv420p",
    "-c:v",
    "libx264",
    "-threads",
    "1",
    "-profile:v",
    "main",
    "-level",
    "4.0",
    "-preset",
    "ultrafast",
    "-crf",
    "25",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "44100",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    outputPath,
  ]);

  if (!(await hasAudioStream(filePath))) {
    console.log(
      "iPhone compatibility: source had no audio track; converted video remains silent"
    );
  }

  return outputPath;
}

/**
 * If file is over the bot upload ceiling and is video, compress through size tiers.
 * Each tier runs the full recovery ladder, then size is checked again.
 * Normal-sized files are returned unchanged.
 *
 * @param {string} filePath
 * @param {number} maxBytes
 * @returns {Promise<string>} path to upload
 */
async function ensureUnderSizeLimit(filePath, maxBytes) {
  const stat = await fs.stat(filePath);
  const sizeMb = stat.size / (1024 * 1024);
  const limitMb = maxBytes / (1024 * 1024);
  const underLimit = stat.size <= maxBytes;

  console.log(
    `Upload size check: file=${path.basename(filePath)} ` +
      `size=${sizeMb.toFixed(3)} MB (${stat.size} bytes) ` +
      `limit=${limitMb.toFixed(3)} MB (${maxBytes} bytes) ` +
      `underLimit=${underLimit}`
  );

  if (underLimit) {
    return filePath;
  }

  const ext = path.extname(filePath).toLowerCase();
  if (!VIDEO_EXT.has(ext)) {
    console.warn(
      `File exceeds Discord limit and is not a video; uploading as-is may fail (${sizeMb.toFixed(
        1
      )} MB)`
    );
    return filePath;
  }

  const duration = await probeDurationSeconds(filePath);
  const targetBits = maxBytes * 8 * 0.9;
  const totalBitrateBudgetKbps = Math.floor(targetBits / duration / 1000);

  // Long clips need a lower bitrate floor than short social videos. Keeping
  // audio fixed at 96k and video at 200k makes clips around 7–8 minutes
  // mathematically incapable of fitting under Discord's 9 MB bot limit.
  const audioBitrateKbps = Math.max(
    48,
    Math.min(96, Math.floor(totalBitrateBudgetKbps * 0.35))
  );

  let baseVideoBitrateKbps = Math.floor(
    totalBitrateBudgetKbps - audioBitrateKbps
  );
  baseVideoBitrateKbps = Math.max(64, Math.min(baseVideoBitrateKbps, 4000));

  const dir = path.dirname(filePath);
  const baseName = path.basename(filePath, ext);

  console.log(
    `Compressing oversized video (${sizeMb.toFixed(
      1
    )} MB, ~${duration.toFixed(1)}s) through size tiers…`
  );

  for (const tier of SIZE_ATTEMPTS) {
    const videoBitrateKbps = Math.max(
      64,
      Math.floor(baseVideoBitrateKbps * tier.bitrateScale)
    );
    const outputPath = path.join(
      dir,
      `${baseName}-discord-w${tier.maxWidth}-br${videoBitrateKbps}.mp4`
    );

    await safeUnlink(outputPath);

    try {
      const result = await compressForDiscord(
        filePath,
        outputPath,
        videoBitrateKbps,
        audioBitrateKbps,
        tier.maxWidth
      );

      const outStat = await fs.stat(result.path);
      const outMb = outStat.size / (1024 * 1024);

      console.log(
        `Upload size check (compressed): file=${path.basename(
          result.path
        )} ` +
          `size=${outMb.toFixed(3)} MB (${outStat.size} bytes) ` +
          `limit=${limitMb.toFixed(3)} MB (${maxBytes} bytes) ` +
          `underLimit=${outStat.size <= maxBytes} ` +
          `mode=${result.mode}`
      );

      if (outStat.size <= maxBytes) {
        console.log(
          `Size OK after ${result.mode}: ${outMb.toFixed(
            1
          )} MB (limit ${limitMb.toFixed(1)} MB)`
        );
        await safeUnlink(filePath);
        return result.path;
      }

      console.warn(
        `Still too large after ${result.mode} @ ${tier.maxWidth}p: ${outMb.toFixed(
          1
        )} MB — trying next tier`
      );
      await safeUnlink(result.path);
    } catch (err) {
      console.warn(
        `Size tier ${tier.maxWidth}p failed:`,
        err.message || err
      );
      await safeUnlink(outputPath);
    }
  }

  const error = new Error(
    `Could not compress video under Discord limit (${limitMb.toFixed(
      0
    )} MB) after all size tiers`
  );
  error.code = "HARMONY_MEDIA_TOO_LARGE";
  throw error;
}

/** Default Harmony accent (blue left bar on the media card embed). */
const DEFAULT_EMBED_COLOR = 0x3b82f6;

/** Discord allows at most 10 attachments per message. */
const DISCORD_MAX_ATTACHMENTS = 10;

/**
 * Uploads one or more media files to Discord.
 * Oversized videos are compressed first (AAC-tolerant recovery ladder).
 * Temp files and job directories are cleaned up afterward.
 *
 * Structured posts keep the heading/comment on the first media message and
 * the existing attribution embed/button on the last. A standalone footer
 * would let Discord insert another bot identity between media and attribution.
 * Legacy string cards remain supported.
 *
 * When more than 10 files are present, Harmony sends the media in batches
 * of 10 (Discord attachment limit). Only oversized headings need text-only
 * messages before the media; their final chunk stays on the first batch.
 *
 * @param {import("discord.js").Message} message
 * @param {Array<{ path: string }>} files
 * @param {string|{ header: string, footer: string, buttonLabel?: string, buttonUrl?: string }} cardText
 * @param {string|number} [rawDirOrColor]
 * @param {{ embedColor?: number, ensureAppleCompatibleVideo?: boolean, safeVideoFileNamePrefix?: string }} [options]
 * @returns {Promise<string[]>} Discord message IDs created by Harmony
 */
async function uploadMedia(
  message,
  files,
  cardText,
  rawDirOrColor,
  options = {}
) {
  const maxBytes = Number(
    process.env.DISCORD_MAX_UPLOAD_BYTES || DEFAULT_MAX_UPLOAD_BYTES
  );

  // Support both legacy call shapes:
  //   uploadMedia(msg, files, text, rawDir)
  //   uploadMedia(msg, files, text, 0xCOLOR)
  //   uploadMedia(msg, files, text, rawDir, { embedColor })
  let rawDir = undefined;
  let embedColor = options.embedColor;

  if (typeof rawDirOrColor === "number") {
    embedColor = rawDirOrColor;
  } else if (typeof rawDirOrColor === "string") {
    rawDir = rawDirOrColor;
  }

  if (
    embedColor === undefined ||
    embedColor === null ||
    !Number.isFinite(embedColor)
  ) {
    embedColor = DEFAULT_EMBED_COLOR;
  }

  /** @type {string[]} */
  const paths = [];
  const attachmentNames = [];
  /** @type {string[]} */
  const sentMessageIds = [];
  const safeVideoFileNamePrefix = String(options.safeVideoFileNamePrefix || "")
    .replace(/[^a-z0-9_-]/gi, "")
    .slice(0, 48);
  let safeVideoFileIndex = 0;
  const runStep = asStepRunner(options.timing);

  try {
    await runStep("ffprobe_compression", async () => {
      for (const file of files) {
        // Size compression already produces H.264/AAC/yuv420p. Run it first
        // so oversized sources do not receive an unnecessary full-size encode.
        let ready = await ensureUnderSizeLimit(file.path, maxBytes);

        if (options.ensureAppleCompatibleVideo) {
          ready = await ensureAppleCompatibleVideo(ready);
          ready = await ensureUnderSizeLimit(ready, maxBytes);
        }

        paths.push(ready);
        if (safeVideoFileNamePrefix && VIDEO_EXT.has(path.extname(ready).toLowerCase())) {
          safeVideoFileIndex += 1;
          attachmentNames.push(`${safeVideoFileNamePrefix}-${safeVideoFileIndex}.mp4`);
        } else {
          attachmentNames.push(null);
        }
      }
    });

    if (paths.length === 0) {
      throw new Error("No media files available to upload.");
    }

    await runStep("upload_prep", async () => {
      // Batch into groups of 10 (Discord hard limit per message).
      /** @type {string[][]} */
      const batches = [];
      for (let i = 0; i < paths.length; i += DISCORD_MAX_ATTACHMENTS) {
        batches.push(paths.slice(i, i + DISCORD_MAX_ATTACHMENTS));
      }

      console.log(
        `Upload: ${paths.length} file(s) in ${batches.length} message(s)`
      );

      const structuredCard = cardText && typeof cardText === "object"
        ? cardText
        : null;
      const headings = structuredCard ? splitPostHeading(structuredCard.header) : [];

      if (structuredCard) {
        for (const content of headings.slice(0, -1)) {
          const headerMessage = await sendUploadBatch(message, {
            content, allowedMentions: { parse: [] },
          });
          sentMessageIds.push(headerMessage.id);
        }
      }

      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        const isFirst = i === 0;
        const isLast = i === batches.length - 1;

        /** @type {import("discord.js").MessageReplyOptions} */
        const payload = {
          files: batch.map((filePath, batchIndex) => {
            const name = attachmentNames[i * DISCORD_MAX_ATTACHMENTS + batchIndex];
            return name ? { attachment: filePath, name } : filePath;
          }),
          allowedMentions: structuredCard ? { parse: [] } : { repliedUser: false },
        };

        if (isFirst && structuredCard) payload.content = headings.at(-1);

        if (isFirst && !structuredCard) {
          payload.embeds = [
            new EmbedBuilder()
              .setColor(embedColor)
              .setDescription(cardText || "\u200b"),
          ];
        }

        if (isLast && structuredCard) {
          if (structuredCard.footer || !structuredCard.omitEmptyFooter) {
            payload.embeds = [
              new EmbedBuilder()
                .setColor(embedColor)
                .setDescription(structuredCard.footer || "\u200b"),
            ];
          }
          payload.components = structuredCard.buttonUrl
            ? [new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setLabel(structuredCard.buttonLabel || "View original")
                .setStyle(ButtonStyle.Link)
                .setURL(structuredCard.buttonUrl)
            )]
            : [];
        }

        const sentMessage = await sendUploadBatch(message, payload, isFirst);
        sentMessageIds.push(sentMessage.id);
      }
    });
  } catch (error) {
    for (const id of sentMessageIds) {
      const sent = await message.channel.messages?.fetch(id).catch(() => null);
      if (sent) await sent.delete().catch(() => null);
    }
    throw error;
  } finally {
    await Promise.all(paths.map((p) => safeUnlink(p)));

    if (rawDir) {
      await fs.rm(rawDir, { recursive: true, force: true }).catch(() => {});
    } else {
      await Promise.all(files.map((f) => safeUnlink(f.path)));
    }
  }

  return sentMessageIds;
}

module.exports = {
  uploadMedia,
  compressForDiscord,
  runCompressionAttempt,
  runCompressionViaPcmAudio,
  ensureUnderSizeLimit,
  safeUnlink,
  hasAudioStream,
  isAppleCompatibleVideo,
  ensureAppleCompatibleVideo,
  isUnknownMessageReferenceError,
  sendUploadBatch,
  SIZE_ATTEMPTS,
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_EMBED_COLOR,
  DISCORD_MAX_ATTACHMENTS,
};
