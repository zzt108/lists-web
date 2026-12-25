import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { render, buildRow, bindPanel, bindTabs, findPanelElements, statusText, offlineText, createController, TEXT, CLICK_DELAY_MS } from "../src/ui.js";
import { createStore } from "../src/store.js";
import { AuthError, NetworkError } from "../src/github.js";
import { makeDoc, all } from "./fake-dom.js";

const doc = makeDoc();

/** The elements of one panel; only Shopping has the Reserved section. */
function panelEls(d = doc, withReserved = false) {
  const e = { reserved: null, reservedHead: null, reservedTitle: null, reservedItems: null };
  for (const k of ["hero", "input", "add", "status", "items", "empty", "emptyTitle", "emptyHint", "foot", "total", "clear"]) e[k] = d.createElement("div");
  if (withReserved) {
    e.reserved = d.createElement("details");
    e.reservedHead = e.reserved.appendChild(d.createElement("summary"));
    e.reservedTitle = e.reservedHead.appendChild(d.createElement("span"));
    e.reservedItems = e.reserved.appendChild(d.createElement("ul"));
  }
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

test("hero and button: some bought, all bought, to-do wording; no counter", () => {
  const els = panelEls();
  render(doc, "shopping", els, view([item("a", "milk"), item("b", "eggs", true)]));
  assert.equal(els.hero.textContent, "1 to buy");
  assert.equal(els.hero.className, "hero");
  assert.equal(els.total.textContent, "");
  assert.equal(els.clear.hidden, false);
  assert.equal(els.clear.getAttribute("aria-label"), "Put away 1 bought to Reserved");

  render(doc, "shopping", els, view([item("a", "milk", true)]));
  assert.equal(els.hero.className, "hero all-done");
  assert.equal(els.total.textContent, "");

  render(doc, "todo", els, view([item("a", "call", false), item("b", "pay", true)], "todo"));
  assert.equal(els.hero.textContent, "1 to do");
  assert.equal(els.total.textContent, "");
  assert.equal(els.clear.getAttribute("aria-label"), "Clear 1 done");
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

test("the line under the list is hidden when it has neither a text nor a button", () => {
  const els = panelEls();
  render(doc, "shopping", els, view([item("a", "milk")]));
  assert.equal(els.foot.hidden, true);
  render(doc, "shopping", els, view([item("a", "milk", true)]));
  assert.equal(els.foot.hidden, false);
  render(doc, "shopping", els, view(Array.from({ length: 99 }, (_, i) => item(`i${i}`, `item ${i}`))));
  assert.equal(els.foot.hidden, false);
  assert.equal(els.clear.hidden, true);
});

test("the button says Put away on Shopping and Clear on To-do", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const labels = [...html.matchAll(/data-role="clear">([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(labels, ["Put away", "Clear"]);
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

test("a done item goes to the end and comes back when it is unticked, on both lists; the labels follow", () => {
  for (const list of ["shopping", "todo"]) {
    const els = panelEls();
    const ids = () => els.items.children.map((r) => r.getAttribute("data-id"));
    render(doc, list, els, view([item("a", "milk", true), item("b", "eggs"), item("c", "bread")], list));
    assert.deepEqual(ids(), ["b", "c", "a"]);
    assert.match(els.items.children[2].children[0].getAttribute("aria-label"), /, item 3: milk$/);
    render(doc, list, els, view([item("a", "milk"), item("b", "eggs"), item("c", "bread")], list));
    assert.deepEqual(ids(), ["a", "b", "c"]);
  }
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
  assert.equal(statusText({ reason: "auth", queueLength: 1 }), "Sign in to GitHub, 1 change waiting");
  assert.equal(statusText({ reason: "auth", queueLength: 2 }), "Sign in to GitHub, 2 changes waiting");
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
  await controller.toggle("shopping", milk.id, true);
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
  assert.equal(snap.status, "Sign in to GitHub, 1 change waiting");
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

// ---- deadlines on rows ----------------------------------------------------------------------
const todoItem = (id, name, deadline) => ({ ...item(id, name), ...(deadline === undefined ? {} : { deadline }) });
const action = (row, name) => row.children.find((c) => c.getAttribute("data-action") === name);
const byClass = (el, cls) => all(el).filter((n) => n.className === cls);

test("a to-do row shows the due text, has it in its label and gets a calendar button beside Rename", () => {
  const li = buildRow(doc, "todo", todoItem("a", "call", "2026-12-30"), 2);
  assert.equal(byClass(li, "due")[0].textContent, "Due 2026-12-30");
  assert.equal(li.children[0].getAttribute("aria-label"), "Not done, item 3: call, due 2026-12-30");
  assert.deepEqual(li.children.slice(1).map((c) => c.getAttribute("data-action")), ["deadline", "edit", "delete"]);
  assert.equal(action(li, "deadline").getAttribute("aria-label"), "Change deadline, item 3");
  assert.equal(all(action(li, "deadline")).filter((n) => n.tagName === "PATH").length, 1);
});

test("a to-do without a deadline has no due text and offers to set one", () => {
  for (const value of [null, undefined]) {
    const li = buildRow(doc, "todo", todoItem("a", "call", value), 2);
    assert.equal(byClass(li, "due").length, 0);
    assert.equal(li.children[0].getAttribute("aria-label"), "Not done, item 3: call");
    assert.equal(action(li, "deadline").getAttribute("aria-label"), "Set deadline, item 3");
  }
});

test("a Shopping row has no due text and no calendar button, even with a deadline field", () => {
  const li = buildRow(doc, "shopping", todoItem("a", "milk", "2026-12-30"), 0);
  assert.equal(byClass(li, "due").length, 0);
  assert.equal(action(li, "deadline"), undefined);
  assert.equal(li.children[0].getAttribute("aria-label"), "Not bought, item 1: milk");
});

test("an unreadable deadline is never drawn", () => {
  for (const value of ["next friday", "2026-02-30", "<img src=x>"]) {
    const li = buildRow(doc, "todo", todoItem("a", "call", value), 0);
    assert.equal(byClass(li, "due").length, 0);
    assert.doesNotMatch(all(li).map((n) => n.textContent + JSON.stringify(n.attrs)).join(), /friday|02-30|<img/);
  }
});

// ---- quantity on rows -----------------------------------------------------------------------
const counted = (id, name, quantity, done = false) => ({ ...item(id, name, done), quantity });

test("a Shopping row shows the quantity in front of the name and says the pieces at the end of its label", () => {
  const li = buildRow(doc, "shopping", counted("a", "milk", 3), 2);
  assert.equal(byClass(li, "name")[0].textContent, "3× milk");
  assert.equal(li.children[0].getAttribute("aria-label"), "Not bought, item 3: milk, 3 pieces");
  const bought = buildRow(doc, "shopping", counted("a", "milk", 2, true), 2);
  assert.equal(byClass(bought, "name")[0].textContent, "2× milk");
  assert.equal(bought.children[0].getAttribute("aria-label"), "Bought, item 3: milk, 2 pieces");
});

test("one piece, an unreadable quantity and a to-do show and say only the name", () => {
  for (const value of [undefined, 1, 0, 100, 2.5, "3", {}, [3]]) {
    const li = buildRow(doc, "shopping", counted("a", "milk", value), 0);
    assert.equal(byClass(li, "name")[0].textContent, "milk");
    assert.equal(li.children[0].getAttribute("aria-label"), "Not bought, item 1: milk");
  }
  const todo = buildRow(doc, "todo", counted("a", "call", 3), 0);
  assert.equal(byClass(todo, "name")[0].textContent, "call");
  assert.equal(todo.children[0].getAttribute("aria-label"), "Not done, item 1: call");
});

test("the ± button is only on open Shopping rows, before Rename", () => {
  const actions = (li) => li.children.map((c) => c.getAttribute("data-action"));
  const open = buildRow(doc, "shopping", item("a", "milk"), 2);
  assert.deepEqual(actions(open), ["toggle", "quantity", "edit", "delete"]);
  assert.equal(action(open, "quantity").textContent, "±");
  assert.equal(action(open, "quantity").getAttribute("aria-label"), "Change quantity, item 3");
  assert.deepEqual(actions(buildRow(doc, "shopping", counted("a", "milk", 3, true), 0)), ["toggle", "edit", "delete"]);
  assert.deepEqual(actions(buildRow(doc, "todo", item("a", "call"), 0)), ["toggle", "deadline", "edit", "delete"]);
});

test("a row without a name shows no count and no \"undefined\"", () => {
  for (const [list, name] of [["shopping", undefined], ["shopping", null], ["todo", undefined]]) {
    const li = buildRow(doc, list, counted("a", name, 3), 0);
    assert.equal(byClass(li, "name")[0].textContent, "");
    assert.match(li.children[0].getAttribute("aria-label"), /: no name$/);
  }
  for (const name of ["", "  "]) {
    const li = buildRow(doc, "shopping", counted("a", name, 3), 0);
    assert.equal(byClass(li, "name")[0].textContent, name);
    assert.doesNotMatch(li.children[0].getAttribute("aria-label"), /pieces/);
  }
});

test("the rename box holds only the name, and a rename keeps the quantity", async () => {
  const p = await boundPanel({ list: "shopping", items: [counted("a", "milk", 3)] });
  action(p.row("a"), "edit").click();
  const input = p.row("a").children[0];
  assert.equal(input.value, "milk");
  input.value = "oat milk";
  input.fire("keydown", { key: "Enter" });
  await p.settle();
  assert.deepEqual(p.remote.file.items, [counted("a", "oat milk", 3)]);
  assert.equal(byClass(p.row("a"), "name")[0].textContent, "3× oat milk");
});

// ---- deadline editor (bound panel, real controller and store) -------------------------------
const panel = (...items) => boundPanel({ list: "todo", items });
async function boundPanel(file) {
  const { list } = file;
  const d = makeDoc();
  const els = panelEls(d, list === "shopping");
  const byRole = {
    "empty-title": els.emptyTitle, "empty-hint": els.emptyHint,
    "reserved-head": els.reservedHead, "reserved-title": els.reservedTitle, "reserved-items": els.reservedItems,
  };
  const root = { querySelector: (s) => { const role = s.match(/"(.*)"/)[1]; return byRole[role] ?? els[role]; } };
  const remote = { file, sha: "s0" };
  const messages = [];
  const client = {
    async getFile() { return { status: 200, file: structuredClone(remote.file), sha: remote.sha, etag: "e" }; },
    async putFile(_p, file, _sha, message) { remote.file = structuredClone(file); messages.push(message); remote.sha = `s${messages.length}`; return { sha: remote.sha }; },
  };
  let n = 0;
  const store = createStore({ client, storage: memStorage(), now: () => "2026-12-21T10:00:00Z", newId: () => `id${++n}` });
  let redraw = () => {};
  const controller = createController({ store, onChange: () => redraw(), lists: [list] });
  redraw = bindPanel(d, list, root, controller);
  await controller.sync(list);
  const row = (id) => els.items.children.find((c) => c.getAttribute("data-id") === id);
  const open = (id) => { action(row(id), "deadline").click(); return editor(id); };
  const editor = (id) => {
    const nodes = all(row(id));
    return {
      input: nodes.find((e) => e.className === "date-input"),
      button: (text) => nodes.find((e) => e.className === "edit-btn" && e.textContent === text),
    };
  };
  const type = (input, value) => { input.value = value; input.fire("input"); };
  const settle = () => controller.sync(list);
  const queue = () => store.getView(list).queue;
  return { d, els, remote, messages, controller, row, open, type, settle, queue };
}

test("the editor shows the stored date, limits the range and offers No deadline only for a value", async () => {
  const p = await panel(todoItem("a", "call", "2026-12-30"), todoItem("b", "pay", null));
  const a = p.open("a");
  assert.deepEqual([a.input.type, a.input.value, a.input.min, a.input.max], ["date", "2026-12-30", "1900-01-01", "2100-12-31"]);
  assert.equal(p.d.activeElement, a.input);
  assert.ok(a.button("No deadline"));
  const b = p.open("b");
  assert.equal(b.input.value, "");
  assert.equal(b.button("No deadline"), undefined);
});

test("opening an editor closes the open one and works on the redrawn row", async () => {
  const p = await panel(todoItem("a", "call", null), todoItem("b", "pay", null));
  p.open("a");
  const b = p.open("b");
  assert.ok(action(p.row("a"), "deadline"), "first row is back");
  assert.equal(p.controller.snapshot("todo").editingId, "b");
  assert.equal(p.d.activeElement, b.input);
  action(p.row("a"), "edit").click(); // rename closes the deadline editor
  assert.equal(p.row("a").children[0].className, "edit-input");
  assert.ok(action(p.row("b"), "deadline"));
  p.open("b"); // and the other way round
  assert.ok(action(p.row("a"), "edit"));
});

test("the editor and a typed date survive a background refresh", async () => {
  const p = await panel(todoItem("a", "call", null));
  const { input } = p.open("a");
  p.type(input, "2027-01-02");
  await p.settle();
  assert.equal(all(p.row("a")).includes(input), true);
  assert.equal(input.value, "2027-01-02");
  assert.equal(p.d.activeElement, input);
});

test("any other change in the panel closes the editor", async () => {
  const p = await panel(todoItem("a", "call", null), todoItem("b", "pay", null));
  p.open("a");
  await p.controller.toggle("todo", "b", true);
  assert.equal(p.controller.snapshot("todo").editingId, null);
  assert.ok(action(p.row("a"), "deadline"));
  p.open("a");
  await p.controller.add("todo", "post");
  assert.ok(action(p.row("a"), "deadline"));
});

test("an action while renaming closes the rename editor and renames nothing", async () => {
  const p = await panel(todoItem("a", "call", null));
  action(p.row("a"), "edit").click();
  p.row("a").children[0].value = "half typed";
  await p.controller.add("todo", "post");
  assert.equal(p.row("a").children[0].className, "row-main");
  assert.equal(p.remote.file.items.find((i) => i.id === "a").name, "call");
});

test("Save is disabled without a valid date; Enter then does nothing", async () => {
  const p = await panel(todoItem("a", "call", null));
  const e = p.open("a");
  assert.equal(e.button("Save").disabled, true);
  for (const bad of ["", "1899-12-31", "2101-01-01", "0002-12-30", "2026-02-30"]) {
    p.type(e.input, bad);
    assert.equal(e.button("Save").disabled, true, bad);
    e.input.fire("keydown", { key: "Enter" });
    assert.equal(p.controller.snapshot("todo").editingId, "a");
  }
  for (const good of ["1900-01-01", "2100-12-31"]) {
    p.type(e.input, good);
    assert.equal(e.button("Save").disabled, false, good);
  }
  assert.equal(p.queue().length, 0);
});

test("Enter saves, the row shows the date and the focus returns to the calendar button", async () => {
  const p = await panel(todoItem("a", "call", null));
  const e = p.open("a");
  p.type(e.input, "2026-12-30");
  assert.equal(e.input.fire("keydown", { key: "Enter" }).defaultPrevented, true);
  assert.equal(p.d.activeElement, action(p.row("a"), "deadline"));
  await p.settle();
  assert.deepEqual(p.messages, ["Set deadline of call to 2026-12-30"]);
  assert.equal(byClass(p.row("a"), "due")[0].textContent, "Due 2026-12-30");
  const button = p.d.activeElement;
  p.remote.file.items.push(todoItem("b", "pay", null));
  await p.settle();
  assert.notEqual(action(p.row("a"), "deadline"), button, "the rows are new");
  assert.equal(p.d.activeElement, action(p.row("a"), "deadline"), "kept across a redraw");
});

test("an unchanged date cannot be saved: Save is disabled and Enter does nothing", async () => {
  const p = await panel(todoItem("a", "call", "2026-12-30"));
  const e = p.open("a");
  assert.equal(e.button("Save").disabled, true);
  e.input.fire("keydown", { key: "Enter" });
  assert.equal(p.controller.snapshot("todo").editingId, "a");
  p.type(e.input, "2026-12-31");
  assert.equal(e.button("Save").disabled, false);
  p.type(e.input, "2026-12-30");
  assert.equal(e.button("Save").disabled, true);
  assert.equal(p.queue().length, 0);
});

test("a held Enter neither saves in the editor it opened nor opens it again after a save", async () => {
  const p = await panel(todoItem("a", "call", null));
  const e = p.open("a");
  p.type(e.input, "2026-12-30");
  e.input.fire("keydown", { key: "Enter", repeat: true });
  assert.equal(p.controller.snapshot("todo").editingId, "a");
  e.input.fire("keydown", { key: "Enter" });
  const calendar = action(p.row("a"), "deadline");
  assert.equal(p.d.activeElement, calendar);
  assert.equal(calendar.fire("keydown", { key: "Enter", repeat: true }).defaultPrevented, true);
  assert.equal(calendar.fire("keydown", { key: "Enter" }).defaultPrevented, false);
});

test("No deadline removes a date and also an unreadable value", async () => {
  for (const value of ["2026-12-30", "next friday"]) {
    const p = await panel(todoItem("a", "call", value));
    const e = p.open("a");
    if (value === "next friday") assert.equal(e.input.value, "");
    e.button("No deadline").click();
    await p.settle();
    assert.equal(p.remote.file.items[0].deadline, null);
    assert.deepEqual(p.messages, ["Remove deadline of call"]);
  }
});

test("Cancel and Escape close without a change and give the focus back", async () => {
  const p = await panel(todoItem("a", "call", null));
  for (const close of [(e) => e.button("Cancel").click(), (e) => e.input.fire("keydown", { key: "Escape" }),
    (e) => e.button("Save").fire("keydown", { key: "Escape" })]) {
    const e = p.open("a");
    p.type(e.input, "2026-12-30");
    close(e);
    assert.equal(p.controller.snapshot("todo").editingId, null);
    assert.equal(p.d.activeElement, action(p.row("a"), "deadline"));
  }
  assert.equal(p.queue().length, 0);
});

test("an open deadline editor has the number the row had on the screen", async () => {
  const p = await panel({ ...todoItem("a", "call", null), done: true }, todoItem("b", "pay", null));
  assert.equal(p.open("a").input.getAttribute("aria-label"), "Deadline, item 2: call");
  assert.equal(p.open("b").input.getAttribute("aria-label"), "Deadline, item 1: pay");
});

// ---- quantity editor (bound panel) ----------------------------------------------------------
/** A Shopping panel; `edit` presses ± and returns the parts of the open editor. */
async function shoppingPanel(...items) {
  const p = await boundPanel({ list: "shopping", items });
  const parts = (id) => {
    const nodes = all(p.row(id));
    const labelled = (label) => nodes.find((n) => n.getAttribute("aria-label") === label);
    const texted = (text) => nodes.find((n) => n.className === "edit-btn" && n.textContent === text);
    return {
      box: nodes.find((n) => n.className === "quantity-edit"), number: nodes.find((n) => n.className === "count"),
      minus: labelled("One less"), plus: labelled("One more"), save: texted("Save"), cancel: texted("Cancel"),
    };
  };
  const plusMinus = (id) => action(p.row(id), "quantity");
  return { ...p, parts, plusMinus, edit: (id) => { plusMinus(id).click(); return parts(id); }, editing: () => p.controller.snapshot("shopping").editingId };
}
const press = (button, times) => { for (let i = 0; i < times; i++) button.click(); };
/** One click of the mouse with everything the browser sends for it; `detail` is its number in a quick series. */
const mouse = (p, el, detail) => {
  const down = el.fire("mousedown", { detail });
  p.d.fire("mouseup");
  el.fire("click", { detail });
  if (detail === 2) el.fire("dblclick", { detail });
  return down;
};

test("± opens the editor with the count shown, the focus on plus, and Save disabled", async () => {
  const p = await shoppingPanel(counted("b", "eggs", 2, true), counted("a", "milk", 3), counted("c", "bread", "3"));
  const e = p.edit("a");
  assert.equal(e.number.textContent, "3");
  assert.equal(e.number.getAttribute("aria-live"), "polite");
  assert.equal(e.box.getAttribute("aria-label"), "Quantity, item 1: milk", "the number the row had on the screen");
  assert.equal(p.d.activeElement, e.plus);
  assert.equal(e.save.disabled, true);
  assert.equal(p.edit("c").number.textContent, "1", "an unreadable value is one piece");
  assert.ok(p.plusMinus("a"), "opening one closes the other");
  action(p.row("a"), "edit").click();
  assert.equal(p.row("a").children[0].className, "edit-input");
  assert.ok(p.plusMinus("c"), "and so does a rename");
});

test("the quantity editor of an item without a name does not say \"undefined\"", async () => {
  const p = await shoppingPanel(item("a", undefined));
  assert.equal(p.edit("a").box.getAttribute("aria-label"), "Quantity, item 1: no name");
});

test("minus stops at 1 and plus at 99; the button there stays focusable", async () => {
  for (const [start, name, other, limit] of [[2, "minus", "plus", "1"], [98, "plus", "minus", "99"]]) {
    const p = await shoppingPanel(counted("a", "milk", start));
    const e = p.edit("a");
    assert.deepEqual([e[name].getAttribute("aria-disabled"), e[other].getAttribute("aria-disabled")], ["false", "false"]);
    e[name].focus();
    press(e[name], 3);
    assert.equal(e.number.textContent, limit);
    assert.equal(e[name].getAttribute("aria-disabled"), "true");
    assert.equal(e[name].disabled, false);
    assert.equal(p.d.activeElement, e[name]);
    e[other].click();
    assert.equal(e.number.textContent, String(start));
    assert.equal(e[name].getAttribute("aria-disabled"), "false");
  }
});

test("quick clicks on plus and minus all count", async () => {
  const p = await shoppingPanel(item("a", "milk"));
  mouse(p, p.plusMinus("a"), 1);
  const e = p.parts("a");
  for (const detail of [1, 2, 3, 4, 5]) mouse(p, e.plus, detail);
  assert.equal(e.number.textContent, "6");
  for (const detail of [1, 2, 3]) mouse(p, e.minus, detail);
  assert.equal(e.number.textContent, "3");
  assert.equal(p.editing(), "a");
});

test("Save queues one operation, the row shows the count and the focus returns to ±", async () => {
  const p = await shoppingPanel(item("a", "milk"));
  let e = p.edit("a");
  press(e.plus, 2);
  mouse(p, e.save, 1);
  assert.deepEqual(p.queue(), [{ type: "quantity", id: "a", quantity: 3 }]);
  assert.equal(byClass(p.row("a"), "name")[0].textContent, "3× milk");
  assert.equal(p.d.activeElement, p.plusMinus("a"));
  await p.settle();
  e = p.edit("a");
  press(e.minus, 2);
  e.save.click();
  await p.settle();
  assert.deepEqual(p.remote.file.items, [item("a", "milk")], "one piece has no field");
  assert.deepEqual(p.messages, ["Set quantity of milk to 3", "Set quantity of milk to 1"]);
});

test("Save is active only when the number differs from the one at opening", async () => {
  const p = await shoppingPanel(counted("a", "milk", 3));
  const e = p.edit("a");
  e.plus.click();
  assert.equal(e.save.disabled, false);
  e.minus.click();
  assert.equal(e.save.disabled, true);
  e.save.click();
  assert.equal(p.editing(), "a");
  assert.equal(p.queue().length, 0);
});

test("a sync while the editor is open keeps it, and an untouched number does not become a change", async () => {
  const p = await shoppingPanel(counted("a", "milk", 3));
  const e = p.edit("a");
  p.remote.file.items[0].quantity = 5;
  await p.settle();
  assert.equal(all(p.row("a")).includes(e.plus), true);
  assert.equal(p.d.activeElement, e.plus);
  assert.deepEqual([e.number.textContent, e.save.disabled], ["3", true]);
  e.plus.click();
  await p.settle();
  assert.equal(e.number.textContent, "4");
  e.plus.click();
  e.cancel.click();
  assert.equal(p.editing(), null);
  assert.equal(p.queue().length, 0);
  const again = p.edit("a");
  assert.equal(again.number.textContent, "5");
  again.minus.click();
  again.save.click();
  await p.settle();
  assert.deepEqual(p.messages, ["Set quantity of milk to 4"]);
});

test("a picked number that a sync has brought meanwhile is still queued, so it wins over a newer one", async () => {
  const p = await shoppingPanel(counted("a", "milk", 3));
  const e = p.edit("a");
  p.remote.file.items[0].quantity = 5;
  await p.settle();
  e.plus.click();
  e.plus.click();
  p.remote.file.items[0].quantity = 7; // not seen here yet
  e.save.click();
  assert.equal(p.queue().length, 1);
  await p.settle();
  assert.equal(p.remote.file.items[0].quantity, 5);
  assert.deepEqual(p.messages, ["Set quantity of milk to 5"]);
});

test("Cancel, and Escape on every button, close without a change and give the focus back to ±", async () => {
  const p = await shoppingPanel(item("a", "milk"));
  const escape = (name) => (e) => e[name].fire("keydown", { key: "Escape" });
  for (const close of [(e) => e.cancel.click(), (e) => mouse(p, e.cancel, 1), ...["minus", "plus", "save", "cancel"].map(escape)]) {
    const e = p.edit("a");
    e.plus.click();
    close(e);
    assert.equal(p.editing(), null);
    assert.equal(p.d.activeElement, p.plusMinus("a"));
    assert.equal(byClass(p.row("a"), "name")[0].textContent, "milk");
  }
  assert.equal(p.queue().length, 0);
});

test("a held Enter does nothing on the editor's buttons and does not open the editor again", async () => {
  const p = await shoppingPanel(item("a", "milk"));
  const prevented = (el, repeat) => el.fire("keydown", { key: "Enter", repeat }).defaultPrevented;
  for (const last of ["save", "cancel"]) {
    const e = p.edit("a");
    e.plus.click();
    for (const name of ["minus", "plus", "save", "cancel"]) {
      assert.equal(prevented(e[name], true), true, name);
      assert.equal(prevented(e[name], false), false, name);
    }
    e[last].click();
    assert.equal(p.d.activeElement, p.plusMinus("a"));
    assert.equal(prevented(p.plusMinus("a"), true), true);
    assert.equal(prevented(p.plusMinus("a"), false), false);
    await p.settle();
  }
});

test("the focus on ± survives new rows", async () => {
  const p = await shoppingPanel(item("a", "milk"));
  p.edit("a").cancel.click();
  const before = p.d.activeElement;
  p.remote.file.items.unshift(item("b", "eggs"));
  await p.settle();
  assert.notEqual(p.plusMinus("a"), before, "the rows are new");
  assert.equal(p.d.activeElement, p.plusMinus("a"));
  p.remote.file.items[1].done = true;
  await p.settle();
  assert.equal(p.d.activeElement, p.els.input, "a bought row has no ±");
});

test("another change of the list closes the quantity editor without saving", async () => {
  const p = await shoppingPanel(item("a", "milk"), item("b", "eggs"));
  p.edit("a").plus.click();
  await p.controller.toggle("shopping", "b", true);
  assert.equal(p.editing(), null);
  assert.ok(p.plusMinus("a"));
  assert.deepEqual(p.messages, ["Tick eggs"]);
});

test("the item is ticked while the editor is open: Save still works, the focus goes to the add box", async () => {
  for (const name of ["save", "cancel"]) {
    const p = await shoppingPanel(item("a", "milk"));
    const e = p.edit("a");
    e.plus.click();
    p.remote.file.items[0].done = true;
    await p.settle();
    assert.equal(p.editing(), "a");
    e[name].click();
    assert.equal(p.d.activeElement, p.els.input);
    await p.settle();
    assert.deepEqual(p.messages, name === "save" ? ["Set quantity of milk to 2"] : []);
    assert.equal(p.remote.file.items[0].done, true);
  }
});

test("the item is gone while the editor is open: it stays, Save changes nothing, the focus goes to the add box", async () => {
  for (const name of ["save", "cancel"]) {
    const p = await shoppingPanel(item("a", "milk"), item("b", "eggs"));
    const e = p.edit("a");
    e.plus.click();
    p.remote.file.items.shift();
    await p.settle();
    assert.equal(all(p.row("a")).includes(e.save), true);
    e[name].click();
    assert.equal(p.row("a"), undefined);
    assert.equal(p.d.activeElement, p.els.input);
    assert.equal(p.queue().length, 0);
    assert.deepEqual(p.messages, []);
  }
});

test("a held Enter that closed the editor does not add the text left in the add box", async () => {
  const p = await shoppingPanel(item("a", "milk"));
  p.els.input.value = "half typed";
  assert.equal(p.els.input.fire("keydown", { key: "Enter", repeat: true }).defaultPrevented, true);
  assert.equal(p.els.input.value, "half typed");
  assert.equal(p.queue().length, 0);
});

test("± within the double-click delay runs the waiting tick first; a row bought by it opens no editor", async (t) => {
  const p = await shoppingPanel(item("a", "milk"), item("b", "eggs"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").click();
  p.plusMinus("a").focus();
  p.plusMinus("a").click();
  assert.equal(p.editing(), null);
  assert.equal(p.row("a").className, "row done");
  assert.equal(p.d.activeElement, p.els.input);
  action(p.row("b"), "toggle").click();
  action(p.row("a"), "toggle").click();
  const e = p.edit("b"); // ticked by its own waiting click
  assert.equal(e.box, undefined);
  t.mock.timers.tick(CLICK_DELAY_MS * 2);
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.done), [false, true]);
  action(p.row("b"), "toggle").click();
  const open = p.edit("a"); // the tick of another row: the editor stays open
  t.mock.timers.tick(CLICK_DELAY_MS * 2);
  assert.equal(p.editing(), "a");
  assert.equal(p.d.activeElement, open.plus);
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.done), [false, false]);
});

test("the second click of a double-click on ± does nothing in the editor, wherever it lands", async () => {
  for (const name of ["minus", "plus", "save", "cancel", "number", "box"]) {
    const p = await shoppingPanel(counted("a", "milk", 3));
    mouse(p, p.plusMinus("a"), 1);
    const e = p.parts("a");
    assert.equal(mouse(p, e[name], 2).defaultPrevented, true, "the focus stays on plus");
    assert.equal(p.editing(), "a", name);
    assert.equal(e.number.textContent, "3", name);
    mouse(p, e.plus, 1);
    assert.equal(e.number.textContent, "4", "a new click counts");
  }
});

test("the second click of a double-click on Save or Cancel does nothing, wherever it lands", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const name of ["save", "cancel"]) {
    for (const under of ["toggle", "quantity", "edit", "delete"]) {
      const p = await shoppingPanel(item("a", "milk"));
      mouse(p, p.plusMinus("a"), 1);
      const e = p.parts("a");
      mouse(p, e.plus, 1);
      mouse(p, e[name], 1);
      assert.equal(mouse(p, action(p.row("a"), under), 2).defaultPrevented, true);
      t.mock.timers.tick(CLICK_DELAY_MS * 2);
      assert.equal(p.editing(), null, `${name}, ${under}`);
      assert.equal(p.d.activeElement, p.plusMinus("a"));
      await p.settle();
      assert.deepEqual(p.remote.file.items, [name === "save" ? counted("a", "milk", 2) : item("a", "milk")]);
      mouse(p, p.plusMinus("a"), 1);
      assert.equal(p.editing(), "a", "a new click works");
    }
  }
});

test("the controller queues nothing for an unchanged quantity", async () => {
  const p = await shoppingPanel(counted("a", "milk", 3), item("b", "eggs"));
  assert.equal(p.controller.setQuantity("shopping", "a", 3, 3), null);
  assert.equal(p.controller.setQuantity("shopping", "b", 1, 1), null);
  assert.equal(p.controller.setQuantity("shopping", "gone", 3, 1), null);
  assert.equal(p.queue().length, 0);
});

// ---- a redraw never swallows a click --------------------------------------------------------
const settled = () => new Promise((r) => setTimeout(r, 5));

test("a refresh without a change keeps the rows", async () => {
  const p = await panel(todoItem("a", "call", null));
  const before = p.row("a");
  await p.settle();
  assert.equal(p.row("a"), before);
});

test("new rows wait for the end of a mouse press, so the click still counts", async () => {
  const p = await panel(todoItem("a", "call", null));
  const del = action(p.row("a"), "delete");
  del.fire("mousedown");
  p.remote.file.items.push(todoItem("b", "pay", null));
  await p.settle();
  assert.equal(p.row("b"), undefined, "held back");
  assert.equal(p.els.hero.textContent, "2 to do", "the rest of the panel is up to date");
  p.d.fire("mouseup");
  assert.ok(all(p.els.items).includes(del), "still there when the browser looks for the click");
  del.click();
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.id), ["b"]);
  assert.ok(p.row("b"));
});

test("a press that ends without a click still draws the held rows", async () => {
  const p = await panel(todoItem("a", "call", null));
  p.row("a").fire("mousedown");
  p.remote.file.items.push(todoItem("b", "pay", null));
  await p.settle();
  p.d.fire("mouseup");
  await settled();
  assert.ok(p.row("b"));
});

test("with a rename open, the first click on another row works", async () => {
  for (const name of ["deadline", "edit", "delete"]) {
    const p = await panel(todoItem("a", "call", null), todoItem("b", "pay", null));
    action(p.row("a"), "edit").click();
    const button = action(p.row("b"), name);
    button.fire("mousedown");
    p.d.activeElement = button; // the browser moves the focus: blur closes the rename
    p.row("a").children[0].fire("blur");
    p.d.fire("mouseup");
    assert.ok(all(p.els.items).includes(button), name);
    button.click();
    assert.ok(action(p.row("a"), "edit"), "the renamed row is back");
    if (name === "delete") assert.equal(p.row("b"), undefined);
    else assert.equal(p.controller.snapshot("todo").editingId, "b");
    await p.settle();
  }
});

test("a right mouse press does not hold back new rows", async () => {
  const p = await panel(todoItem("a", "call", null));
  p.row("a").fire("mousedown", { button: 2 });
  p.remote.file.items.push(todoItem("b", "pay", null));
  await p.settle();
  assert.ok(p.row("b"));
});

test("a mouse click on Save, No deadline or Cancel gives the focus back to the calendar button", async () => {
  for (const text of ["Save", "No deadline", "Cancel"]) {
    const p = await panel(todoItem("a", "call", "2026-12-30"));
    const e = p.open("a");
    p.type(e.input, "2026-12-31");
    const button = e.button(text);
    button.fire("mousedown");
    p.d.fire("mouseup");
    button.click();
    assert.ok(action(p.row("a"), "deadline"), text);
    assert.equal(p.d.activeElement, action(p.row("a"), "deadline"), text);
    await p.settle();
  }
});

// ---- mouse and keyboard on a bound panel ----------------------------------------------------
test("a click ticks the row after the double-click delay", async (t) => {
  const p = await panel(todoItem("a", "call", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").click();
  t.mock.timers.tick(CLICK_DELAY_MS - 1);
  assert.equal(p.queue().length, 0);
  t.mock.timers.tick(1);
  assert.equal(p.row("a").className, "row done");
  await p.settle();
  assert.equal(p.remote.file.items[0].done, true);
});

test("clicks on two rows within the delay tick both", async (t) => {
  const p = await panel(todoItem("a", "call", null), todoItem("b", "pay", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").click();
  action(p.row("b"), "toggle").click();
  t.mock.timers.tick(CLICK_DELAY_MS);
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.done), [true, true]);
});

test("a click asks for the opposite of what its row shows, for a done row too", async (t) => {
  const p = await panel(todoItem("a", "call", null), { ...todoItem("b", "pay", null), done: true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").click();
  action(p.row("b"), "toggle").click();
  t.mock.timers.tick(CLICK_DELAY_MS);
  assert.deepEqual(p.queue(), [{ type: "toggle", id: "a", done: true }, { type: "toggle", id: "b", done: false }]);
  await p.settle();
  assert.deepEqual(p.messages, ["Tick call", "Untick pay"]);
});

test("a waiting click keeps the state of the row it was made on, also when the rows are redrawn meanwhile", async (t) => {
  const p = await panel(todoItem("a", "call", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").click();
  p.remote.file.items[0].done = true; // ticked on the phone
  await p.settle();
  assert.equal(p.row("a").className, "row done", "redrawn");
  t.mock.timers.tick(CLICK_DELAY_MS);
  assert.deepEqual(p.queue(), [{ type: "toggle", id: "a", done: true }]);
  await p.settle();
  assert.equal(p.remote.file.items[0].done, true);
  assert.deepEqual(p.messages, []);
});

test("rows held back during the press are redrawn by the click, which still means the row the user saw", async (t) => {
  const p = await panel(todoItem("a", "call", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const main = action(p.row("a"), "toggle");
  main.fire("mousedown");
  p.remote.file.items[0].done = true;
  await p.settle();
  assert.equal(p.row("a").className, "row", "held back");
  p.d.fire("mouseup");
  main.click();
  assert.equal(p.row("a").className, "row done", "redrawn by the click");
  t.mock.timers.tick(CLICK_DELAY_MS);
  assert.deepEqual(p.queue(), [{ type: "toggle", id: "a", done: true }]);
});

test("an editor opened within the delay sends the state of the clicked row, also after a redraw", async (t) => {
  const p = await panel(todoItem("a", "call", null), todoItem("b", "pay", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").click();
  p.remote.file.items[0].done = true;
  await p.settle();
  p.open("b");
  assert.deepEqual(p.queue(), [{ type: "toggle", id: "a", done: true }]);
  assert.equal(p.controller.snapshot("todo").editingId, "b");
  await p.settle();
  assert.equal(p.remote.file.items[0].done, true);
});

test("a click on Clear removes the done items and keeps the others", async () => {
  const p = await panel({ ...todoItem("a", "call", null), done: true }, todoItem("b", "pay", null));
  p.els.clear.click();
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.id), ["b"]);
  assert.deepEqual(p.messages, ["Clear 1 done item from todo"]);
});

test("Clear within the double-click delay sends the waiting ticks first and clears those items too", async (t) => {
  const p = await panel({ ...todoItem("a", "call", null), done: true }, todoItem("b", "pay", null), todoItem("c", "write", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("b"), "toggle").click();
  p.els.clear.click();
  t.mock.timers.tick(CLICK_DELAY_MS * 2); // a late second toggle would show up in the queue
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.id), ["c"]);
  assert.equal(p.queue().length, 0);
});

test("Clear within the double-click delay keeps a row that was unticked a moment ago", async (t) => {
  const p = await panel({ ...todoItem("a", "call", null), done: true }, { ...todoItem("b", "pay", null), done: true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").click();
  p.els.clear.click();
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => [i.id, i.done]), [["a", false]]);
});

test("Add within the double-click delay sends the waiting ticks first, so the same name is unticked and not refused", async (t) => {
  const p = await panel(todoItem("a", "call", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").click();
  p.els.input.value = "call";
  p.els.add.click();
  assert.equal(p.controller.snapshot("todo").status, "");
  t.mock.timers.tick(CLICK_DELAY_MS * 2);
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => [i.id, i.done]), [["a", false]]);
});

for (const [name, leave] of [
  ["leaving the page", (d) => d.defaultView.fire("pagehide")],
  ["hiding the page", (d) => { d.visibilityState = "hidden"; d.fire("visibilitychange"); }],
]) {
  test(`${name} within the double-click delay queues the waiting tick once`, async (t) => {
    const p = await panel(todoItem("a", "call", null));
    t.mock.timers.enable({ apis: ["setTimeout"] });
    action(p.row("a"), "toggle").click();
    leave(p.d);
    const tick = [{ type: "toggle", id: "a", done: true }];
    assert.deepEqual(p.queue(), tick, "at once: no timer runs after the page is gone");
    t.mock.timers.tick(CLICK_DELAY_MS * 2);
    assert.deepEqual(p.queue(), tick);
  });
}

test("showing the page again does not cut the double-click delay short", async (t) => {
  const p = await panel(todoItem("a", "call", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").click();
  p.d.fire("visibilitychange");
  assert.equal(p.queue().length, 0);
});

test("a double-click renames and does not tick", async (t) => {
  const p = await panel(todoItem("a", "call", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const main = action(p.row("a"), "toggle");
  main.fire("click", { detail: 1 });
  main.fire("click", { detail: 2 });
  main.fire("dblclick", { detail: 2 });
  t.mock.timers.tick(CLICK_DELAY_MS * 2);
  const input = p.row("a").children[0];
  assert.equal(input.className, "edit-input");
  assert.equal(input.value, "call");
  assert.equal(p.d.activeElement, input);
  assert.equal(p.queue().length, 0);
});

test("the second click of a slow double-click does nothing to the row that slid under the mouse", async (t) => {
  const p = await panel(todoItem("a", "call", null), todoItem("b", "pay", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").fire("click", { detail: 1 });
  t.mock.timers.tick(CLICK_DELAY_MS);
  assert.equal(p.row("a").className, "row done", "ticked and moved to the end");
  const next = action(p.row("b"), "toggle");
  next.fire("click", { detail: 2 });
  next.fire("dblclick", { detail: 2 });
  t.mock.timers.tick(CLICK_DELAY_MS * 2);
  assert.notEqual(p.row("b").children[0].className, "edit-input");
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => [i.id, i.done]), [["a", true], ["b", false]]);
  const again = action(p.row("b"), "toggle");
  again.fire("click", { detail: 1 });
  again.fire("click", { detail: 2 });
  again.fire("dblclick", { detail: 2 });
  assert.equal(p.row("b").children[0].className, "edit-input", "a new double-click renames it");
});

test("the second click of a double-click on × does not delete the row that slid under the mouse", async () => {
  const p = await panel(todoItem("a", "call", null), todoItem("b", "pay", null), todoItem("c", "write", null));
  action(p.row("a"), "delete").fire("click", { detail: 1 });
  action(p.row("b"), "delete").fire("click", { detail: 2 });
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.id), ["b", "c"]);
  action(p.row("b"), "delete").fire("click", { detail: 1 });
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.id), ["c"], "a new click deletes it");
  action(p.row("c"), "delete").fire("click", { detail: 0 });
  await p.settle();
  assert.deepEqual(p.remote.file.items, [], "the keyboard too");
});

test("the second click of a double-click on the last × does not press Clear, which slid under the mouse", async () => {
  const done = (id, name) => ({ ...todoItem(id, name, null), done: true });
  const p = await panel(todoItem("a", "call", null), done("b", "pay"), done("c", "write"));
  action(p.row("c"), "delete").fire("click", { detail: 1 });
  p.els.clear.fire("click", { detail: 2 });
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.id), ["a", "b"]);
  assert.deepEqual(p.messages, ["Remove write from todo"]);
  p.els.clear.fire("click", { detail: 1 });
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.id), ["a"], "a new click clears");
});

test("Clear works from the keyboard: its click has the detail 0", async () => {
  const p = await panel({ ...todoItem("a", "call", null), done: true }, todoItem("b", "pay", null));
  p.els.clear.fire("click", { detail: 0 });
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.id), ["b"]);
});

test("an editor opened within the double-click delay runs the waiting ticks first and stays open", async (t) => {
  const p = await panel(todoItem("a", "call", null), todoItem("b", "pay", null));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  action(p.row("a"), "toggle").click();
  action(p.row("b"), "toggle").click();
  const { input } = p.open("a");
  assert.equal(p.controller.snapshot("todo").editingId, "a");
  assert.equal(p.d.activeElement, input);
  t.mock.timers.tick(CLICK_DELAY_MS * 2);
  assert.equal(p.controller.snapshot("todo").editingId, "a");
  assert.equal(p.row("a").children[0].className, "deadline-edit");
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.done), [true, true]);
  assert.deepEqual(p.messages, ["Tick call", "Tick pay"]);
  assert.equal(p.queue().length, 0);
  assert.equal(p.controller.snapshot("todo").editingId, "a");
  p.open("b"); // the ticks have run already: a second editor must not run them again
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.done), [true, true]);
});

test("an unexpected sync exception shows the general error until the next good sync", async () => {
  const behaviour = { getError: new TypeError("boom") };
  const { controller } = rig(behaviour);
  await controller.sync("shopping");
  assert.equal(controller.snapshot("shopping").status, TEXT.error);
  behaviour.getError = null;
  await controller.sync("shopping");
  assert.equal(controller.snapshot("shopping").status, "");
});

// ---- tabs of the narrow layout ---------------------------------------------------------------
function tabRig() {
  const d = makeDoc();
  d.body = d.createElement("body");
  d.body.setAttribute("data-tab", "shopping");
  const [shopping, todo] = ["shopping", "todo"].map((name) => {
    const el = d.createElement("button");
    el.setAttribute("role", "tab");
    el.setAttribute("data-tab", name);
    return el;
  });
  d.querySelectorAll = () => [d.body, shopping, todo]; // the body has data-tab too, but is no tab
  bindTabs(d);
  const selected = () => ({
    body: d.body.getAttribute("data-tab"),
    aria: [shopping, todo].map((t) => t.getAttribute("aria-selected")),
    tabindex: [shopping, todo].map((t) => t.getAttribute("tabindex")),
  });
  return { d, shopping, todo, selected };
}
const SHOPPING_ON = { body: "shopping", aria: ["true", "false"], tabindex: ["0", "-1"] };
const TODO_ON = { body: "todo", aria: ["false", "true"], tabindex: ["-1", "0"] };

test("a click on a tab selects it", () => {
  const r = tabRig();
  r.todo.click();
  assert.deepEqual(r.selected(), TODO_ON);
  r.shopping.click();
  assert.deepEqual(r.selected(), SHOPPING_ON);
});

test("the arrow keys select and focus the next tab and wrap around; other keys do nothing", () => {
  const r = tabRig();
  r.shopping.fire("keydown", { key: "ArrowRight" });
  assert.deepEqual(r.selected(), TODO_ON);
  assert.equal(r.d.activeElement, r.todo);
  r.todo.fire("keydown", { key: "ArrowRight" });
  assert.deepEqual(r.selected(), SHOPPING_ON);
  r.shopping.fire("keydown", { key: "ArrowLeft" });
  assert.deepEqual(r.selected(), TODO_ON);
  r.todo.fire("keydown", { key: "ArrowLeft" });
  assert.deepEqual(r.selected(), SHOPPING_ON);
  assert.equal(r.d.activeElement, r.shopping);
  r.shopping.fire("keydown", { key: "Home" });
  assert.deepEqual(r.selected(), SHOPPING_ON);
});

test("Add and Enter add the text and empty the box", async () => {
  const p = await panel();
  p.els.input.value = "call";
  p.els.add.click();
  assert.equal(p.els.input.value, "");
  p.els.input.value = "pay";
  assert.equal(p.els.input.fire("keydown", { key: "Enter" }).defaultPrevented, true);
  assert.equal(p.els.input.value, "");
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => i.name), ["pay", "call"]);
});

test("the add box keeps its text on another key and on the Enter of an input method", async () => {
  const p = await panel();
  p.els.input.value = "call";
  p.els.input.fire("keydown", { key: "a" });
  p.els.input.fire("keydown", { key: "Enter", isComposing: true });
  assert.equal(p.els.input.value, "call");
  assert.equal(p.queue().length, 0);
});

test("an item without a name: an empty rename box, and no word \"undefined\" for a screen reader", async () => {
  for (const name of [undefined, null]) {
    const p = await panel(todoItem("a", name, null));
    assert.equal(p.row("a").children[0].getAttribute("aria-label"), "Not done, item 1: no name");
    action(p.row("a"), "deadline").click();
    assert.equal(all(p.row("a")).find((n) => n.className === "date-input").getAttribute("aria-label"), "Deadline, item 1: no name");
    p.controller.cancelEdit("todo");
    action(p.row("a"), "edit").click();
    const input = p.row("a").children[0];
    assert.equal(input.value, "");
    input.fire("keydown", { key: "Enter" });
    assert.equal(p.queue().length, 0, "nothing to save");
    assert.ok(action(p.row("a"), "edit"), "the editor is closed");
    action(p.row("a"), "edit").click();
    p.row("a").children[0].value = "call";
    p.row("a").children[0].fire("keydown", { key: "Enter" });
    await p.settle();
    assert.equal(p.remote.file.items[0].name, "call");
  }
});

test("Enter saves a rename, but not the Enter of an input method", async () => {
  const p = await panel(todoItem("a", "call", null));
  action(p.row("a"), "edit").click();
  const input = p.row("a").children[0];
  input.value = "call mum";
  input.fire("keydown", { key: "Enter", isComposing: true });
  assert.equal(p.controller.snapshot("todo").editingId, "a");
  assert.equal(input.fire("keydown", { key: "Enter" }).defaultPrevented, true);
  assert.equal(p.controller.snapshot("todo").editingId, null);
  await p.settle();
  assert.equal(p.remote.file.items[0].name, "call mum");
});

test("Escape and leaving the field close a rename without a change", async () => {
  const p = await panel(todoItem("a", "call", null));
  for (const close of [(i) => i.fire("keydown", { key: "Escape" }), (i) => i.fire("blur")]) {
    action(p.row("a"), "edit").click();
    const input = p.row("a").children[0];
    input.value = "call mum";
    close(input);
    assert.equal(p.controller.snapshot("todo").editingId, null);
    assert.equal(byClass(p.row("a"), "name")[0].textContent, "call");
  }
  assert.equal(p.queue().length, 0);
});

test("Cancel puts the focus in the add box when the to-do is gone meanwhile", async () => {
  const p = await panel(todoItem("a", "call", null), todoItem("b", "pay", null));
  const e = p.open("a");
  p.remote.file.items.shift();
  await p.settle();
  e.button("Cancel").click();
  assert.equal(p.row("a"), undefined);
  assert.equal(p.d.activeElement, p.els.input);
});

test("the controller queues nothing for an unchanged deadline", async () => {
  const p = await panel(todoItem("a", "call", "2026-12-30"), todoItem("b", "pay", undefined));
  assert.equal(p.controller.setDeadline("todo", "a", "2026-12-30"), null);
  assert.equal(p.controller.setDeadline("todo", "b", null), null);
  assert.equal(p.queue().length, 0);
});

// ---- Reserved section -----------------------------------------------------------------------
const shopping = (items, reserved) => ({ list: "shopping", items, reserved });
const many = (n) => Array.from({ length: n }, (_, i) => item(`i${i}`, `item ${i}`));
/** What the section shows: null when hidden, else its title and the names. */
const section = (els) => (els.reserved.hidden ? null
  : [els.reservedTitle.textContent, ...els.reservedItems.children.map((li) => byClass(li, "name")[0].textContent)]);
/** The "put-back" or "forget" button of a reserved name. */
const reservedButton = (els, name, act) =>
  action(els.reservedItems.children.find((li) => byClass(li, "name")[0].textContent === name), act);

test("the section shows the count and the names that are not on the list", () => {
  const els = panelEls(doc, true);
  render(doc, "shopping", els, { file: shopping([item("a", "Milk")], ["tea", "milk", "jam"]) });
  assert.deepEqual(section(els), ["Reserved (2)", "tea", "jam"]);
  assert.equal(reservedButton(els, "tea", "put-back").getAttribute("aria-label"), "Put back tea");
  assert.equal(reservedButton(els, "tea", "forget").getAttribute("aria-label"), "Delete tea from Reserved");
  for (const b of all(els.reservedItems).filter((n) => n.tagName === "BUTTON")) assert.equal(b.getAttribute("type"), "button");
});

test("the section also shows with an empty list, and is hidden without a visible name", () => {
  const els = panelEls(doc, true);
  render(doc, "shopping", els, { file: shopping([], ["milk"]) });
  assert.deepEqual(section(els), ["Reserved (1)", "milk"]);
  assert.equal(els.empty.hidden, false);
  for (const file of [shopping([], []), shopping([]), shopping([], "damaged"), shopping([item("a", "MILK", true)], ["milk"])]) {
    render(doc, "shopping", els, { file });
    assert.equal(section(els), null);
  }
});

test("a reserved name renders as text, never as an element", () => {
  const evil = "<img src=x onerror=alert(1)>";
  const els = panelEls(doc, true);
  render(doc, "shopping", els, { file: shopping([], [evil]) });
  assert.deepEqual(section(els), ["Reserved (1)", evil]);
  assert.equal(all(els.reservedItems).some((n) => n.tagName === "IMG"), false);
});

test("the to-do panel has no section, even with reserved names in its file", async () => {
  const found = findPanelElements({ querySelector: () => null });
  assert.deepEqual([found.reserved, found.reservedHead, found.reservedTitle, found.reservedItems], [null, null, null, null]);
  const p = await boundPanel({ list: "todo", items: [todoItem("a", "call", null)], reserved: ["milk"] });
  assert.equal(p.els.reserved, null);
  assert.ok(p.row("a"));
});

test("both pages have the section under the total line of Shopping only, closed at first", () => {
  for (const path of ["../index.html", "./manual/fake.html"]) {
    const [shop, todo] = readFileSync(new URL(path, import.meta.url), "utf8").split('id="panel-todo"');
    assert.match(shop, /data-role="clear"[\s\S]*<details [^>]*data-role="reserved" hidden>[\s\S]*<summary [^>]*data-role="reserved-head"/, path);
    assert.doesNotMatch(shop, /<details [^>]*\bopen\b/, path);
    assert.doesNotMatch(todo, /reserved/, path);
  }
});

test("Clear moves the bought names into the section", async () => {
  const p = await boundPanel(shopping([item("a", "milk", true), item("b", "bread")], ["tea"]));
  p.els.clear.click();
  assert.deepEqual(section(p.els), ["Reserved (2)", "milk", "tea"]);
  await p.settle();
  assert.deepEqual(p.remote.file.reserved, ["milk", "tea"]);
});

test("a click on a reserved name puts it on top of the list and leaves the file's reserved alone", async () => {
  const p = await boundPanel(shopping([item("b", "bread")], ["milk", "tea"]));
  reservedButton(p.els, "milk", "put-back").click();
  assert.deepEqual(section(p.els), ["Reserved (1)", "tea"]);
  await p.settle();
  assert.deepEqual(p.remote.file.items.map((i) => [i.name, i.done]), [["milk", false], ["bread", false]]);
  assert.deepEqual(p.remote.file.reserved, ["milk", "tea"]);
  assert.deepEqual(p.messages, ["Add milk to shopping"]);
});

test("the delete button removes the name for good, and the section is redrawn although the list is the same", async () => {
  const p = await boundPanel(shopping([item("b", "bread")], ["milk", "tea"]));
  const row = p.row("b");
  reservedButton(p.els, "milk", "forget").click();
  assert.deepEqual(section(p.els), ["Reserved (1)", "tea"]);
  assert.equal(p.row("b"), row, "the list rows are not rebuilt");
  await p.settle();
  assert.deepEqual(p.remote.file.reserved, ["tea"]);
  assert.deepEqual(p.messages, ["Remove milk from reserved"]);
  reservedButton(p.els, "tea", "forget").click();
  assert.equal(section(p.els), null);
  await p.settle();
  assert.deepEqual(p.remote.file.reserved, []);
});

test("with a full list the names cannot be put back but can be deleted; one free place is enough", async () => {
  const p = await boundPanel(shopping(many(99), ["milk", "tea"]));
  assert.equal(reservedButton(p.els, "milk", "put-back").disabled, true);
  reservedButton(p.els, "milk", "put-back").click();
  assert.equal(p.queue().length, 0);
  assert.equal(reservedButton(p.els, "milk", "forget").disabled, false);
  reservedButton(p.els, "milk", "forget").click();
  await p.settle();
  assert.deepEqual(p.remote.file.reserved, ["tea"]);
  p.remote.file.items.pop();
  await p.settle();
  assert.equal(reservedButton(p.els, "tea", "put-back").disabled, false);
});

test("the section stays open and is rebuilt only when what it shows changes", async () => {
  const p = await boundPanel(shopping([item("b", "bread")], ["milk", "tea"]));
  p.els.reserved.open = true;
  const row = p.els.reservedItems.children[0];
  p.remote.file.items.push(item("c", "eggs"));
  await p.settle();
  assert.ok(p.row("c"));
  assert.equal(p.els.reservedItems.children[0], row, "kept");
  p.remote.file.reserved.unshift("jam");
  await p.settle();
  assert.deepEqual(section(p.els), ["Reserved (3)", "jam", "milk", "tea"]);
  assert.equal(p.els.reserved.open, true);
  p.remote.file.items.push(item("d", "Tea")); // added by Claude
  await p.settle();
  assert.deepEqual(section(p.els), ["Reserved (2)", "jam", "milk"]);
});

test("the section follows a change while a row is being renamed", async () => {
  const p = await boundPanel(shopping([item("b", "bread")], ["milk"]));
  action(p.row("b"), "edit").click();
  p.remote.file.reserved.push("tea");
  await p.settle();
  assert.equal(p.row("b").children[0].className, "edit-input");
  assert.deepEqual(section(p.els), ["Reserved (2)", "milk", "tea"]);
});

test("a refresh during a mouse press on the section waits, so the click still counts", async () => {
  const p = await boundPanel(shopping([], ["milk", "tea"]));
  const button = reservedButton(p.els, "milk", "forget");
  button.fire("mousedown");
  p.remote.file = shopping([item("n", "eggs", true)], ["jam", "milk", "tea"]);
  await p.settle();
  assert.deepEqual(section(p.els), ["Reserved (2)", "milk", "tea"], "held back");
  assert.equal(p.row("n"), undefined, "new list rows would move the section away from the mouse");
  assert.deepEqual([p.els.empty.hidden, p.els.foot.hidden], [false, true], "and so would the empty text");
  p.d.fire("mouseup");
  assert.ok(all(p.els.reserved).includes(button), "still there when the browser looks for the click");
  button.click();
  assert.deepEqual(section(p.els), ["Reserved (2)", "jam", "tea"]);
  assert.deepEqual([p.els.empty.hidden, p.els.foot.hidden], [true, false]);
  await p.settle();
  assert.deepEqual(p.remote.file.reserved, ["jam", "tea"]);
  assert.ok(p.row("n"));
});

test("a mouse press on the section that ends without a click draws what was held back", async () => {
  const p = await boundPanel(shopping([], ["milk"]));
  p.els.reservedHead.fire("mousedown");
  p.remote.file.reserved.push("tea");
  await p.settle();
  assert.deepEqual(section(p.els), ["Reserved (1)", "milk"]);
  p.d.fire("mouseup");
  await settled();
  assert.deepEqual(section(p.els), ["Reserved (2)", "milk", "tea"]);
});

test("after a click the focus is on the same button of the next row, or on the header", async () => {
  for (const act of ["put-back", "forget"]) {
    const p = await boundPanel(shopping([], ["milk", "tea", "jam"]));
    reservedButton(p.els, "milk", act).click();
    assert.equal(p.d.activeElement, reservedButton(p.els, "tea", act), act);
    await p.settle();
    assert.equal(p.d.activeElement, reservedButton(p.els, "tea", act), `${act}: still there after the sync`);
    reservedButton(p.els, "jam", act).click();
    assert.equal(p.d.activeElement, p.els.reservedHead, `${act}: no next row`);
    await p.settle();
  }
});

test("when the put back name fills the list, the focus is on the delete button of the next row", async () => {
  const p = await boundPanel(shopping(many(98), ["milk", "tea"]));
  reservedButton(p.els, "milk", "put-back").click();
  assert.equal(reservedButton(p.els, "tea", "put-back").disabled, true);
  assert.equal(p.d.activeElement, reservedButton(p.els, "tea", "forget"));
  await p.settle();
});

test("when the section goes, the focus is in the add box, or on the first item when the list is full", async () => {
  const p = await boundPanel(shopping([], ["milk"]));
  reservedButton(p.els, "milk", "forget").click();
  assert.equal(p.d.activeElement, p.els.input);
  await p.settle();
  const full = await boundPanel(shopping(many(98), ["milk"]));
  reservedButton(full.els, "milk", "put-back").click();
  assert.equal(full.d.activeElement, full.els.items.children[0].children[0]);
  await full.settle();
});

test("a refresh keeps the focus on the button of the same name, and never takes it from elsewhere", async () => {
  const p = await boundPanel(shopping([], ["milk", "tea"]));
  reservedButton(p.els, "tea", "forget").focus();
  p.remote.file.reserved.unshift("jam");
  await p.settle();
  assert.equal(p.d.activeElement, reservedButton(p.els, "tea", "forget"));
  p.els.input.focus();
  p.remote.file.reserved.shift();
  await p.settle();
  assert.equal(p.d.activeElement, p.els.input);
});

test("a held Enter does not delete one name after the other", async () => {
  const p = await boundPanel(shopping([], ["milk", "tea"]));
  const button = reservedButton(p.els, "milk", "forget");
  assert.equal(button.fire("keydown", { key: "Enter" }).defaultPrevented, false);
  assert.equal(button.fire("keydown", { key: "Enter", repeat: true }).defaultPrevented, true);
});

/** The second click of a double-click; the browser reports the detail 2 for the press too. */
const secondClick = (el) => [el.fire("mousedown", { detail: 2 }), el.fire("click", { detail: 2 }), el.fire("dblclick", { detail: 2 })];

test("the second click of a double-click in the section does nothing, wherever it lands", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const targets = {
    "the next name": (p) => reservedButton(p.els, "tea", "put-back"),
    "the next delete button": (p) => reservedButton(p.els, "tea", "forget"),
    "the header": (p) => p.els.reservedHead,
    "Clear": (p) => p.els.clear,
    "a delete button of the list": (p) => action(p.row("b"), "delete"),
    "a name of the list": (p) => action(p.row("b"), "toggle"),
  };
  for (const act of ["put-back", "forget"]) {
    for (const [where, target] of Object.entries(targets)) {
      const p = await boundPanel(shopping([item("b", "bread", true)], ["milk", "tea"]));
      reservedButton(p.els, "milk", act).click();
      const events = secondClick(target(p)); // the page moved: this is under the mouse now
      assert.deepEqual(events.map((e) => e.defaultPrevented), [true, true, true], `${act}, ${where}`);
      t.mock.timers.tick(1000);
      assert.equal(p.queue().length, 1, `${act}, ${where}`);
      assert.equal(p.controller.snapshot("shopping").editingId, null, `${act}, ${where}`);
      assert.equal(p.d.activeElement, reservedButton(p.els, "tea", act), `${act}, ${where}`);
      await p.settle();
      reservedButton(p.els, "tea", act).fire("mousedown");
      reservedButton(p.els, "tea", act).click();
      assert.equal(section(p.els), null, `${act}, ${where}: a separate click counts`);
      await p.settle();
    }
  }
});

test("a double-click that began elsewhere does nothing in the section, but draws what was held back", async () => {
  for (const act of ["put-back", "forget"]) {
    const p = await boundPanel(shopping([item("m", "milk", true)], ["tea"]));
    p.els.clear.click();
    await p.settle();
    const button = reservedButton(p.els, "milk", act); // Clear moved it under the mouse
    button.fire("mousedown", { detail: 2 });
    p.remote.file.reserved.push("eggs");
    await p.settle();
    assert.deepEqual(section(p.els), ["Reserved (2)", "milk", "tea"], "held back");
    button.fire("click", { detail: 2 });
    assert.deepEqual(p.queue(), [], act);
    assert.deepEqual(section(p.els), ["Reserved (3)", "milk", "tea", "eggs"], act);
    assert.equal(p.d.activeElement, reservedButton(p.els, "milk", act), act);
  }
});

test("a double-click on the header opens the section and does not close it again", async () => {
  const p = await boundPanel(shopping([], ["milk"]));
  assert.equal(p.els.reservedHead.fire("click").defaultPrevented, false);
  assert.equal(p.els.reservedHead.fire("click", { detail: 2 }).defaultPrevented, true);
  assert.equal(p.d.activeElement, p.els.reservedHead);
});

test("the second click of a double-click on the header does nothing, wherever it lands", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const targets = {
    "a delete button of the list": (p) => action(p.row("b"), "delete"),
    "a name of the list": (p) => action(p.row("b"), "toggle"),
    "Clear": (p) => p.els.clear,
  };
  for (const [where, target] of Object.entries(targets)) {
    const p = await boundPanel(shopping([item("b", "bread", true)], ["milk"]));
    p.els.reservedHead.click();
    const events = secondClick(target(p)); // the section closed and the page moved
    assert.deepEqual(events.map((e) => e.defaultPrevented), [true, true, true], where);
    t.mock.timers.tick(1000);
    assert.deepEqual(p.queue(), [], where);
    assert.equal(p.controller.snapshot("shopping").editingId, null, where);
    assert.equal(p.d.activeElement, p.els.reservedHead, where);
    action(p.row("b"), "delete").click();
    assert.equal(p.queue().length, 1, `${where}: a separate click counts`);
    await p.settle();
  }
});

test("the keyboard works in the section: its clicks have the detail 0", async () => {
  const p = await boundPanel(shopping([], ["milk", "tea", "jam"]));
  assert.equal(p.els.reservedHead.fire("click", { detail: 0 }).defaultPrevented, false);
  reservedButton(p.els, "milk", "forget").fire("click", { detail: 0 });
  reservedButton(p.els, "tea", "put-back").fire("click", { detail: 0 });
  assert.deepEqual(section(p.els), ["Reserved (1)", "jam"]);
  await p.settle();
});
