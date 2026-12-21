import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createClient, ConflictError, AuthError, RateLimitError, NetworkError, FormatError,
} from "../src/github.js";

const TOKEN = "github_pat_SECRET123";
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

/** Fake fetch: records calls, answers with a queued Response. */
function fake(...answers) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return a;
  };
  f.calls = calls;
  return f;
}
const res = (status, body, headers = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers });

const FILE = { list: "shopping", items: [{ id: "a1", name: "Árpa", done: false }] };

test("getFile decodes base64 UTF-8 (accents) and returns sha and etag", async () => {
  const text = JSON.stringify(FILE, null, 2) + "\n";
  // GitHub wraps base64 in lines
  const wrapped = b64(text).replace(/(.{60})/g, "$1\n");
  const f = fake(res(200, { content: wrapped, sha: "s1" }, { etag: '"e1"' }));
  const r = await createClient({ token: TOKEN, fetch: f }).getFile(".data/shopping.json");
  assert.equal(r.status, 200);
  assert.equal(r.file.items[0].name, "Árpa");
  assert.equal(r.sha, "s1");
  assert.equal(r.etag, '"e1"');
});

test("getFile sends If-None-Match and returns 304 without body", async () => {
  const f = fake(res(304));
  const r = await createClient({ token: TOKEN, fetch: f }).getFile(".data/todo.json", '"e1"');
  assert.deepEqual(r, { status: 304 });
  assert.equal(f.calls[0].init.headers["If-None-Match"], '"e1"');
});

test("getFile without etag sends no If-None-Match", async () => {
  const f = fake(res(404, { message: "Not Found" }));
  await createClient({ token: TOKEN, fetch: f }).getFile(".data/todo.json");
  assert.equal("If-None-Match" in f.calls[0].init.headers, false);
});

test("getFile 404 returns {status:404}", async () => {
  const f = fake(res(404, { message: "Not Found" }));
  assert.deepEqual(await createClient({ token: TOKEN, fetch: f }).getFile("x"), { status: 404 });
});

test("headers, cache and URL: token only in Authorization", async () => {
  const f = fake(res(304));
  await createClient({ token: TOKEN, fetch: f }).getFile(".data/shopping.json", '"e"');
  const { url, init } = f.calls[0];
  assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(init.headers.Accept, "application/vnd.github+json");
  assert.equal(init.headers["X-GitHub-Api-Version"], "2022-11-28");
  assert.equal(init.cache, "no-store");
  assert.ok(!url.includes(TOKEN));
  assert.ok(url.startsWith("https://api.github.com/repos/zzt108/Lists/contents/.data/shopping.json"));
  assert.ok(!url.includes("raw.githubusercontent.com"));
});

test("putFile sends serialized base64 UTF-8, sha, branch, message; returns new sha", async () => {
  const f = fake(res(200, { content: { sha: "s2" } }));
  const r = await createClient({ token: TOKEN, fetch: f }).putFile(".data/shopping.json", FILE, "s1", "Tick milk");
  assert.deepEqual(r, { sha: "s2" });
  const { init } = f.calls[0];
  assert.equal(init.method, "PUT");
  const body = JSON.parse(init.body);
  assert.equal(body.sha, "s1");
  assert.equal(body.branch, "master");
  assert.equal(body.message, "Tick milk");
  assert.equal(Buffer.from(body.content, "base64").toString("utf8"), JSON.stringify(FILE, null, 2) + "\n");
  assert.equal(init.cache, "no-store");
  assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
});

test("putFile omits sha when creating (201)", async () => {
  const f = fake(res(201, { content: { sha: "n1" } }));
  const r = await createClient({ token: TOKEN, fetch: f }).putFile("p", FILE, undefined, "Create");
  assert.equal(r.sha, "n1");
  assert.equal("sha" in JSON.parse(f.calls[0].init.body), false);
});

test("accented name round-trips put -> get through base64", async () => {
  const put = fake(res(200, { content: { sha: "s" } }));
  await createClient({ token: TOKEN, fetch: put }).putFile("p", FILE, "s0", "m");
  const sent = JSON.parse(put.calls[0].init.body).content;
  const get = fake(res(200, { content: sent, sha: "s" }));
  const r = await createClient({ token: TOKEN, fetch: get }).getFile("p");
  assert.deepEqual(r.file, FILE);
});

const mapping = [
  ["GET", 409, [], ConflictError],
  ["GET", 422, [], ConflictError],
  ["GET", 401, [], AuthError],
  ["GET", 403, [], AuthError],
  ["GET", 403, [["x-ratelimit-remaining", "0"]], RateLimitError],
  ["GET", 403, [["retry-after", "60"]], RateLimitError],
  ["GET", 403, [["x-ratelimit-remaining", "12"]], AuthError],
  ["GET", 429, [], RateLimitError],
  ["GET", 500, [], NetworkError],
  ["PUT", 409, [], ConflictError],
  ["PUT", 422, [], ConflictError],
  ["PUT", 401, [], AuthError],
  ["PUT", 403, [], AuthError],
  ["PUT", 403, [["x-ratelimit-remaining", "0"]], RateLimitError],
  ["PUT", 429, [["retry-after", "5"]], RateLimitError],
  ["PUT", 502, [], NetworkError],
];
for (const [verb, status, hdrs, Cls] of mapping) {
  test(`${verb} ${status} ${hdrs.map((h) => h.join("=")).join(",")} -> ${Cls.name}`, async () => {
    const f = fake(res(status, { message: `echo ${TOKEN}` }, Object.fromEntries(hdrs)));
    const c = createClient({ token: TOKEN, fetch: f });
    const run = verb === "GET" ? c.getFile("p") : c.putFile("p", FILE, "s", "m");
    await assert.rejects(run, (e) => {
      assert.ok(e instanceof Cls, `got ${e.name}`);
      assert.equal(e.status, status);
      assert.ok(e.message.includes(String(status)));
      assert.ok(!e.message.includes(TOKEN), "token in message");
      assert.ok(!String(e.stack).includes(TOKEN), "token in stack");
      return true;
    });
  });
}

test("fetch throwing -> NetworkError, token not in message even if the cause has it", async () => {
  for (const verb of ["GET", "PUT"]) {
    const f = fake(new TypeError(`failed ${TOKEN}`));
    const c = createClient({ token: TOKEN, fetch: f });
    const run = verb === "GET" ? c.getFile("p") : c.putFile("p", FILE, "s", "m");
    await assert.rejects(run, (e) => e instanceof NetworkError && !e.message.includes(TOKEN));
  }
});

for (const [label, text] of [["no items array", "{}"], ["not JSON", "hello"]]) {
  test(`getFile on a file with ${label} throws FormatError`, async () => {
    const f = fake(res(200, { content: b64(text), sha: "s1" }));
    await assert.rejects(
      createClient({ token: TOKEN, fetch: f }).getFile(".data/shopping.json"),
      (e) => e instanceof FormatError && !e.message.includes(TOKEN),
    );
  });
}
