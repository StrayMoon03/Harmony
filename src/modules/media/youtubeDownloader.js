const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { probeFile } = require("./downloader");
const { classifyAuthenticatedProviderFailure } = require("../../services/socialAuthEvidence");

const execFileAsync = promisify(execFile);
const TEMP_ROOT = path.resolve(__dirname, "../../temp");
const MAX_YOUTUBE_UPLOAD_SECONDS = 4 * 60;

/**
 * Downloads one YouTube video with bounded network retries and a hard timeout.
 * The 720p ceiling keeps the source practical for Discord's upload compressor.
 *
 * @param {string} url
 * @returns {Promise<{
 *   files: Array<object>,
 *   rawDir: string,
 *   platform: string,
 *   creator: string|null
 * }>}
 */
async function downloadYouTubeMedia(url) {
  await fs.mkdir(TEMP_ROOT, { recursive: true });

  const jobDir = path.join(
    TEMP_ROOT,
    `youtube-${Date.now()}-${randomUUID()}`
  );
  await fs.mkdir(jobDir, { recursive: true });

  const ytDlpPath = process.env.YTDLP_PATH || "yt-dlp";
  const outputTemplate = path.join(
    jobDir,
    "harmony-%(id)s.%(ext)s"
  );

  const isShort = /\/shorts\//i.test(url);
  const formatSelector = isShort
    ? "b[height<=720][ext=mp4]/b[height<=720]/bv*[height<=720]+ba/b[height<=720]/b"
    : "b[height<=480][ext=mp4]/b[height<=480]/bv*[height<=480]+ba/b[height<=480]/b";

  console.log("YouTube inspection starting.");

  const ytDlpArgs = [
    "--no-playlist",
    "--no-warnings",
    "--newline",
    "--js-runtimes",
    "node",
    "--socket-timeout",
    "20",
    "--retries",
    "2",
    "--fragment-retries",
    "2",
    "--print",
    "before_dl:HARMONY_CREATOR:%(uploader)s",
    "--print",
    "after_move:HARMONY_FILE:%(filepath)s",
    "-f",
    formatSelector,
    "--merge-output-format",
    "mp4",
    "-o",
    outputTemplate,
  ];

  const cookiesPath = process.env.YOUTUBE_COOKIES;
  let authFailure = null;
  if (cookiesPath) {
    console.log("YouTube cookies: ready (public retry is enabled if they are stale).");
  } else {
    console.warn(
      "YouTube cookies: missing — Railway may be blocked as a bot."
    );
  }

  async function runYtDlp(baseArgs, options) {
    const modes = cookiesPath ? ["cookies", "public"] : ["public"];
    const failures = [];
    for (const mode of modes) {
      const args = [...baseArgs];
      if (mode === "cookies") {
        args.push("--cookies", cookiesPath);
      }
      args.push(url);
      try {
        const result = await execFileAsync(ytDlpPath, args, options);
        if (mode === "public" && cookiesPath) {
          console.log("YouTube public retry succeeded after the cookie attempt failed.");
        }
        return result;
      } catch (error) {
        failures.push(error);
        if (mode === "cookies") {
          authFailure ||= classifyAuthenticatedProviderFailure(error, { authenticatedRequest: true });
          console.warn("YouTube cookie attempt failed; retrying publicly.");
        }
      }
    }
    const last = failures.at(-1);
    const details = failures
      .map((error) => String(error?.stderr || error?.message || error))
      .filter(Boolean)
      .join(" | ");
    const failure = new Error(`YouTube access attempts failed: ${details}`);
    failure.cause = last;
    throw failure;
  }

  try {
    const inspectArgs = [
      "--no-playlist",
      "--no-warnings",
      "--js-runtimes",
      "node",
      "--skip-download",
      "--print",
      "HARMONY_DURATION:%(duration)s",
      "--print",
      "HARMONY_CREATOR:%(uploader)s",
      "--print",
      "HARMONY_LIVE:%(live_status)s",
    ];

    const { stdout: inspectStdout } = await runYtDlp(
      inspectArgs,
      {
        windowsHide: true,
        timeout: 60000,
        killSignal: "SIGKILL",
        maxBuffer: 5 * 1024 * 1024,
      }
    );

    const inspectLines = String(inspectStdout).split(/\r?\n/);
    const durationLine = inspectLines.find((line) =>
      line.startsWith("HARMONY_DURATION:")
    );
    const durationSeconds = durationLine
      ? Number.parseFloat(
          durationLine.slice("HARMONY_DURATION:".length).trim()
        )
      : null;
    const inspectCreatorLine = inspectLines.find((line) =>
      line.startsWith("HARMONY_CREATOR:")
    );
    const inspectCreatorValue = inspectCreatorLine
      ? inspectCreatorLine.slice("HARMONY_CREATOR:".length).trim()
      : "";
    const inspectCreator =
      inspectCreatorValue &&
      inspectCreatorValue !== "NA" &&
      inspectCreatorValue !== "None"
        ? inspectCreatorValue
        : null;

    const liveLine = inspectLines.find((line) =>
      line.startsWith("HARMONY_LIVE:")
    );
    const liveStatus = liveLine
      ? liveLine.slice("HARMONY_LIVE:".length).trim().toLowerCase()
      : "";

    // An in-progress livestream has no finished file to download, and yt-dlp
    // would keep recording it until the timeout. Keep the original preview,
    // the same way upcoming live events and long videos already do.
    if (liveStatus === "is_live") {
      console.log(
        "YouTube livestream in progress; using YouTube streaming preview."
      );
      await fs.rm(jobDir, {
        recursive: true,
        force: true,
      });
      return {
        files: [],
        rawDir: null,
        platform: "youtube",
        creator: inspectCreator,
        linkOnly: true,
        linkOnlyReason: "active-live",
        durationSeconds: null,
        ...(authFailure ? { socialAuthFailureKind: authFailure.kind, socialAuthFailureCategory: authFailure.category } : {}),
      };
    }

    if (
      Number.isFinite(durationSeconds) &&
      durationSeconds > MAX_YOUTUBE_UPLOAD_SECONDS
    ) {
      console.log(
        `YouTube long video detected (~${Math.ceil(
          durationSeconds / 60
        )} minutes); using YouTube streaming preview.`
      );
      await fs.rm(jobDir, {
        recursive: true,
        force: true,
      });
      return {
        files: [],
        rawDir: null,
        platform: "youtube",
        creator: inspectCreator,
        linkOnly: true,
        linkOnlyReason: "long-video",
        durationSeconds,
        ...(authFailure ? { socialAuthFailureKind: authFailure.kind, socialAuthFailureCategory: authFailure.category } : {}),
      };
    }

    console.log(
      `YouTube download starting (${isShort ? "Short up to 720p" : "video up to 480p"}).`
    );

    const { stdout } = await runYtDlp(
      ytDlpArgs,
      {
        windowsHide: true,
        timeout: 180000,
        killSignal: "SIGKILL",
        maxBuffer: 30 * 1024 * 1024,
      }
    );

    const lines = String(stdout).split(/\r?\n/);
    const creatorLine = lines.find((line) =>
      line.startsWith("HARMONY_CREATOR:")
    );
    const creatorValue = creatorLine
      ? creatorLine.slice("HARMONY_CREATOR:".length).trim()
      : "";
    const creator =
      creatorValue &&
      creatorValue !== "NA" &&
      creatorValue !== "None"
        ? creatorValue
        : null;

    const downloadedPaths = lines
      .filter((line) => line.startsWith("HARMONY_FILE:"))
      .map((line) =>
        line.slice("HARMONY_FILE:".length).trim()
      )
      .filter(Boolean);

    if (downloadedPaths.length === 0) {
      throw new Error(
        "yt-dlp finished without returning a YouTube media file."
      );
    }

    const files = downloadedPaths
      .map(probeFile)
      .filter((file) => file.isImage || file.isVideo);

    if (files.length === 0) {
      throw new Error(
        "yt-dlp did not produce a supported YouTube media file."
      );
    }

    console.log(
      `YouTube download complete (${files.length} file(s)).`
    );

    return {
      files,
      rawDir: jobDir,
      platform: "youtube",
      creator,
      durationSeconds,
      ...(authFailure ? { socialAuthFailureKind: authFailure.kind, socialAuthFailureCategory: authFailure.category } : {}),
    };
  } catch (error) {
    await fs.rm(jobDir, {
      recursive: true,
      force: true,
    });

    if (
      error &&
      (error.killed || error.signal === "SIGKILL")
    ) {
      throw new Error(
        "YouTube took longer than three minutes to respond."
      );
    }

    const errorMessage = error instanceof Error ? error.message : String(error);
    const isUpcomingLiveEvent = /This live event will begin/i.test(errorMessage);

    console.warn("YouTube download was unavailable; preserving the original platform link.", {
      category: authFailure ? "authenticated_session_failure" : isUpcomingLiveEvent ? "upcoming_live" : "download_unavailable",
    });
    return {
      files: [],
      rawDir: null,
      platform: "youtube",
      creator: null,
      linkOnly: true,
      linkOnlyReason: isUpcomingLiveEvent
        ? "upcoming-live"
        : "download-unavailable",
      durationSeconds: null,
      ...(authFailure ? { socialAuthFailureKind: authFailure.kind, socialAuthFailureCategory: authFailure.category } : {}),
    };
  }
}

function shouldKeepOriginalYouTubePreview(downloadResult) {
  return Boolean(
    downloadResult?.linkOnly &&
    ["long-video", "upcoming-live", "active-live", "download-unavailable"].includes(
      downloadResult.linkOnlyReason
    )
  );
}

module.exports = {
  downloadYouTubeMedia,
  MAX_YOUTUBE_UPLOAD_SECONDS,
  shouldKeepOriginalYouTubePreview,
};
