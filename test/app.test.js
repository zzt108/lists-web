import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startApp, versionText, TOKEN_KEY } from "../src/app.js";
import { AuthError } from "../src/github.js";
import { makeDoc } from "./fake-dom.js";

process.env.TZ = "Europe/Budapest"; // the version line shows local time

// ---- fake page: the elements startApp looks up, a window and a GitHub client -----------------
const IDS = ["token-section", "token-input", "token-message", "token-save", "forget-token", "version"];
const ROLES = ["hero", "input", "add", "status", "items", "empty", "empty-title", "empty-hint", "foot", "total", "clear"];
const milk = { id: "a", name: "milk", done: false, addedBy: "pc", addedAt: "2026-12-21T10:00:00Z", doneAt: null };

/** Lets every waiting promise of a sync finish. */
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

/** @param {{ token?: string|null, refuse?: string[], without?: string[], stored?: object, env?: object }} [options] */
async function start({ token = "good", refuse = [], without = [], stored = {}, env = {} } = {}) {
  const doc = makeDoc();
  const ids = Object.fromEntries(IDS.filter((id) => !without.includes(id)).map((id) => [id, doc.createElement("div")]));
  ids["token-section"].hidden = true;
  const panels = Object.fromEntries(["shopping", "todo"].map((list) => {
    const parts = Object.fromEntries(ROLES.map((role) => [role, doc.createElement("div")]));
    return [list, { parts, querySelector: (s) => parts[s.match(/"(.*)"/)[1]] }];
  }));
  const tabs = ["shopping", "todo"].map((name) => {
    const tab = doc.createElement("button");
    tab.setAttribute("role", "tab");
    tab.setAttribute("data-tab", name);
    return tab;
  });
  Object.assign(doc, {
    body: doc.createElement("body"),
    visibilityState: "visible",
    getElementById: (id) => ids[id] ?? null,
    querySelector: (s) => panels[s.match(/"(.*)"/)[1]],
    querySelectorAll: () => tabs,
  });

  const win = { listeners: {}, timers: [] };
  win.addEventListener = (type, fn) => { win.listeners[type] = fn; };
  win.setInterval = (fn, ms) => { win.timers.push({ fn, ms }); };

  const map = new Map([...(token ? [[TOKEN_KEY, token]] : []), ...Object.entries(stored)]);
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
  const reads = [];
  const saves = [];
  const makeClient = ({ token: used }) => ({
    async getFile(path) {
      reads.push(`${used} ${path}`);
      if (refuse.includes(used)) throw new AuthError(401);
      const list = path.includes("shopping") ? "shopping" : "todo";
      return { status: 200, file: { list, items: list === "shopping" ? [milk] : [] }, sha: "s0", etag: null };
    },
    async putFile(path, _file, _sha, message) { saves.push(`${used} ${path}: ${message}`); return { sha: "s1" }; },
  });
  startApp({ document: doc, window: win, storage, makeClient: (t) => makeClient({ token: t }), now: () => "2026-12-21T10:00:00Z", newId: () => "x", ...env });
  await settle();
  const shown = () => panels.shopping.parts.items.children.length;
  const status = () => panels.shopping.parts.status.textContent;
  /** Reads since the last call. */
  const newReads = async () => { await settle(); return reads.splice(0); };
  return { doc, win, ids, panels, tabs, storage, saves, shown, status, newReads };
}
const READ_BOTH = ["good .data/shopping.json", "good .data/todo.json"];

// ---- wiring of the page ----------------------------------------------------------------------
test("an item added on the page is saved to GitHub", async () => {
  const p = await start();
  assert.deepEqual(p.saves, []);
  p.panels.shopping.parts.input.value = "bread";
  p.panels.shopping.parts.add.click();
  await settle();
  assert.deepEqual(p.saves, ["good .data/shopping.json: Add bread to shopping"]);
  assert.equal(p.status(), "");
});

test("every list is synced inside the lock that keeps two browser tabs apart", async () => {
  const locks = [];
  const p = await start({ env: { lock: (name, fn) => { locks.push(name); return fn(); } } });
  assert.deepEqual(locks, ["shopping", "todo"]);
  assert.deepEqual(await p.newReads(), READ_BOTH);
});

test("a click on a tab shows its list", async () => {
  const p = await start();
  p.tabs[1].click();
  assert.equal(p.doc.body.getAttribute("data-tab"), "todo");
});

test("the stored items show before GitHub answers", async () => {
  const cache = { file: { list: "shopping", items: [milk] }, sha: "s0", etag: null };
  const p = await start({
    stored: { "lists.cache.shopping": JSON.stringify(cache) },
    env: { makeClient: () => ({ getFile: () => new Promise(() => {}) }) },
  });
  assert.equal(p.shown(), 1);
});

// ---- token -----------------------------------------------------------------------------------
test("with a token both lists are read at the start and the token box stays hidden", async () => {
  const p = await start();
  assert.deepEqual(await p.newReads(), READ_BOTH);
  assert.equal(p.ids["token-section"].hidden, true);
  assert.equal(p.shown(), 1);
});

test("without a token the token box shows with the focus and nothing is sent", async () => {
  const p = await start({ token: null });
  assert.equal(p.ids["token-section"].hidden, false);
  assert.equal(p.doc.activeElement, p.ids["token-input"]);
  assert.equal(p.ids["token-message"].textContent, "");
  assert.deepEqual(await p.newReads(), []);
  assert.equal(p.status(), "Sign in to GitHub");
});

test("Save with an empty box asks for the token and stores nothing", async () => {
  const p = await start({ token: null });
  p.ids["token-input"].value = "   ";
  p.ids["token-save"].click();
  assert.equal(p.ids["token-message"].textContent, "Paste your token first.");
  assert.equal(p.ids["token-section"].hidden, false);
  assert.equal(p.storage.getItem(TOKEN_KEY), null);
  assert.deepEqual(await p.newReads(), []);
});

for (const [how, save] of [
  ["Save", (p) => p.ids["token-save"].click()],
  ["Enter", (p) => p.ids["token-input"].fire("keydown", { key: "Enter" })],
]) {
  test(`${how} stores the trimmed token, empties and hides the box and reads the lists`, async () => {
    const p = await start({ token: null });
    p.ids["token-input"].value = " good ";
    p.ids["token-input"].fire("keydown", { key: "a" });
    assert.equal(p.storage.getItem(TOKEN_KEY), null);
    save(p);
    assert.equal(p.storage.getItem(TOKEN_KEY), "good");
    assert.equal(p.ids["token-input"].value, "");
    assert.equal(p.ids["token-section"].hidden, true);
    assert.deepEqual(await p.newReads(), READ_BOTH);
    assert.equal(p.status(), "");
  });
}

test("Forget token removes it, asks for a new one and keeps the items on the page", async () => {
  const p = await start();
  await p.newReads();
  p.ids["forget-token"].click();
  assert.deepEqual(await p.newReads(), []);
  assert.equal(p.storage.getItem(TOKEN_KEY), null);
  assert.equal(p.ids["token-section"].hidden, false);
  assert.equal(p.doc.activeElement, p.ids["token-input"]);
  assert.equal(p.ids["token-message"].textContent, "");
  assert.equal(p.status(), "Sign in to GitHub");
  assert.equal(p.shown(), 1);
});

test("Forget token with the token box already open empties it and gives it the focus", async () => {
  const p = await start({ token: "bad", refuse: ["bad"] });
  p.ids["token-input"].value = "half a tok";
  p.doc.activeElement = p.ids["forget-token"]; // the browser moves the focus to the clicked button
  p.ids["forget-token"].click();
  assert.equal(p.ids["token-section"].hidden, false);
  assert.equal(p.ids["token-input"].value, "");
  assert.equal(p.doc.activeElement, p.ids["token-input"]);
  assert.equal(p.ids["token-message"].textContent, "");
});

test("a token GitHub refuses opens the token box with the reason", async () => {
  const p = await start({ token: "bad", refuse: ["bad"] });
  assert.equal(p.ids["token-section"].hidden, false);
  assert.equal(p.ids["token-message"].textContent, "GitHub did not accept the token.");
});

// ---- refresh ---------------------------------------------------------------------------------
test("the timer reads the lists every 30 s, but only while the page is visible", async () => {
  const p = await start();
  await p.newReads();
  assert.deepEqual(p.win.timers.map((t) => t.ms), [30_000]);
  p.win.timers[0].fn();
  assert.deepEqual(await p.newReads(), READ_BOTH);
  p.doc.visibilityState = "hidden";
  p.win.timers[0].fn();
  assert.deepEqual(await p.newReads(), []);
});

test("focus and becoming visible together read the lists once; hiding reads nothing", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const p = await start();
  await p.newReads();
  t.mock.timers.setTime(1_005_000);
  p.doc.fire("visibilitychange");
  p.win.listeners.focus();
  assert.deepEqual(await p.newReads(), READ_BOTH);
  t.mock.timers.setTime(1_010_000);
  p.win.listeners.focus();
  assert.deepEqual(await p.newReads(), READ_BOTH);
  t.mock.timers.setTime(1_015_000);
  p.doc.visibilityState = "hidden";
  p.doc.fire("visibilitychange");
  assert.deepEqual(await p.newReads(), []);
});

test("coming back online reads the lists at once, even right after another read", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const p = await start();
  await p.newReads();
  p.win.listeners.focus();
  assert.deepEqual(await p.newReads(), []);
  p.win.listeners.online();
  assert.deepEqual(await p.newReads(), READ_BOTH);
});

// ---- version ---------------------------------------------------------------------------------
const COMMIT = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const info = { pr: 2, commit: COMMIT, builtAt: "2026-12-22T13:05:00+00:00" };
const VERSION = "Version pr2-a1b2c3d built 2026-12-22 14:05";

test("the version line has the PR number, the short commit and the local publish time", () => {
  assert.equal(versionText(info), VERSION);
  assert.equal(versionText({ ...info, builtAt: "2026-07-01T22:30:00+00:00" }), "Version pr2-a1b2c3d built 2026-07-02 00:30");
});

test("without a filled in commit or time the version is dev", () => {
  for (const bad of [
    null,
    { ...info, commit: "" },
    { ...info, commit: "{{ site.github.build_revision }}" },
    { ...info, builtAt: "" },
    { ...info, builtAt: "{{ site.time | date_to_xmlschema }}" },
  ]) assert.equal(versionText(bad), "Version dev", JSON.stringify(bad));
});

test("src/version.js is a valid module once GitHub Pages has filled it in", async () => {
  const source = readFileSync(new URL("../src/version.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.ok(source.startsWith("---\n---\n"), "Jekyll fills in only files that start with two --- lines");
  const filled = source.slice("---\n---\n".length)
    .replace("{{ site.github.build_revision }}", COMMIT)
    .replace("{{ site.time | date_to_xmlschema }}", info.builtAt);
  assert.doesNotMatch(filled, /\{\{|\{%/);
  const module = await import(`data:text/javascript,${encodeURIComponent(filled)}`);
  assert.equal(Number.isInteger(module.pr), true);
  assert.equal(versionText({ ...module, pr: 2 }), VERSION);
});

test("the real page has the footer element and loads src/version.js", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  assert.match(read("index.html"), /<p id="version"/);
  assert.match(read("src/main.js"), /^\s*loadVersion: \(\) => import\("\.\/version\.js"\)/m);
});

test("the developer page has the same body as the real page", () => {
  const body = (path) => {
    const html = readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
    assert.ok(html.includes("<body>"), path);
    return html.slice(html.indexOf("<body>"));
  };
  assert.equal(body("test/manual/fake.html"), body("index.html"));
});

test("the footer shows the version; a failed or missing load shows dev and the lists still work", async () => {
  const good = await start({ env: { loadVersion: async () => info } });
  assert.equal(good.ids.version.textContent, VERSION);
  const failed = await start({ env: { loadVersion: async () => { throw new SyntaxError("---"); } } });
  assert.equal(failed.ids.version.textContent, "Version dev");
  assert.equal(failed.shown(), 1);
  const missing = await start();
  assert.equal(missing.ids.version.textContent, "Version dev");
});

test("a page without a version element, or a load that never answers, does not stop the lists", async () => {
  const p = await start({ without: ["version"], env: { loadVersion: async () => info } });
  assert.equal(p.shown(), 1);
  const slow = await start({ env: { loadVersion: () => new Promise(() => {}) } });
  assert.equal(slow.shown(), 1);
});
