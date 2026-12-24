import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore, isOldRead } from "../src/store.js";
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

/**
 * In-memory GitHub: sha/etag per file, strict sha check like the real API. Every save gets a new sha,
 * also when the content was there before (GitHub would repeat the sha).
 */
function fakeClient(initial = {}) {
  const files = new Map(Object.entries(initial).map(([p, f]) => [p, { file: clone(f), n: 1 }]));
  /** Every version a file has had: `<path> <sha>` -> { file, n }. */
  const history = new Map();
  const highest = new Map();
  const remember = (path) => {
    const f = files.get(path);
    if (!f) return;
    history.set(`${path} s${f.n}`, clone(f));
    highest.set(path, Math.max(highest.get(path) ?? 0, f.n));
  };
  const nextN = (path) => { remember(path); return (highest.get(path) ?? 0) + 1; };
  const answer = (f) => ({ status: 200, file: clone(f.file), sha: `s${f.n}`, etag: `"e${f.n}"` });
  const c = {
    files, gets: [], puts: [], failGet: null, failPut: null, beforePut: null,
    /** Messages of the accepted saves; `puts` also holds the rejected ones. */
    commits: [],
    /** So many next saves are stored, but their answer never arrives. */
    loseAnswers: 0,
    /** The next reads return these earlier versions (shas), whatever the ETag. */
    oldReads: [],
    async getFile(path, etag) {
      c.gets.push({ path, etag });
      if (c.failGet) throw c.failGet;
      remember(path);
      if (c.oldReads.length > 0) return answer(history.get(`${path} ${c.oldReads.shift()}`));
      const f = files.get(path);
      if (!f) return { status: 404 };
      if (etag === `"e${f.n}"`) return { status: 304 };
      return answer(f);
    },
    async putFile(path, file, sha, message) {
      c.puts.push({ path, file: clone(file), sha, message });
      if (c.beforePut) { const h = c.beforePut; c.beforePut = null; h(); }
      if (c.failPut) throw c.failPut;
      const f = files.get(path);
      if (f && sha === undefined) throw new ConflictError(422);
      if (f && sha !== `s${f.n}`) throw new ConflictError(409);
      const n = nextN(path);
      files.set(path, { file: clone(file), n });
      remember(path);
      c.commits.push(message);
      if (c.loseAnswers > 0) { c.loseAnswers -= 1; throw new NetworkError(); }
      return { sha: `s${n}` };
    },
    /** Someone else (Claude) edits the file. */
    external(path, fn) { const n = nextN(path); const f = files.get(path); fn(f.file); f.n = n; },
    /** Someone else puts an earlier version back; the same content has the same sha again. */
    restore(path, sha) { remember(path); files.set(path, clone(history.get(`${path} ${sha}`))); },
    sha: (path) => `s${files.get(path).n}`,
  };
  return c;
}

/** A clock the tests can move; the same text form as in `src/main.js`. */
function fakeClock(start = "2026-12-21T08:00:00Z") {
  let ms = Date.parse(start);
  return { now: () => new Date(ms).toISOString().replace(".000Z", "Z"), pass: (seconds) => { ms += seconds * 1000; } };
}

function setup(initial = { [PATH]: { list: "shopping", items: [item("m1", "milk")] } }, extra = {}) {
  const client = fakeClient(initial);
  const storage = fakeStorage();
  const clock = fakeClock();
  let ids = 0;
  const store = createStore({
    client, storage, now: clock.now, newId: () => `id${++ids}`, ...extra,
  });
  return { client, storage, store, clock };
}
const names = (file) => file.items.map((i) => i.name);

test("enqueue builds ops (add gets newId) and persists the queue", () => {
  const { store, storage } = setup();
  const op = store.enqueue("shopping", { type: "add", name: "yogurt" });
  store.enqueue("shopping", { type: "toggle", id: "m1", done: true });
  assert.deepEqual(op, { type: "add", name: "yogurt", id: "id1" });
  assert.equal(JSON.parse(storage.getItem("lists.queue.shopping")).length, 2);
});

test("getView shows queued ops on the cache; without cache it is an empty list", () => {
  const { store, storage } = setup();
  assert.deepEqual(store.getView("shopping").file, { list: "shopping", items: [] });
  storage.setItem("lists.cache.shopping", JSON.stringify({ file: { list: "shopping", items: [item("m1", "milk")] }, sha: "s1", etag: '"e1"' }));
  store.enqueue("shopping", { type: "add", name: "yogurt" });
  store.enqueue("shopping", { type: "toggle", id: "m1", done: true });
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
    [[{ type: "toggle", id: "a", done: true }], "Tick milk"],
    [[{ type: "toggle", id: "b", done: false }], "Untick eggs"],
    [[{ type: "rename", id: "a", name: "oat milk" }], "Rename milk to oat milk"],
    [[{ type: "delete", id: "a" }], "Remove milk from shopping"],
    [[{ type: "clear" }], "Clear 2 done items from shopping"],
    [[{ type: "toggle", id: "a", done: true }, { type: "delete", id: "c" }], "Tick milk; Remove tea from shopping"],
    [[{ type: "toggle", id: "a", done: true }, { type: "toggle", id: "b", done: false }, { type: "toggle", id: "c", done: false }, { type: "delete", id: "a" }],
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
    store.enqueue("shopping", { type: "toggle", id: "m1", done: true });
    client.failGet = new Err(500);
    assert.deepEqual(await store.sync("shopping"), { ok: false, reason });
    assert.equal(JSON.parse(storage.getItem("lists.queue.shopping")).length, 1);
    assert.equal(storage.getItem("lists.cache.shopping"), cacheBefore);
    assert.equal(client.puts.length, 0);
  });
}

test("fetch that threw (no status) is offline; a bad file is format", async () => {
  const { store, client } = setup();
  store.enqueue("shopping", { type: "toggle", id: "m1", done: true });
  client.failGet = new NetworkError();
  assert.deepEqual(await store.sync("shopping"), { ok: false, reason: "offline" });
  client.failGet = new FormatError();
  assert.deepEqual(await store.sync("shopping"), { ok: false, reason: "format" });
});

test("304 uses the cache: ETag sent, queue still replayed on the cached file", async () => {
  const { store, client } = setup();
  await store.sync("shopping");
  store.enqueue("shopping", { type: "toggle", id: "m1", done: true });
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
  store.enqueue("shopping", { type: "toggle", id: "gone", done: true });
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

test("commit messages of an item without a name say so", async () => {
  const path = ".data/todo.json";
  for (const [op, message] of [
    [{ type: "toggle", id: "t1", done: true }, "Tick (no name)"],
    [{ type: "rename", id: "t1", name: "call" }, "Rename (no name) to call"],
    [{ type: "delete", id: "t1" }, "Remove (no name) from todo"],
    [{ type: "deadline", id: "t1", deadline: "2026-12-30" }, "Set deadline of (no name) to 2026-12-30"],
    [{ type: "deadline", id: "t1", deadline: null }, "Remove deadline of (no name)"],
  ]) {
    const { store, client } = setup({ [path]: { list: "todo", items: [{ ...item("t1", undefined), deadline: "2026-12-29" }] } });
    await store.sync("todo");
    store.enqueue("todo", op);
    await store.sync("todo");
    assert.equal(client.puts.at(-1).message, message);
  }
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

test("quantity: it waits in the queue, shows at once, and the commit message matches the app", async () => {
  const { store, client, storage } = setup();
  await store.sync("shopping");
  store.enqueue("shopping", { type: "quantity", id: "m1", quantity: 3 });
  assert.deepEqual(JSON.parse(storage.getItem("lists.queue.shopping")), [{ type: "quantity", id: "m1", quantity: 3 }]);
  assert.equal(store.getView("shopping").file.items[0].quantity, 3);
  await store.sync("shopping");
  assert.equal(client.puts.at(-1).message, "Set quantity of milk to 3");
  store.enqueue("shopping", { type: "quantity", id: "m1", quantity: 1 });
  await store.sync("shopping");
  assert.equal(client.puts.at(-1).message, "Set quantity of milk to 1");
  assert.deepEqual(client.files.get(PATH).file.items[0], item("m1", "milk"));
});

test("quantity: a rename made elsewhere is kept; a removed item commits nothing", async () => {
  const { store, client } = setup();
  await store.sync("shopping");
  store.enqueue("shopping", { type: "quantity", id: "m1", quantity: 3 });
  client.external(PATH, (f) => { f.items[0].name = "oat milk"; });
  await store.sync("shopping");
  assert.deepEqual(client.files.get(PATH).file.items, [{ ...item("m1", "oat milk"), quantity: 3 }]);

  store.enqueue("shopping", { type: "quantity", id: "m1", quantity: 5 });
  client.external(PATH, (f) => { f.items = []; });
  const puts = client.puts.length;
  await store.sync("shopping");
  assert.equal(client.puts.length, puts);
  assert.equal(store.getView("shopping").queue.length, 0);
});

test("quantity: two changes wait, the last one stays", async () => {
  const { store, client } = setup();
  await store.sync("shopping");
  store.enqueue("shopping", { type: "quantity", id: "m1", quantity: 3 });
  store.enqueue("shopping", { type: "quantity", id: "m1", quantity: 5 });
  assert.equal(store.getView("shopping").queue.length, 2);
  await store.sync("shopping");
  assert.equal(client.files.get(PATH).file.items[0].quantity, 5);
  assert.equal(client.puts.at(-1).message, "Set quantity of milk to 3; Set quantity of milk to 5");
  assert.equal(store.getView("shopping").queue.length, 0);
});

test("forget: it waits in the queue, shows at once, and its commit message names reserved", async () => {
  const { store, client, storage } = setup({ [PATH]: { list: "shopping", items: [item("a", "eggs")], reserved: ["milk", "bread"] } });
  await store.sync("shopping");
  const op = store.enqueue("shopping", { type: "forget", name: " MILK " });
  assert.deepEqual(op, { type: "forget", name: " MILK " });
  assert.deepEqual(JSON.parse(storage.getItem("lists.queue.shopping")), [op]);
  assert.deepEqual(store.getView("shopping").file.reserved, ["bread"]);
  await store.sync("shopping");
  assert.deepEqual(client.commits, ["Remove MILK from reserved"]);
  assert.deepEqual(client.files.get(PATH).file, { list: "shopping", items: [item("a", "eggs")], reserved: ["bread"] });
  assert.equal(store.getView("shopping").queue.length, 0);
});

test("forget: the name was deleted meanwhile, nothing is committed", async () => {
  const { store, client } = setup({ [PATH]: { list: "shopping", items: [], reserved: ["milk", "bread"] } });
  await store.sync("shopping");
  store.enqueue("shopping", { type: "forget", name: "milk" });
  client.external(PATH, (f) => { f.reserved = ["bread"]; });
  assert.deepEqual(await store.sync("shopping"), { ok: true, refused: [], changed: false });
  assert.deepEqual(client.commits, []);
  assert.equal(store.getView("shopping").queue.length, 0);
});

test("Clear, put back and forget in one sync: the messages, and what is saved", async () => {
  const { store, client } = setup({ [PATH]: { list: "shopping", items: [item("a", "milk", true), item("b", "tea", true)] } });
  store.enqueue("shopping", { type: "clear" });
  store.enqueue("shopping", { type: "add", name: "milk" });
  store.enqueue("shopping", { type: "forget", name: "tea" });
  await store.sync("shopping");
  assert.deepEqual(client.commits, ["Clear 2 done items from shopping; Add milk to shopping; Remove tea from reserved"]);
  const saved = client.files.get(PATH).file;
  assert.deepEqual([names(saved), saved.reserved], [["milk"], ["milk"]]);
});

test("put back beside an item without a name: it is saved, and the damaged item is kept", async () => {
  const damaged = { id: "a", done: false };
  const { store, client } = setup({ [PATH]: { items: [damaged], reserved: ["milk"] } });
  await store.sync("shopping");
  store.enqueue("shopping", { type: "add", name: "milk" });
  assert.deepEqual(names(store.getView("shopping").file), ["milk", undefined]);
  assert.deepEqual(await store.sync("shopping"), { ok: true, refused: [], changed: true });
  assert.deepEqual(client.commits, ["Add milk to shopping"]);
  const saved = client.files.get(PATH).file;
  assert.deepEqual([names(saved), saved.items[1], saved.reserved], [["milk", undefined], damaged, ["milk"]]);
  assert.equal(store.getView("shopping").queue.length, 0);
});

test("a conflict with tick, Clear, forget and add in the queue: all replayed on the file the other save left", async () => {
  const { store, client } = setup({ [PATH]: {
    list: "shopping", items: [item("m", "milk"), item("b", "bread", true), item("e", "eggs")], reserved: ["tea", "jam"],
  } });
  await store.sync("shopping");
  store.enqueue("shopping", { type: "toggle", id: "m", done: true });
  store.enqueue("shopping", { type: "clear" });
  store.enqueue("shopping", { type: "forget", name: "tea" });
  store.enqueue("shopping", { type: "add", name: "milk" });
  // Meanwhile: rice is new, eggs are bought, bread is gone, and rum was reserved.
  client.beforePut = () => client.external(PATH, (f) => {
    f.items = [item("r", "rice"), item("m", "milk"), item("e", "eggs", true)];
    f.reserved = ["rum", "tea", "jam"];
  });
  const conflicts = [];
  const { putFile } = client;
  client.putFile = (...args) => putFile(...args).catch((e) => { conflicts.push(e.status); throw e; });

  assert.deepEqual(await store.sync("shopping"), { ok: true, refused: [], changed: true });
  assert.deepEqual(conflicts, [409]);
  assert.deepEqual(client.puts.map((p) => p.sha), ["s1", "s2"]);
  assert.deepEqual(client.puts[0].file.reserved, ["milk", "bread", "jam"], "the rejected save knew nothing of the other one");
  const saved = client.files.get(PATH).file;
  assert.deepEqual(saved.items.map((i) => [i.name, i.done]), [["milk", false], ["rice", false]]);
  assert.deepEqual(saved.reserved, ["milk", "eggs", "rum", "jam"]);
  assert.deepEqual(client.commits, ["Tick milk; Clear 2 done items from shopping; Remove tea from reserved; +1 more"]);
  assert.deepEqual(store.getView("shopping"), { file: saved, queue: [], refused: [] });
});

// ---- the fake client itself -----------------------------------------------------------------
const fileOf = (...items) => ({ [PATH]: { list: "shopping", items } });
const remoteItems = (client) => client.files.get(PATH).file.items;

test("fake client: a save whose answer is lost is stored, and the sender sees offline", async () => {
  const client = fakeClient(fileOf(item("m1", "milk")));
  client.loseAnswers = 1;
  await assert.rejects(client.putFile(PATH, { list: "shopping", items: [] }, "s1", "m"), (e) => e instanceof NetworkError && !e.status);
  assert.deepEqual([remoteItems(client).length, client.sha(PATH), client.commits], [0, "s2", ["m"]]);
  assert.deepEqual(await client.putFile(PATH, { list: "shopping", items: [] }, "s2", "m2"), { sha: "s3" });
});

test("fake client: one read returns an earlier version, the next one the current", async () => {
  const client = fakeClient(fileOf(item("m1", "milk")));
  client.external(PATH, (f) => { f.items = []; });
  client.oldReads.push("s1");
  const old = await client.getFile(PATH, '"e2"');
  assert.deepEqual([old.status, old.sha, old.etag, names(old.file)], [200, "s1", '"e1"', ["milk"]]);
  assert.equal((await client.getFile(PATH)).sha, "s2");
});

test("fake client: a restored version has its old sha, the save after it a new one", async () => {
  const client = fakeClient(fileOf(item("m1", "milk")));
  client.external(PATH, (f) => { f.items = []; });
  client.restore(PATH, "s1");
  assert.deepEqual([client.sha(PATH), names(client.files.get(PATH).file)], ["s1", ["milk"]]);
  assert.deepEqual(await client.putFile(PATH, { list: "shopping", items: [] }, "s1", "m"), { sha: "s3" });
});

// ---- a tick asks for a state ----------------------------------------------------------------
const tick = (id, done = true) => ({ type: "toggle", id, done });
const waiting = (store) => store.getView("shopping").queue.length;

test("tick: saved", async () => {
  const { store, client } = setup();
  store.enqueue("shopping", tick("m1"));
  await store.sync("shopping");
  assert.equal(remoteItems(client)[0].done, true);
  assert.deepEqual(client.commits, ["Tick milk"]);
});

test("tick: the answer of the save was lost, the same tick again commits nothing", async () => {
  const { store, client } = setup();
  store.enqueue("shopping", tick("m1"));
  client.loseAnswers = 1;
  assert.deepEqual(await store.sync("shopping"), { ok: false, reason: "offline" });
  assert.equal(waiting(store), 1);
  assert.deepEqual(await store.sync("shopping"), { ok: true, refused: [], changed: false });
  assert.equal(remoteItems(client)[0].done, true);
  assert.deepEqual(client.commits, ["Tick milk"]);
  assert.equal(waiting(store), 0);
});

for (const done of [true, false]) {
  test(`${done ? "tick" : "untick"}: the browser of another device did the same meanwhile, nothing is committed`, async () => {
    const { store, client } = setup(fileOf(item("m1", "milk", !done)));
    await store.sync("shopping");
    store.enqueue("shopping", tick("m1", done));
    client.external(PATH, (f) => { f.items[0].done = done; });
    await store.sync("shopping");
    assert.equal(remoteItems(client)[0].done, done);
    assert.deepEqual(client.commits, []);
    assert.equal(waiting(store), 0);
  });
}

test("tick: the item was removed meanwhile, nothing is committed", async () => {
  const { store, client } = setup();
  store.enqueue("shopping", tick("m1"));
  client.external(PATH, (f) => { f.items = []; });
  await store.sync("shopping");
  assert.deepEqual(client.commits, []);
  assert.equal(waiting(store), 0);
});

test("tick queued before the update has no state and still flips", async () => {
  const { store, client, storage } = setup(fileOf(item("m1", "milk", true)));
  storage.setItem("lists.queue.shopping", JSON.stringify([{ type: "toggle", id: "m1" }]));
  await store.sync("shopping");
  assert.equal(remoteItems(client)[0].done, false);
  assert.deepEqual(client.commits, ["Untick milk"]);
});

// ---- the same add again ---------------------------------------------------------------------
test("add: the answer of the save was lost, the same add again is not refused", async () => {
  const { store, client } = setup(fileOf(item("t1", "tea")));
  store.enqueue("shopping", { type: "add", name: "milk" });
  client.loseAnswers = 1;
  assert.deepEqual(await store.sync("shopping"), { ok: false, reason: "offline" });
  assert.deepEqual(await store.sync("shopping"), { ok: true, refused: [], changed: false });
  assert.deepEqual(names(client.files.get(PATH).file), ["milk", "tea"]);
  assert.deepEqual(client.commits, ["Add milk to shopping"]);
  assert.equal(waiting(store), 0);
});

test("add: the added item was ticked meanwhile and stays ticked", async () => {
  const { store, client } = setup(fileOf(item("t1", "tea")));
  store.enqueue("shopping", { type: "add", name: "milk" });
  client.loseAnswers = 1;
  await store.sync("shopping");
  client.external(PATH, (f) => { f.items[0].done = true; });
  assert.deepEqual(await store.sync("shopping"), { ok: true, refused: [], changed: false });
  assert.equal(remoteItems(client)[0].done, true);
  assert.equal(waiting(store), 0);
});

test("add: an item of the same name added by Claude is still refused", async () => {
  const { store, client } = setup();
  store.enqueue("shopping", { type: "add", name: "milk" });
  assert.deepEqual(await store.sync("shopping"), { ok: true, refused: ["Already on the list"], changed: false });
  assert.deepEqual(names(client.files.get(PATH).file), ["milk"]);
  assert.deepEqual(client.commits, []);
});

// ---- the own copy: an answer older than our own save ----------------------------------------
const NOW = "2026-12-21T08:00:00Z";
const cacheOf = (sha, ...replaced) => ({ file: { list: "shopping", items: [item("m1", "milk")] }, sha, etag: null, replaced });
const cacheIn = (storage) => JSON.parse(storage.getItem("lists.cache.shopping"));
const viewDone = (store) => store.getView("shopping").file.items.map((i) => i.done);

/** Ticks an item and saves it; returns the sha the save replaced. */
async function tickAndSave({ store, client }, id) {
  const before = client.sha(PATH);
  store.enqueue("shopping", tick(id));
  assert.equal((await store.sync("shopping")).changed, true);
  return before;
}

test("isOldRead: a version we replaced, up to exactly 60 seconds", () => {
  const cache = cacheOf("s2", { sha: "s1", at: NOW });
  assert.equal(isOldRead(cache, "s1", NOW), true);
  assert.equal(isOldRead(cache, "s1", "2026-12-21T08:01:00Z"), true);
  assert.equal(isOldRead(cache, "s1", "2026-12-21T08:01:01Z"), false);
});

test("isOldRead: not for a version we never replaced, nor for an entry from the future", () => {
  assert.equal(isOldRead(cacheOf("s2", { sha: "s1", at: NOW }), "s9", NOW), false);
  assert.equal(isOldRead(cacheOf("s2"), "s1", NOW), false);
  assert.equal(isOldRead(cacheOf("s2", { sha: "s1", at: NOW }), "s1", "2026-12-21T07:59:59Z"), false);
});

test("isOldRead: not for the cached version, even when it is also in the list", () => {
  // Tick, then untick: the first content is back, and with it its sha.
  const cache = cacheOf("s1", { sha: "s1", at: NOW }, { sha: "s2", at: "2026-12-21T08:00:01Z" });
  assert.equal(isOldRead(cache, "s1", "2026-12-21T08:00:02Z"), false);
  assert.equal(isOldRead(cache, "s2", "2026-12-21T08:00:02Z"), true);
});

test("old read: Clear after a tick", async () => {
  const s = setup(fileOf(item("m1", "milk"), item("t1", "tea")));
  s.client.oldReads.push(await tickAndSave(s, "m1"));
  s.store.enqueue("shopping", { type: "clear" });
  await s.store.sync("shopping");
  assert.deepEqual(names(s.client.files.get(PATH).file), ["tea"]);
});

test("old read: untick after a tick", async () => {
  const s = setup();
  s.client.oldReads.push(await tickAndSave(s, "m1"));
  s.store.enqueue("shopping", tick("m1", false));
  await s.store.sync("shopping");
  assert.equal(remoteItems(s.client)[0].done, false);
  assert.deepEqual(s.client.commits, ["Tick milk", "Untick milk"]);
});

test("old read: Clear after three quick saves, the read is older than all of them", async () => {
  const s = setup(fileOf(item("m1", "milk"), item("b1", "bread"), item("e1", "eggs"), item("t1", "tea")));
  const first = await tickAndSave(s, "m1");
  s.clock.pass(5);
  await tickAndSave(s, "b1");
  s.clock.pass(5);
  await tickAndSave(s, "e1");
  s.client.oldReads.push(first);
  s.store.enqueue("shopping", { type: "clear" });
  await s.store.sync("shopping");
  assert.deepEqual(names(s.client.files.get(PATH).file), ["tea"]);
});

test("old read: it comes after a read of the current version", async () => {
  const s = setup(fileOf(item("m1", "milk"), item("t1", "tea")));
  const first = await tickAndSave(s, "m1");
  await s.store.sync("shopping");
  s.client.oldReads.push(first);
  s.store.enqueue("shopping", { type: "clear" });
  await s.store.sync("shopping");
  assert.deepEqual(names(s.client.files.get(PATH).file), ["tea"]);
});

test("old read, nothing waits: the view keeps the tick, nothing is committed", async () => {
  const s = setup();
  s.client.oldReads.push(await tickAndSave(s, "m1"));
  await s.store.sync("shopping");
  assert.deepEqual(viewDone(s.store), [true]);
  assert.deepEqual(s.client.commits, ["Tick milk"]);
});

test("the version before our save was really restored: one conflict, then the add is saved on it", async () => {
  const s = setup();
  const first = await tickAndSave(s, "m1");
  s.client.restore(PATH, first);
  s.store.enqueue("shopping", { type: "add", name: "bread" });
  s.client.puts.length = 0;
  assert.equal((await s.store.sync("shopping")).ok, true);
  assert.equal(s.client.puts.length, 2, "one rejected, one accepted");
  assert.equal(s.client.puts[1].sha, first);
  assert.deepEqual(remoteItems(s.client).map((i) => [i.name, i.done]), [["bread", false], ["milk", false]]);
  assert.equal(waiting(s.store), 0);
});

test("the same version 61 seconds after our save is GitHub's version", async () => {
  const s = setup();
  s.client.oldReads.push(await tickAndSave(s, "m1"));
  s.clock.pass(61);
  await s.store.sync("shopping");
  assert.deepEqual(viewDone(s.store), [false]);
});

test("an old read keeps the cached file, sha and ETag", async () => {
  const s = setup();
  const first = await tickAndSave(s, "m1");
  const afterSave = cacheIn(s.storage);
  assert.equal(afterSave.etag, null);
  s.client.oldReads.push(first);
  await s.store.sync("shopping");
  assert.deepEqual(cacheIn(s.storage), afterSave);

  await s.store.sync("shopping"); // reads the current version
  const withEtag = cacheIn(s.storage);
  assert.equal(withEtag.etag, '"e2"');
  s.client.oldReads.push(first);
  await s.store.sync("shopping");
  assert.deepEqual(cacheIn(s.storage), withEtag);
});

test("the cached version read again is taken with its new ETag, even when it is also in the list", async () => {
  const s = setup();
  s.storage.setItem("lists.cache.shopping", JSON.stringify(cacheOf("s1", { sha: "s1", at: NOW })));
  await s.store.sync("shopping");
  assert.equal(cacheIn(s.storage).etag, '"e1"');
});

test("every save adds the version it replaced and its time; entries older than 60 seconds go", async () => {
  const s = setup(fileOf(item("m1", "milk"), item("t1", "tea"), item("b1", "bread")));
  const first = await tickAndSave(s, "m1");
  assert.deepEqual(cacheIn(s.storage).replaced, [{ sha: first, at: NOW }]);
  s.clock.pass(10);
  const second = await tickAndSave(s, "t1");
  assert.deepEqual(cacheIn(s.storage).replaced, [{ sha: first, at: NOW }, { sha: second, at: "2026-12-21T08:00:10Z" }]);
  s.clock.pass(60);
  const third = await tickAndSave(s, "b1");
  assert.deepEqual(cacheIn(s.storage).replaced, [{ sha: second, at: "2026-12-21T08:00:10Z" }, { sha: third, at: "2026-12-21T08:01:10Z" }]);
});

test("the time of an entry is taken after the save is answered", async () => {
  const s = setup();
  s.client.beforePut = () => s.clock.pass(7);
  await tickAndSave(s, "m1");
  assert.equal(cacheIn(s.storage).replaced[0].at, "2026-12-21T08:00:07Z");
});

test("after the clock moved back an old entry is ignored, and dropped by the next save", async () => {
  const s = setup(fileOf(item("m1", "milk"), item("t1", "tea")));
  const first = await tickAndSave(s, "m1");
  s.clock.pass(-3600);
  s.client.oldReads.push(first);
  await s.store.sync("shopping");
  assert.deepEqual(viewDone(s.store), [false, false]);
  await s.store.sync("shopping");
  const second = await tickAndSave(s, "t1");
  assert.deepEqual(cacheIn(s.storage).replaced, [{ sha: second, at: "2026-12-21T07:00:00Z" }]);
});

test("the list is kept after a new version, a not modified and a new file", async () => {
  const s = setup();
  const kept = [{ sha: await tickAndSave(s, "m1"), at: NOW }];
  s.client.external(PATH, (f) => f.items.push(item("c1", "claude item")));
  await s.store.sync("shopping");
  assert.equal(cacheIn(s.storage).sha, s.client.sha(PATH));
  assert.deepEqual(cacheIn(s.storage).replaced, kept, "200");

  await s.store.sync("shopping");
  assert.equal(s.client.gets.at(-1).etag, '"e3"');
  assert.deepEqual(cacheIn(s.storage).replaced, kept, "304");

  s.client.files.delete(PATH);
  await s.store.sync("shopping");
  assert.deepEqual(cacheIn(s.storage).file.items, []);
  assert.deepEqual(cacheIn(s.storage).replaced, kept, "404");
});

test("a retry after a conflict keeps the list and adds the version it really replaced", async () => {
  const s = setup();
  const first = await tickAndSave(s, "m1");
  s.store.enqueue("shopping", { type: "add", name: "bread" });
  let external;
  s.client.beforePut = () => { s.client.external(PATH, (f) => { f.items = []; }); external = s.client.sha(PATH); };
  await s.store.sync("shopping");
  assert.deepEqual(cacheIn(s.storage).replaced, [{ sha: first, at: NOW }, { sha: external, at: NOW }]);
});

test("a save whose answer is lost adds no entry", async () => {
  const s = setup();
  await s.store.sync("shopping");
  s.store.enqueue("shopping", tick("m1"));
  s.client.loseAnswers = 1;
  await s.store.sync("shopping");
  assert.deepEqual(cacheIn(s.storage).replaced, []);
});

test("a stored cache without a usable `replaced` list works, and the next save starts one", async () => {
  for (const replaced of [undefined, null, "x", [null, { sha: "s0", at: "no time" }]]) {
    const s = setup();
    s.storage.setItem("lists.cache.shopping", JSON.stringify({ ...cacheOf("s1"), etag: '"e1"', replaced }));
    assert.deepEqual(names(s.store.getView("shopping").file), ["milk"]);
    assert.equal((await s.store.sync("shopping")).ok, true);
    const first = await tickAndSave(s, "m1");
    assert.deepEqual(cacheIn(s.storage).replaced, [{ sha: first, at: NOW }]);
  }
});
