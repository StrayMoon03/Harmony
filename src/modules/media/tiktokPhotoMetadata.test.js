const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  readTikTokGalleryMetadata,
} = require("./tiktokDownloader");

test("reads TikTok photo creator and date from gallery-dl metadata sidecars", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tiktok-meta-"));
  const nested = path.join(dir, "tiktok", "minimgnues");
  await fs.mkdir(nested, { recursive: true });
  await fs.writeFile(
    path.join(nested, "post.jpg.json"),
    JSON.stringify({
      createTime: "1794157466",
      date: "2026-11-08 17:04:26",
      author: { nickname: "minimgnues", uniqueId: "minimgnues" },
    })
  );
  await fs.writeFile(path.join(nested, "post.jpg"), "not-json");

  const result = await readTikTokGalleryMetadata(dir);
  assert.equal(result.creator, "minimgnues");
  assert.equal(result.originalDate.toISOString(), "2026-11-08T17:04:26.000Z");
});

test("returns null creator when photo metadata sidecars are absent", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tiktok-meta-empty-"));
  const result = await readTikTokGalleryMetadata(dir);
  assert.equal(result.creator, null);
  assert.equal(result.originalDate, null);
});
