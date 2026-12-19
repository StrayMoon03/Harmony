const test = require("node:test");
const assert = require("node:assert/strict");

const {
  shouldKeepOriginalYouTubePreview,
} = require("./youtubeDownloader");

test("keeps an intentional long-video streaming preview without reporting an error", () => {
  assert.equal(
    shouldKeepOriginalYouTubePreview({
      linkOnly: true,
      linkOnlyReason: "long-video",
    }),
    true
  );
});

test("keeps an upcoming live-event preview without reporting an error", () => {
  assert.equal(
    shouldKeepOriginalYouTubePreview({
      linkOnly: true,
      linkOnlyReason: "upcoming-live",
    }),
    true
  );
});

test("keeps the original YouTube player when download access is unavailable", () => {
  assert.equal(
    shouldKeepOriginalYouTubePreview({
      linkOnly: true,
      linkOnlyReason: "download-unavailable",
    }),
    true
  );
});

test("does not treat a non-link-only result as an original-player fallback", () => {
  assert.equal(
    shouldKeepOriginalYouTubePreview({
      linkOnly: false,
      linkOnlyReason: "download-unavailable",
    }),
    false
  );
  assert.equal(shouldKeepOriginalYouTubePreview(null), false);
});

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { downloadYouTubeMedia } = require("./youtubeDownloader");

// Fake yt-dlp: answers the inspection prints from FAKE_* env vars and records
// whether a real download was attempted.
function makeFakeYtDlp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harmony-fake-ytdlp-"));
  const bin = path.join(dir, "yt-dlp");
  fs.writeFileSync(
    bin,
    `#!/bin/sh
for a in "$@"; do
  if [ "$a" = "--skip-download" ]; then
    echo "HARMONY_DURATION:$FAKE_DURATION"
    echo "HARMONY_CREATOR:Fake Creator"
    echo "HARMONY_LIVE:$FAKE_LIVE"
    exit 0
  fi
done
touch "$FAKE_MARKER"
echo "ERROR: fake download attempted" >&2
exit 1
`,
    { mode: 0o755 }
  );
  return { bin, marker: path.join(dir, "downloaded") };
}

async function withFakeYtDlp(env, fn) {
  const fake = makeFakeYtDlp();
  const saved = { ...process.env };
  process.env.YTDLP_PATH = fake.bin;
  delete process.env.YOUTUBE_COOKIES;
  Object.assign(process.env, env, { FAKE_MARKER: fake.marker });
  try {
    return await fn(fake);
  } finally {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

test("keeps an in-progress livestream preview without reporting an error", () => {
  assert.equal(
    shouldKeepOriginalYouTubePreview({ linkOnly: true, linkOnlyReason: "active-live" }),
    true
  );
});

test("an in-progress livestream returns the streaming preview without downloading", async () => {
  await withFakeYtDlp({ FAKE_DURATION: "NA", FAKE_LIVE: "is_live" }, async (fake) => {
    const result = await downloadYouTubeMedia("https://www.youtube.com/live/ve0lKQdC-xE");
    assert.equal(result.linkOnly, true);
    assert.equal(result.linkOnlyReason, "active-live");
    assert.equal(result.creator, "Fake Creator");
    assert.equal(shouldKeepOriginalYouTubePreview(result), true);
    assert.equal(fs.existsSync(fake.marker), false);
  });
});

test("a finished livestream recording still goes on to download", async () => {
  await withFakeYtDlp({ FAKE_DURATION: "120", FAKE_LIVE: "was_live" }, async (fake) => {
    const result = await downloadYouTubeMedia("https://www.youtube.com/watch?v=ve0lKQdC-xE");
    assert.equal(fs.existsSync(fake.marker), true);
    assert.notEqual(result.linkOnlyReason, "active-live");
  });
});

test("a long finished livestream recording still uses the long-video preview", async () => {
  await withFakeYtDlp({ FAKE_DURATION: "30435", FAKE_LIVE: "was_live" }, async (fake) => {
    const result = await downloadYouTubeMedia("https://www.youtube.com/watch?v=ve0lKQdC-xE");
    assert.equal(result.linkOnlyReason, "long-video");
    assert.equal(fs.existsSync(fake.marker), false);
  });
});
