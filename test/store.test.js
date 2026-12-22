import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.js";
import { ConflictError, AuthError, RateLimitError, NetworkError, FormatError } from "../src/github.js";

const PATH = ".data/shopping.json";
const item = (id, name, done = false) => ({
  id, name, done, addedBy: "claude", addedAt: "2026-12-20T10:00:00Z", doneAt: done ? "2026-12-20T11:00:00Z" : null,
});
const clone = (x) => JSON.parse(JSON.stringify(x));

function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    m,
  };
}

/** In-memory GitHub: sha/etag per file, strict sha check like the real API. */
function fakeClient(initial = {}) {
  const files = new Map(Object.entries(initial).map(([p, f]) => [p, { file: clone(f), n: 1 }]));
  const c = {
    files, gets: [], puts: [], failGet: null, failPut: null, beforePut: null,
    async getFile(path, etag) {
      c.gets.push({ path, etag });
      if (c.failGet) throw c.failGet;
      const f = files.get(path);
      if (!f) return { status: 404 };
      if (etag === `"e${f.n}"`) return { status: 304 };
      return { status: 200, file: clone(f.file), sha: `s${f.n}`, etag: `"e${f.n}"` };
    },
    async putFile(path, file, sha, message) {
      c.puts.push({ path, file: clone(file), sha, message });
      if (c.beforePut) { const h = c.beforePut; c.beforePut = null; h(); }
      if (c.failPut) throw c.failPut;
      const f = files.get(path);
      if (f && sha === undefined) throw new ConflictError(422);
      if (f && sha !== `s${f.n}`) throw new ConflictError(409);
      const n = f ? f.n + 1 : 1;
      files.set(path, { file: clone(file), n });
      return { sha: `s${n}` };
    },
    /** Someone else (Claude) edits the file. */
    external(path, fn) { const f = files.get(path); fn(f.file); f.n += 1; },
  };
  return c;
}

function setup(initial = { [PATH]: { list: "shopping", items: [item("m1", "milk")] } }, extra = {}) {
  const client = fakeClient(initial);
  const storage = fakeStorage();
  let ids = 0;
  const store = createStore({
    client, storage, now: () => "2026-12-21T08:00:00Z", newId: () => `id${++ids}`, ...extra,
  });
  return { client, storage, store };
}
const names = (file) => file.items.map((i) => i.name);

test("enqueue builds ops (add gets newId) and persists the queue", () => {
  const { store, storage } = setup();
  const op = store.enqueue("shopping", { type: "add", name: "yogurt" });
  store.enqueue("shopping", { type: "toggle", id: "m1" });
  assert.deepEqual(op, { type: "add", name: "yogurt", id: "id1" });
  assert.equal(JSON.parse(storage.getItem("lists.queue.shopping")).length, 2);
});

test("getView shows queued ops on the cache; without cache it is an empty list", () => {
  const { store, storage } = setup();
  assert.deepEqual(store.getView("shopping").file, { list: "shopping", items: [] });
  storage.setItem("lists.cache.shopping", JSON.stringify({ file: { list: "shopping", items: [item("m1", "milk")] }, sha: "s1", etag: '"e1"' }));
  store.enqueue("shopping", { type: "add", name: "yogurt" });
  store.enqueue("shopping", { type: "toggle", id: "m1" });
  const v = store.getView("shopping");
  assert.deepEqual(names(v.file), ["yogurt", "milk"]);
  assert.equal(v.file.items[1].done, true);
  assert.equal(v.queue.length, 2);
});

test("sync success: PUT with fresh sha, queue cleared, cache updated, commit message", async () => {
  const { store, client, storage } = setup();
  store.enqueue("shopping", { type: "add", name: "yogurt" });
  const r = await store.sync("shopping");
  assert.deepEqual(r, { ok: true, refused: [], changed: true });
  assert.equal(client.puts.length, 1);
  assert.equal(client.puts[0].sha, "s1");
  assert.equal(client.puts[0].message, "Add yogurt to shopping");
  assert.deepEqual(names(client.files.get(PATH).file), ["yogurt", "milk"]);
  assert.equal(storage.getItem("lists.queue.shopping"), "[]");
  const cache = JSON.parse(storage.getItem("lists.cache.shopping"));
  assert.equal(cache.sha, "s2");
  assert.deepEqual(names(cache.file), ["yogurt", "milk"]);
});

test("commit messages: tick, untick, rename, remove, clear, combined", async () => {
  const start = { list: "shopping", items: [item("a", "milk"), item("b", "eggs", true), item("c", "tea", true)] };
  const cases = [
    [[{ type: "toggle", id: "a" }], "Tick milk"],
    [[{ type: "toggle", id: "b" }], "Untick eggs"],
    [[{ type: "rename", id: "a", name: "oat milk" }], "Rename milk to oat milk"],
    [[{ type: "delete", id: "a" }], "Remove milk from shopping"],
    [[{ type: "clear" }], "Clear 2 done items from shopping"],
    [[{ type: "toggle", id: "a" }, { type: "delete", id: "c" }], "Tick milk; Remove tea from shopping"],
    [[{ type: "toggle", id: "a" }, { type: "toggle", id: "b" }, { type: "toggle", id: "c" }, { type: "delete", id: "a" }],
      "Tick milk; Untick eggs; Untick tea; +1 more"],
  ];
  for (const [ops, msg] of cases) {
    const { store, client } = setup({ [PATH]: start });
    ops.forEach((o) => store.enqueue("shopping", o));
    await store.sync("shopping");
    assert.equal(client.puts[0].message, msg);
  }
});

test("409 then success: replayed on the NEW content, nothing lost", async () => {
  const { store, client } = setup();
  store.enqueue("shopping", { type: "add", name: "yogurt" });
  client.beforePut = () => client.external(PATH, (f) => f.items.unshift(item("z9", "bread")));
  const r = await store.sync("shopping");
  assert.equal(r.ok, true);
  assert.equal(client.puts.length, 2);
  assert.equal(client.puts[1].sha, "s2");
  assert.deepEqual(names(client.files.get(PATH).file), ["yogurt", "bread", "milk"]);
  assert.equal(client.gets[1].etag, undefined, "retry reads without the stale ETag");
});

test("422 is treated like 409", async () => {
  const { store, client } = setup();
  store.enqueue("shopping", { type: "add", name: "yogurt" });
  const real = client.putFile;
  let first = true;
  client.putFile = async (...a) => {
    if (first) { first = false; client.puts.push({}); throw new ConflictError(422); }
    return real.apply(client, a);
  };
  const r = await store.sync("shopping");
  assert.equal(r.ok, true);
  assert.deepEqual(names(client.files.get(PATH).file), ["yogurt", "milk"]);
});

test("three conflicts: no data written, queue and cache kept", async () => {
  const { store, client, storage } = setup();
  store.enqueue("shopping", { type: "add", name: "yogurt" });
  client.failPut = new ConflictError(409);
  const r = await store.sync("shopping");
  assert.deepEqual(r, { ok: false, reason: "conflict" });
  assert.equal(client.puts.length, 3);
  assert.equal(client.gets.length, 3);
  assert.deepEqual(names(client.files.get(PATH).file), ["milk"]);
  assert.equal(JSON.parse(storage.getItem("lists.queue.shopping")).length, 1);
});

for (const [Err, reason, label] of [
  [AuthError, "auth", "AuthError"], [RateLimitError, "rate", "RateLimitError"], [NetworkError, "server", "NetworkError with status"],
]) {
  test(`${label} on write keeps queue and cache`, async () => {
    const { store, client, storage } = setup();
    await store.sync("shopping"); // fill cache
    const cacheBefore = storage.getItem("lists.cache.shopping");
    store.enqueue("shopping", { type: "add", name: "yogurt" });
    client.failPut = new Err(500);
    assert.deepEqual(await store.sync("shopping"), { ok: false, reason });
    assert.equal(JSON.parse(storage.getItem("lists.queue.shopping")).length, 1);
    assert.equal(storage.getItem("lists.cache.shopping"), cacheBefore);
  });
  test(`${label} on read keeps queue and cache`, async () => {
    const { store, client, storage } = setup();
    await store.sync("shopping");
    const cacheBefore = storage.getItem("lists.cache.shopping");
    store.enqueue("shopping", { type: "toggle", id: "m1" });
    client.failGet = new Err(500);
    assert.deepEqual(await store.sync("shopping"), { ok: false, reason });
    assert.equal(JSON.parse(storage.getItem("lists.queue.shopping")).length, 1);
    assert.equal(storage.getItem("lists.cache.shopping"), cacheBefore);
    assert.equal(client.puts.length, 0);
  });
}

test("fetch that threw (no status) is offline; a bad file is format", async () => {
  const { store, client } = setup();
  store.enqueue("shopping", { type: "toggle", id: "m1" });
  client.failGet = new NetworkError();
  assert.deepEqual(await store.sync("shopping"), { ok: false, reason: "offline" });
  client.failGet = new FormatError();
  assert.deepEqual(await store.sync("shopping"), { ok: false, reason: "format" });
});

test("304 uses the cache: ETag sent, queue still replayed on the cached file", async () => {
  const { store, client } = setup();
  await store.sync("shopping");
  store.enqueue("shopping", { type: "toggle", id: "m1" });
  const r = await store.sync("shopping");
  assert.equal(r.ok, true);
  assert.equal(client.gets[1].etag, '"e1"');
  assert.equal(client.puts.at(-1).sha, "s1");
  assert.equal(client.files.get(PATH).file.items[0].done, true);
});

test("plain refresh with empty queue: read only, no PUT, cache updated", async () => {
  const { store, client, storage } = setup();
  const r = await store.sync("shopping");
  assert.deepEqual(r, { ok: true, refused: [], changed: false });
  assert.equal(client.puts.length, 0);
  assert.deepEqual(names(JSON.parse(storage.getItem("lists.cache.shopping")).file), ["milk"]);
  client.external(PATH, (f) => f.items.push(item("z", "salt")));
  await store.sync("shopping");
  assert.deepEqual(names(store.getView("shopping").file), ["milk", "salt"]);
});

test("first run: 404 -> file created, then the queue is applied", async () => {
  const { store, client } = setup({});
  store.enqueue("shopping", { type: "add", name: "yogurt" });
  const r = await store.sync("shopping");
  assert.equal(r.ok, true);
  assert.deepEqual(client.puts[0], { path: PATH, file: { list: "shopping", items: [] }, sha: undefined, message: "Create shopping" });
  assert.equal(client.puts[1].sha, "s1");
  assert.deepEqual(names(client.files.get(PATH).file), ["yogurt"]);
});

test("first run: conflict on create -> read the file instead", async () => {
  const { store, client } = setup({});
  store.enqueue("shopping", { type: "add", name: "yogurt" });
  client.beforePut = () => client.files.set(PATH, { file: { list: "shopping", items: [item("c1", "claude item")] }, n: 1 });
  const r = await store.sync("shopping");
  assert.equal(r.ok, true);
  assert.deepEqual(names(client.files.get(PATH).file), ["yogurt", "claude item"]);
});

test("ops enqueued during a sync survive", async () => {
  const { store, client, storage } = setup();
  store.enqueue("shopping", { type: "add", name: "yogurt" });
  client.beforePut = () => store.enqueue("shopping", { type: "add", name: "tea" });
  const r = await store.sync("shopping");
  assert.equal(r.ok, true);
  const q = JSON.parse(storage.getItem("lists.queue.shopping"));
  assert.equal(q.length, 1);
  assert.equal(q[0].name, "tea");
  assert.deepEqual(names(client.files.get(PATH).file), ["yogurt", "milk"]);
  await store.sync("shopping");
  assert.deepEqual(names(client.files.get(PATH).file), ["tea", "yogurt", "milk"]);
});

test("unchanged replay (no-op op) makes no PUT and clears the queue", async () => {
  const { store, client, storage } = setup();
  store.enqueue("shopping", { type: "toggle", id: "gone" });
  const r = await store.sync("shopping");
  assert.deepEqual(r, { ok: true, refused: [], changed: false });
  assert.equal(client.puts.length, 0);
  assert.equal(storage.getItem("lists.queue.shopping"), "[]");
});

test("refused strings are returned to the caller", async () => {
  const { store } = setup();
  store.enqueue("shopping", { type: "add", name: "MILK " });
  const r = await store.sync("shopping");
  assert.deepEqual(r, { ok: true, refused: ["Already on the list"], changed: false });
});

test("lists are independent; sync runs inside the injected lock", async () => {
  const locks = [];
  const lock = (name, fn) => { locks.push(name); return fn(); };
  const { store, client } = setup({
    [PATH]: { list: "shopping", items: [] },
    ".data/todo.json": { list: "todo", items: [] },
  }, { lock });
  store.enqueue("todo", { type: "add", name: "call mum" });
  await store.sync("shopping");
  await store.sync("todo");
  assert.deepEqual(locks, ["shopping", "todo"]);
  assert.equal(client.files.get(PATH).file.items.length, 0);
  assert.equal(client.files.get(".data/todo.json").file.items[0].startDate, "2026-12-21");
});

test("a non-client error is not swallowed", async () => {
  const { store, client } = setup();
  client.failGet = new TypeError("bug");
  await assert.rejects(store.sync("shopping"), TypeError);
});

test("deadline ops: queue keeps date or null, commit messages match the app", async () => {
  const path = ".data/todo.json";
  const { store, client, storage } = setup({ [path]: { list: "todo", items: [item("t1", "tax return")] } });
  await store.sync("todo");
  store.enqueue("todo", { type: "deadline", id: "t1", deadline: "2026-12-30" });
  assert.deepEqual(JSON.parse(storage.getItem("lists.queue.todo")), [{ type: "deadline", id: "t1", deadline: "2026-12-30" }]);
  assert.equal(store.getView("todo").file.items[0].deadline, "2026-12-30");
  await store.sync("todo");
  assert.equal(client.puts.at(-1).message, "Set deadline of tax return to 2026-12-30");

  store.enqueue("todo", { type: "deadline", id: "t1", deadline: null });
  assert.deepEqual(JSON.parse(storage.getItem("lists.queue.todo")), [{ type: "deadline", id: "t1", deadline: null }]);
  await store.sync("todo");
  assert.equal(client.puts.at(-1).message, "Remove deadline of tax return");
  assert.equal(client.files.get(path).file.items[0].deadline, null);
});

test("deadline: a rename made elsewhere is kept; a removed to-do commits nothing", async () => {
  const path = ".data/todo.json";
  const { store, client } = setup({ [path]: { list: "todo", items: [item("t1", "tax return")] } });
  await store.sync("todo");
  store.enqueue("todo", { type: "deadline", id: "t1", deadline: "2026-12-30" });
  client.external(path, (f) => { f.items[0].name = "tax form"; });
  await store.sync("todo");
  const saved = client.files.get(path).file.items[0];
  assert.deepEqual([saved.name, saved.deadline], ["tax form", "2026-12-30"]);

  store.enqueue("todo", { type: "deadline", id: "t1", deadline: "2027-01-01" });
  client.external(path, (f) => { f.items = []; });
  const puts = client.puts.length;
  await store.sync("todo");
  assert.equal(client.puts.length, puts);
  assert.equal(store.getView("todo").queue.length, 0);
});
