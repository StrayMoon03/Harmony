const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

const {
  findInstagramLinks,
  extractInstagramId,
} = require("../src/modules/media/instagram");
const {
  isInstagramShareLink,
  resolveInstagramShareUrl,
} = require("../src/modules/media/instagramShare");

const REAL = "https://www.instagram.com/reel/Dgu0rwWSDyJ/?knvt=abc";

function redirectResponse(location, status = 302) {
  return { status, headers: new Headers(location ? { location } : {}) };
}

function mockFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const route = routes[url];
    if (route instanceof Error) throw route;
    return route ?? { status: 404, headers: new Headers() };
  };
  impl.calls = calls;
  return impl;
}

test("regex recognizes share link variants and keeps existing links", () => {
  const found = findInstagramLinks([
    "https://www.instagram.com/share/BAWWbVGdmg",
    "https://www.instagram.com/share/reel/BAUoJ8BWcu/?igsh=abc",
    "https://instagram.com/share/p/XyZ_-123",
    "https://www.instagram.com/reel/ABC123/",
    "https://www.instagram.com/reels/ABC123/",
    "https://www.instagram.com/p/ABC123/",
    "https://www.instagram.com/tv/ABC123/",
  ].join(" "));
  assert.equal(found.length, 7);
  assert.equal(found[1], "https://www.instagram.com/share/reel/BAUoJ8BWcu/?igsh=abc");
  assert.deepEqual(findInstagramLinks("https://www.instagram.com/someuser/"), []);
  assert.deepEqual(findInstagramLinks("https://www.instagram.com/share/"), []);
});

test("a share code is never mistaken for a post shortcode", () => {
  for (const url of [
    "https://www.instagram.com/share/BAWWbVGdmg",
    "https://www.instagram.com/share/reel/BAWWbVGdmg",
    "https://www.instagram.com/share/p/BAWWbVGdmg",
  ]) {
    assert.equal(extractInstagramId(url), null);
    assert.equal(isInstagramShareLink(url), true);
  }
  assert.equal(extractInstagramId("https://www.instagram.com/reel/ABC123/"), "ABC123");
  assert.equal(isInstagramShareLink("https://www.instagram.com/reel/ABC123/"), false);
  assert.equal(isInstagramShareLink("https://example.com/share/ABC123"), false);
});

test("resolves each share variant to the canonical reel URL without cookies", async () => {
  for (const url of [
    "https://www.instagram.com/share/BAWWbVGdmg",
    "https://www.instagram.com/share/reel/BAWWbVGdmg/",
    "https://www.instagram.com/share/p/BAWWbVGdmg?igsh=zzz",
    "https://instagram.com/share/BAWWbVGdmg",
  ]) {
    const fetchImpl = mockFetch({
      "https://www.instagram.com/share/BAWWbVGdmg": redirectResponse(REAL),
      "https://www.instagram.com/share/reel/BAWWbVGdmg/": redirectResponse(REAL),
      "https://www.instagram.com/share/p/BAWWbVGdmg": redirectResponse(REAL),
    });
    assert.equal(
      await resolveInstagramShareUrl(url, { fetchImpl }),
      "https://www.instagram.com/reel/Dgu0rwWSDyJ/"
    );
    assert.equal(fetchImpl.calls.length, 1);
    const init = fetchImpl.calls[0].init;
    assert.equal(init.redirect, "manual");
    assert.equal(init.credentials, "omit");
    assert.equal(init.headers.Cookie ?? init.headers.cookie, undefined);
    assert.ok(!fetchImpl.calls[0].url.includes("igsh"));
  }
});

test("resolves /p/ targets and follows an intermediate Instagram redirect", async () => {
  const fetchImpl = mockFetch({
    "https://www.instagram.com/share/AAA111": redirectResponse("/share/BBB222/"),
    "https://www.instagram.com/share/BBB222/": redirectResponse("https://www.instagram.com/p/POST999/?x=1"),
  });
  assert.equal(
    await resolveInstagramShareUrl("https://www.instagram.com/share/AAA111", { fetchImpl }),
    "https://www.instagram.com/p/POST999/"
  );
  assert.equal(fetchImpl.calls.length, 2);
});

test("resolution failures throw instead of returning something unusable", async () => {
  const share = "https://www.instagram.com/share/NOPE123";
  const cases = {
    "200 with no redirect": { status: 200, headers: new Headers() },
    "redirect to login": redirectResponse("https://www.instagram.com/accounts/login/?next=/x"),
    "redirect to another host": redirectResponse("https://example.com/reel/ABC/"),
    "redirect without location": { status: 302, headers: new Headers() },
    "network error": new Error("boom"),
  };
  for (const [label, route] of Object.entries(cases)) {
    const fetchImpl = mockFetch({ [share]: route });
    await assert.rejects(
      () => resolveInstagramShareUrl(share, { fetchImpl }),
      /Instagram|share link/i,
      label
    );
  }
  const loop = mockFetch({ [share]: redirectResponse(share) });
  await assert.rejects(() => resolveInstagramShareUrl(share, { fetchImpl: loop }), /too many/i);
  await assert.rejects(
    () => resolveInstagramShareUrl("https://www.instagram.com/reel/ABC/", { fetchImpl: loop }),
    /Not an Instagram share link/
  );
});

const localRequire = createRequire(path.join(__dirname, "../src/handlers/mediaHandler.js"));

async function handlerHarness(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "instagram-share-"));
  const file = path.join(root, "original.jpg");
  await fs.writeFile(file, "PHOTO");
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const state = { downloads: [], errors: [], inserted: [], rows: new Map(), output: [] };
  const originalLifecycle = localRequire("../modules/media/messageLifecycle");
  const stubs = {
    "../services/ytDlp": { getMediaInfo: async () => ({ _raw: {} }) },
    "../services/socialPostInformation": { enrichCard: async () => {}, enrichTextCard: async (p) => p },
    "../modules/media/messageLifecycle": {
      ...originalLifecycle,
      withMediaLifecycle: async (_m, work) =>
        work({ markRetrieved: async () => {}, finishFailure: async () => true }),
      sendStandaloneNotice: async () => ({ id: "notice" }),
      deleteOriginalAfterSuccess: async () => true,
    },
    "../modules/media/downloader": {
      ...localRequire("../modules/media/downloader"),
      downloadMedia: async (url) => {
        state.downloads.push(url);
        return { files: [{ path: file, isImage: true, isVideo: false, mime: "image/jpeg" }], rawDir: root, creator: "official" };
      },
    },
    "../stores/shareStore": {
      find: (platform, id) => state.rows.get(platform + ":" + id) ?? null,
      insert: (row) => {
        state.inserted.push(row);
        state.rows.set(row.platform + ":" + row.mediaId, { ...row, shared_at: "2026-12-14T12:00:00Z", shared_by_id: row.sharedById });
      },
      addOutputMessage: () => {},
    },
    "../services/operationsStatusService": { recordSocialSuccess: () => {}, recordSocialAuthFailure: () => {} },
    "../services/errorInboxService": { logMediaError: async (_m, error) => { state.errors.push(error); } },
  };
  const module = { exports: {} };
  const handlerPath = path.join(__dirname, "../src/handlers/mediaHandler.js");
  vm.runInNewContext(await fs.readFile(handlerPath, "utf8"), {
    require: (name) => stubs[name] || localRequire(name),
    module, process, Buffer, URL, URLSearchParams,
    console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout,
  }, { filename: handlerPath });
  const makeMessage = (content) => ({
    id: "m", content, author: { id: "456", username: "Member", bot: false },
    member: { displayName: "Member" }, guild: { id: "guild" },
    suppressEmbeds: async () => {}, delete: async () => {}, reply: async () => ({}),
    channel: { id: "channel", sendTyping: async () => {}, send: async (payload) => { const s = { id: "out" + state.output.length, channelId: "channel", payload }; state.output.push(s); return s; } },
  });
  return { handler: module.exports, state, makeMessage };
}

test("handler resolves a share link, runs the normal path on the real URL, and dedupes by shortcode", async (t) => {
  const h = await handlerHarness(t);
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = mockFetch({
    "https://www.instagram.com/share/BAWWbVGdmg": redirectResponse(REAL),
    "https://www.instagram.com/share/BAUoJ8BWcu": redirectResponse("https://www.instagram.com/reel/Dgu0rwWSDyJ/?other=1"),
  });

  await h.handler.handleMediaMessage(h.makeMessage("look https://www.instagram.com/share/BAWWbVGdmg"));
  assert.deepEqual(h.state.downloads, ["https://www.instagram.com/reel/Dgu0rwWSDyJ/"]);
  assert.equal(h.state.inserted.length, 1);
  assert.equal(h.state.inserted[0].mediaId, "Dgu0rwWSDyJ");
  assert.equal(h.state.errors.length, 0);

  // A different share link and the plain reel URL for the same post are duplicates.
  await h.handler.handleMediaMessage(h.makeMessage("https://www.instagram.com/share/BAUoJ8BWcu"));
  await h.handler.handleMediaMessage(h.makeMessage("https://www.instagram.com/reel/Dgu0rwWSDyJ/"));
  assert.equal(h.state.downloads.length, 1);
  assert.equal(h.state.inserted.length, 1);
});

test("handler files a normal error report when a share link cannot be resolved", async (t) => {
  const h = await handlerHarness(t);
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = mockFetch({
    "https://www.instagram.com/share/BADCODE123": { status: 200, headers: new Headers() },
  });
  await h.handler.handleMediaMessage(h.makeMessage("https://www.instagram.com/share/BADCODE123"));
  assert.equal(h.state.errors.length, 1);
  assert.match(h.state.errors[0].message, /could not resolve this Instagram share link/i);
  assert.equal(h.state.downloads.length, 0);
  assert.equal(h.state.inserted.length, 0);
});

test("forget command key matches the share flow key for a share link", async (t) => {
  const { resolveShareKey } = require("../src/commands/forgetShare");
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = mockFetch({
    "https://www.instagram.com/share/BAWWbVGdmg": redirectResponse(REAL),
  });
  assert.deepEqual(
    await resolveShareKey("https://www.instagram.com/share/BAWWbVGdmg"),
    { platform: "instagram", mediaId: "Dgu0rwWSDyJ" }
  );
  assert.deepEqual(
    await resolveShareKey("https://www.instagram.com/reel/Dgu0rwWSDyJ/"),
    { platform: "instagram", mediaId: "Dgu0rwWSDyJ" }
  );
});

