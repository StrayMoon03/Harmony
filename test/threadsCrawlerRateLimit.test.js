const test = require("node:test");
const assert = require("node:assert/strict");
const { fetchExactOpenGraphFallback } = require("../src/modules/media/threadsDownloader");

const POST = "https://www.threads.com/@someone/post/DhTSDPfgASw";
const PAGE = `<meta property="og:url" content="${POST}"><meta property="og:video" content="https://scontent.cdninstagram.com/v/a.mp4">`;

async function run(t, statuses) {
  const realFetch = global.fetch;
  const cookies = process.env.THREADS_COOKIES;
  delete process.env.THREADS_COOKIES;
  t.after(() => {
    global.fetch = realFetch;
    if (cookies !== undefined) process.env.THREADS_COOKIES = cookies;
  });
  let calls = 0;
  global.fetch = async () => {
    const status = statuses[calls++] ?? statuses.at(-1);
    return { status, ok: status === 200, url: POST, text: async () => PAGE };
  };
  const result = await fetchExactOpenGraphFallback(POST, { rateLimitDelayMs: 1 });
  return { result, calls };
}

test("retries the anonymous crawler pass once after all requests are rate limited", async (t) => {
  const { result, calls } = await run(t, [429, 429, 429, 429, 200]);
  assert.match(result.video, /a\.mp4/);
  assert.equal(calls, 5);
});

test("stops after one rate-limit retry", async (t) => {
  const { result, calls } = await run(t, [429]);
  assert.equal(result, null);
  assert.equal(calls, 8);
});

test("does not retry for other HTTP errors", async (t) => {
  const { result, calls } = await run(t, [404]);
  assert.equal(result, null);
  assert.equal(calls, 4);
});
