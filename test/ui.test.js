import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { render, buildRow, statusText, offlineText, createController, TEXT } from "../src/ui.js";
import { createStore } from "../src/store.js";
import { AuthError, NetworkError } from "../src/github.js";

// ---- tiny fake DOM: just enough for render/buildRow -----------------------------------------
class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attrs = {};
    this.className = "";
    this.hidden = false;
    this.disabled = false;
    this._text = "";
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    this._text = String(v);
    this.children = [];
  }
  appendChild(c) { this.children.push(c); return c; }
  replaceChildren(...cs) { this._text = ""; this.children = cs; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
}
const doc = { createElement: (t) => new FakeEl(t) };
const all = (el, out = []) => { out.push(el); el.children.forEach((c) => all(c, out)); return out; };

function panelEls() {
  const e = {};
  for (const k of ["hero", "input", "add", "status", "items", "empty", "emptyTitle", "emptyHint", "foot", "total", "clear"]) e[k] = new FakeEl("div");
  return e;
}
const item = (id, name, done = false) => ({ id, name, done, addedBy: "pc", addedAt: "2026-12-21T10:00:00Z", doneAt: null });
const view = (items, list = "shopping") => ({ file: { list, items }, queue: [], refused: [] });

// ---- rendering ------------------------------------------------------------------------------
test("an item named <script>alert(1)</script> renders as text, never as an element", () => {
  const evil = "<script>alert(1)</script>";
  const els = panelEls();
  render(doc, "shopping", els, view([item("a1", evil)]));
  const nodes = all(els.items);
  assert.equal(nodes.some((n) => n.tagName === "SCRIPT"), false);
  assert.equal(nodes.filter((n) => n.className === "name")[0].textContent, evil);
  assert.equal(els.items.children.length, 1);
});

test("the render and main sources never use an HTML-parsing API", () => {
  for (const f of ["../src/ui.js", "../src/app.js", "../src/main.js"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, f);
  }
});

test("hero and total line: some bought, all bought, to-do wording", () => {
  const els = panelEls();
  render(doc, "shopping", els, view([item("a", "milk"), item("b", "eggs", true)]));
  assert.equal(els.hero.textContent, "1 to buy");
  assert.equal(els.hero.className, "hero");
  assert.equal(els.total.textContent, "1 of 2 bought");
  assert.equal(els.clear.hidden, false);
  assert.equal(els.clear.getAttribute("aria-label"), "Clear 1 bought");

  render(doc, "shopping", els, view([item("a", "milk", true)]));
  assert.equal(els.hero.className, "hero all-done");
  assert.equal(els.total.textContent, "All 1 bought");

  render(doc, "todo", els, view([item("a", "call", false), item("b", "pay", true)], "todo"));
  assert.equal(els.hero.textContent, "1 to do");
  assert.equal(els.total.textContent, "1 of 2 done");
});

test("empty list: empty state texts, no total row, no Clear", () => {
  const els = panelEls();
  render(doc, "shopping", els, view([]));
  assert.equal(els.hero.textContent, "0 to buy");
  assert.equal(els.empty.hidden, false);
  assert.equal(els.emptyTitle.textContent, "Start your list");
  assert.equal(els.emptyHint.textContent, TEXT.emptyHint);
  assert.equal(els.foot.hidden, true);
  assert.equal(els.clear.hidden, true);
  assert.equal(els.items.children.length, 0);
});

test("a full list shows List full and disables the add box", () => {
  const els = panelEls();
  const items = Array.from({ length: 99 }, (_, i) => item(`i${i}`, `item ${i}`));
  render(doc, "shopping", els, view(items));
  assert.equal(els.total.textContent, "List full");
  assert.equal(els.input.disabled, true);
  assert.equal(els.add.disabled, true);
  assert.equal(els.add.getAttribute("aria-label"), "List full");
  render(doc, "shopping", els, view(items.slice(1)));
  assert.equal(els.input.disabled, false);
});

test("rows keep the store order (newest first) and carry ids and labels", () => {
  const els = panelEls();
  render(doc, "shopping", els, view([item("n", "new"), item("o", "old", true)]));
  const [r1, r2] = els.items.children;
  assert.equal(r1.getAttribute("data-id"), "n");
  assert.equal(r2.className, "row done");
  assert.equal(r1.children[0].getAttribute("aria-label"), "Not bought, item 1: new");
  assert.equal(r2.children[0].getAttribute("aria-pressed"), "true");
});

test("the item list is left alone while a row is being renamed", () => {
  const els = panelEls();
  render(doc, "shopping", els, view([item("a", "milk")]));
  const before = els.items.children[0];
  render(doc, "shopping", els, view([item("a", "milk"), item("b", "eggs")]), { editingId: "a" });
  assert.equal(els.items.children[0], before);
  assert.equal(els.items.children.length, 1);
  assert.equal(els.hero.textContent, "2 to buy");
});

test("the status line shows the refused message", () => {
  const els = panelEls();
  render(doc, "shopping", els, view([]), { status: "Already on the list" });
  assert.equal(els.status.textContent, "Already on the list");
});

test("buildRow of a hostile name does not create extra elements", () => {
  const li = buildRow(doc, "shopping", item("a", '"><img src=x onerror=alert(1)>'), 0);
  assert.equal(all(li).filter((n) => n.tagName === "IMG").length, 0);
});

// ---- status texts ---------------------------------------------------------------------------
test("statusText maps every sync problem to its text", () => {
  assert.equal(statusText({ reason: "auth" }), "Sign in to GitHub");
  assert.equal(statusText({ reason: "rate" }), "GitHub is busy, retrying later");
  assert.equal(statusText({ reason: "offline", queueLength: 3 }), "Offline, 3 changes waiting");
  assert.equal(statusText({ reason: "offline", queueLength: 1 }), "Offline, 1 change waiting");
  assert.equal(offlineText(0), "Offline");
  assert.equal(statusText({ reason: "format" }), "File format not recognised");
  assert.equal(statusText({ reason: "server" }), "GitHub is not answering, retrying later");
  assert.equal(statusText({ reason: "conflict" }), "Could not save, will retry");
  assert.equal(statusText({}), "");
  assert.equal(statusText({ refused: "Already on the list", reason: "auth" }), "Already on the list · Sign in to GitHub");
});

// ---- controller with a real store over fakes ------------------------------------------------
function memStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
}
function rig(clientBehaviour = {}) {
  const remote = { file: { list: "shopping", items: [] }, sha: "s0" };
  const calls = { get: 0, put: 0 };
  const client = {
    async getFile() {
      calls.get++;
      if (clientBehaviour.getError) throw clientBehaviour.getError;
      return { status: 200, file: structuredClone(remote.file), sha: remote.sha, etag: "e" };
    },
    async putFile(_p, file) {
      calls.put++;
      remote.file = structuredClone(file);
      remote.sha = `s${calls.put}`;
      return { sha: remote.sha };
    },
  };
  let n = 0;
  const store = createStore({ client, storage: memStorage(), now: () => "2026-12-21T10:00:00Z", newId: () => `id${++n}` });
  const changes = [];
  const controller = createController({ store, onChange: (l) => changes.push(l) });
  return { controller, store, remote, calls, changes };
}

test("an empty or blank add box sends nothing", () => {
  const { controller, store, calls, changes } = rig();
  assert.equal(controller.add("shopping", ""), null);
  assert.equal(controller.add("shopping", "   \n "), null);
  assert.equal(store.getView("shopping").queue.length, 0);
  assert.equal(calls.get + calls.put, 0);
  assert.equal(changes.length, 0);
});

test("add enqueues, redraws at once, then syncs and saves", async () => {
  const { controller, store, remote, changes } = rig();
  const p = controller.add("shopping", "  milk ");
  assert.equal(store.getView("shopping").file.items[0].name, "milk"); // visible before the network answers
  assert.deepEqual(changes, ["shopping"]);
  await p;
  assert.equal(remote.file.items[0].name, "milk");
  assert.equal(store.getView("shopping").queue.length, 0);
  assert.equal(controller.snapshot("shopping").status, "");
});

test("tick, rename, delete and clear go through the store", async () => {
  const { controller, remote } = rig();
  await controller.add("shopping", "milk");
  await controller.add("shopping", "eggs");
  const [eggs, milk] = remote.file.items;
  await controller.toggle("shopping", milk.id);
  assert.equal(remote.file.items.find((i) => i.id === milk.id).done, true);
  await controller.rename("shopping", eggs.id, "free-range eggs");
  assert.equal(remote.file.items.find((i) => i.id === eggs.id).name, "free-range eggs");
  await controller.clear("shopping");
  assert.deepEqual(remote.file.items.map((i) => i.name), ["free-range eggs"]);
  await controller.remove("shopping", eggs.id);
  assert.equal(remote.file.items.length, 0);
});

test("a duplicate add is refused and the message shows in the status line", async () => {
  const { controller, remote } = rig();
  await controller.add("shopping", "milk");
  const p = controller.add("shopping", "MILK ");
  assert.equal(controller.snapshot("shopping").status, "Already on the list"); // before the sync answer
  await p;
  assert.equal(controller.snapshot("shopping").status, "Already on the list");
  assert.equal(remote.file.items.length, 1);
  await controller.add("shopping", "bread"); // next action clears the notice
  assert.equal(controller.snapshot("shopping").status, "");
});

test("rename with an empty or unchanged name only leaves edit mode", async () => {
  const { controller, calls, remote, changes } = rig();
  await controller.add("shopping", "milk");
  const id = remote.file.items[0].id;
  const puts = calls.put;
  controller.setEditing("shopping", id);
  assert.equal(controller.rename("shopping", id, "  "), null);
  assert.equal(controller.rename("shopping", id, "milk"), null);
  assert.equal(controller.snapshot("shopping").editingId, null);
  assert.equal(calls.put, puts);
  assert.ok(changes.length > 0);
});

test("auth problem: status text, queue and cached list stay, onAuth fires", async () => {
  const remote = { file: { list: "shopping", items: [] } };
  let authed = 0;
  const client = {
    async getFile() { throw new AuthError(401); },
    async putFile() { throw new AuthError(401); },
  };
  const store = createStore({ client, storage: memStorage(), now: () => "2026-12-21T10:00:00Z", newId: () => "x1" });
  const controller = createController({ store, onChange: () => {}, onAuth: () => authed++ });
  await controller.add("shopping", "milk");
  const snap = controller.snapshot("shopping");
  assert.equal(snap.status, "Sign in to GitHub");
  assert.equal(snap.view.file.items[0].name, "milk");
  assert.equal(snap.view.queue.length, 1);
  assert.equal(authed, 1);
  assert.ok(remote);
});

test("offline: 'Offline, N changes waiting' counts the queue", async () => {
  const { controller } = rig({ getError: new NetworkError() });
  await controller.add("shopping", "milk");
  await controller.add("shopping", "eggs");
  assert.equal(controller.snapshot("shopping").status, "Offline, 2 changes waiting");
});

test("two quick actions never run two syncs at once", async () => {
  const { controller, remote, store } = rig();
  const a = controller.add("shopping", "milk");
  const b = controller.add("shopping", "eggs");
  await Promise.all([a, b]);
  assert.deepEqual(remote.file.items.map((i) => i.name).sort(), ["eggs", "milk"]);
  assert.equal(store.getView("shopping").queue.length, 0);
});
