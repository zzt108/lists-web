import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeName, isDuplicate, applyOp, replay,
  leftCount, heroText, totalLine, serialize, parse, isDate, dueText,
} from "../src/ops.js";

const ctx = { now: () => "2026-12-21T08:00:00Z" };
const item = (id, name, done = false, extra = {}) => ({
  id, name, done, addedBy: "claude", addedAt: "2026-12-20T06:00:00Z",
  doneAt: done ? "2026-12-20T07:00:00Z" : null, ...extra,
});
const shop = (...items) => ({ list: "shopping", items });
const todo = (...items) => ({ list: "todo", items });
const many = (n, list = "shopping") =>
  ({ list, items: Array.from({ length: n }, (_, i) => item("id" + i, "item " + i)) });

// ---- task 6
test("normalizeName trims, cuts to 500, rejects empty", () => {
  assert.equal(normalizeName("  milk "), "milk");
  assert.equal(normalizeName("a".repeat(501)).length, 500);
  assert.equal(normalizeName(""), null);
  assert.equal(normalizeName("   "), null);
});

test("isDuplicate is NFC + case insensitive", () => {
  assert.equal(isDuplicate([item("1", "Árpa")], "árpa"), true);
  assert.equal(isDuplicate([item("1", "A\u0301rpa")], "\u00e1rpa"), true); // NFD vs NFC
  assert.equal(isDuplicate([item("1", "milk")], "oat milk"), false);
});

test("add: new item goes on top with the pc fields", () => {
  const f = shop(item("a", "bread"));
  const { file, refused } = applyOp(f, { type: "add", id: "k3f9a2", name: "  milk " }, ctx);
  assert.equal(refused, null);
  assert.deepEqual(file.items[0], {
    id: "k3f9a2", name: "milk", done: false, addedBy: "pc",
    addedAt: "2026-12-21T08:00:00Z", doneAt: null,
  });
  assert.equal(file.items.length, 2);
  assert.equal(f.items.length, 1, "input not mutated");
});

test("add: to-do item gets startDate and deadline", () => {
  const { file } = applyOp(todo(), { type: "add", id: "t1", name: "call" }, ctx);
  assert.equal(file.items[0].startDate, "2026-12-21");
  assert.equal(file.items[0].deadline, null);
});

test("add: 501 chars cut to 500; empty and blank rejected", () => {
  const f = shop();
  assert.equal(applyOp(f, { type: "add", id: "x", name: "a".repeat(501) }, ctx).file.items[0].name.length, 500);
  for (const name of ["", "   "]) {
    const r = applyOp(f, { type: "add", id: "x", name }, ctx);
    assert.equal(r.file, f);
  }
});

test("add: duplicate not done is refused, file unchanged", () => {
  const f = shop(item("a", "milk"));
  const r = applyOp(f, { type: "add", id: "n", name: "MILK " }, ctx);
  assert.equal(r.refused, "Already on the list");
  assert.equal(r.file, f);
});

test("add: duplicate done is unticked, addedAt kept, one row", () => {
  const f = shop(item("a", "milk", true));
  const r = applyOp(f, { type: "add", id: "n", name: "MILK " }, ctx);
  assert.equal(r.refused, null);
  assert.equal(r.file.items.length, 1);
  assert.equal(r.file.items[0].done, false);
  assert.equal(r.file.items[0].doneAt, null);
  assert.equal(r.file.items[0].addedAt, "2026-12-20T06:00:00Z");
});

test("add: Árpa vs árpa is a duplicate", () => {
  const r = applyOp(shop(item("a", "Árpa")), { type: "add", id: "n", name: "árpa" }, ctx);
  assert.equal(r.refused, "Already on the list");
});

test("add: 99 items -> dropped with List full; 98 -> accepted", () => {
  const full = many(99);
  const r = applyOp(full, { type: "add", id: "n", name: "new" }, ctx);
  assert.equal(r.refused, "List full");
  assert.equal(r.file.items.length, 99);
  assert.equal(applyOp(many(98), { type: "add", id: "n", name: "new" }, ctx).file.items.length, 99);
});

test("add: an item with the same id is already saved: no change, no refusal, also on a full list", () => {
  const full = many(99);
  for (const f of [shop(item("n", "milk")), shop(item("n", "milk", true)), shop(item("n", "oat milk")), full]) {
    const r = applyOp(f, { type: "add", id: f === full ? "id5" : "n", name: "milk" }, ctx);
    assert.equal(r.file, f);
    assert.equal(r.refused, null);
  }
});

// ---- task 7
test("toggle with a wanted state sets and clears doneAt", () => {
  const f = shop(item("a", "milk"));
  const on = applyOp(f, { type: "toggle", id: "a", done: true }, ctx).file;
  assert.deepEqual([on.items[0].done, on.items[0].doneAt], [true, "2026-12-21T08:00:00Z"]);
  const off = applyOp(on, { type: "toggle", id: "a", done: false }, ctx).file;
  assert.deepEqual([off.items[0].done, off.items[0].doneAt], [false, null]);
});

test("toggle to the state the item already has changes nothing, doneAt keeps its first value", () => {
  for (const done of [true, false]) {
    const f = shop(item("a", "milk", done));
    const r = applyOp(f, { type: "toggle", id: "a", done }, ctx);
    assert.equal(r.file, f);
    assert.equal(r.refused, null);
  }
});

test("an item without a done field counts as not done, as in the app", () => {
  const { done: _done, ...noDone } = item("a", "milk");
  const f = shop(noDone);
  assert.equal(applyOp(f, { type: "toggle", id: "a", done: false }, ctx).file, f);
  assert.equal(applyOp(f, { type: "toggle", id: "a", done: true }, ctx).file.items[0].done, true);
});

test("toggle queued by the older version (no wanted state) flips", () => {
  const f = shop(item("a", "milk"));
  const on = applyOp(f, { type: "toggle", id: "a" }, ctx).file;
  assert.equal(on.items[0].done, true);
  assert.equal(on.items[0].doneAt, "2026-12-21T08:00:00Z");
  const off = applyOp(on, { type: "toggle", id: "a" }, ctx).file;
  assert.equal(off.items[0].done, false);
  assert.equal(off.items[0].doneAt, null);
});

test("rename normalizes; empty name rejected", () => {
  const f = shop(item("a", "milk"));
  assert.equal(applyOp(f, { type: "rename", id: "a", name: "  oat milk " }, ctx).file.items[0].name, "oat milk");
  assert.equal(applyOp(f, { type: "rename", id: "a", name: "  " }, ctx).file, f);
});

test("delete removes the item", () => {
  const f = shop(item("a", "milk"), item("b", "bread"));
  assert.deepEqual(applyOp(f, { type: "delete", id: "a" }, ctx).file.items.map((i) => i.id), ["b"]);
});

test("missing id is a no-op for toggle, rename, delete", () => {
  const f = shop(item("a", "milk"));
  for (const op of [{ type: "toggle", id: "zz" }, { type: "rename", id: "zz", name: "x" }, { type: "delete", id: "zz" }]) {
    const r = applyOp(f, op, ctx);
    assert.equal(r.file, f);
    assert.equal(r.refused, null);
  }
});

test("clear removes only done items", () => {
  const f = shop(item("a", "milk", true), item("b", "bread"), item("c", "eggs", true));
  assert.deepEqual(applyOp(f, { type: "clear" }, ctx).file.items.map((i) => i.id), ["b"]);
});

test("replay: clear keeps items added meanwhile and counts ticks made by others", () => {
  const fresh = shop(item("a", "milk", true), item("z", "new by claude"));
  const { file } = replay(fresh, [{ type: "clear" }], ctx);
  assert.deepEqual(file.items.map((i) => i.id), ["z"]);
});

test("replay (requirement 11): Claude added Z, queue [add X, toggle Y]", () => {
  const fresh = shop(item("z", "Z"), item("y", "Y"));
  const { file, refused } = replay(fresh, [
    { type: "add", id: "x", name: "X" },
    { type: "toggle", id: "y" },
  ], ctx);
  assert.deepEqual(refused, []);
  assert.deepEqual(file.items.map((i) => i.id).sort(), ["x", "y", "z"]);
  assert.equal(file.items.find((i) => i.id === "y").done, true);
});

test("replay collects refusals; Claude already added the 99th", () => {
  const { file, refused } = replay(many(99), [{ type: "add", id: "n", name: "new" }], ctx);
  assert.deepEqual(refused, ["List full"]);
  assert.equal(file.items.length, 99);
});

test("replay keeps unknown fields on file and items", () => {
  const f = { list: "shopping", note: "hi", items: [item("a", "milk", false, { shop: "Lidl" })] };
  const { file } = replay(f, [{ type: "toggle", id: "a" }, { type: "add", id: "b", name: "x" }], ctx);
  assert.equal(file.note, "hi");
  assert.equal(file.items.find((i) => i.id === "a").shop, "Lidl");
});

// ---- task 8
test("leftCount, heroText", () => {
  const f = shop(item("1", "a", true), item("2", "b", true), item("3", "c"), item("4", "d"), item("5", "e"));
  assert.equal(leftCount(f), 3);
  assert.equal(heroText("shopping", f), "3 to buy");
  assert.equal(heroText("todo", { ...f, list: "todo" }), "3 to do");
});

test("totalLine: partial, all done, full, empty, to-do wording", () => {
  const f = shop(item("1", "a", true), item("2", "b", true), item("3", "c"), item("4", "d"), item("5", "e"));
  assert.equal(totalLine("shopping", f), "2 of 5 bought");
  const all = shop(...[1, 2, 3, 4, 5].map((n) => item("i" + n, "n" + n, true)));
  assert.equal(totalLine("shopping", all), "All 5 bought");
  assert.equal(totalLine("todo", { ...all, list: "todo" }), "All 5 done");
  assert.equal(totalLine("todo", { ...f, list: "todo" }), "2 of 5 done");
  assert.equal(totalLine("shopping", many(99)), "List full");
  assert.equal(totalLine("shopping", shop()), null);
});

test("serialize: 2-space indent, final newline; parse round-trips unknown fields", () => {
  const f = { list: "shopping", extra: { k: 1 }, items: [item("a", "milk", false, { shop: "Lidl" })] };
  const text = serialize(f);
  assert.ok(text.endsWith("}\n"));
  assert.ok(text.startsWith('{\n  "list": "shopping",\n'));
  assert.deepEqual(parse(text), f);
});

test("parse throws a clear error when items is missing or not an array", () => {
  assert.throws(() => parse('{"list":"shopping"}'), /items/);
  assert.throws(() => parse('{"items":"x"}'), /items/);
  assert.throws(() => parse("not json"), /valid JSON/);
  assert.throws(() => parse("null"), /items/);
});

// ---- deadlines
const due = (deadline) => todo(item("t", "tax return", false, deadline === undefined ? {} : { deadline }));
const setTo = (file, deadline, id = "t") => applyOp(file, { type: "deadline", id, deadline }, ctx).file;

test("deadline: set and removed, only that field changes", () => {
  const before = due(null);
  const set = setTo(before, "2026-12-30");
  assert.deepEqual(set.items[0], { ...before.items[0], deadline: "2026-12-30" });
  assert.equal(before.items[0].deadline, null, "input not mutated");
  assert.deepEqual(setTo(set, null).items[0], before.items[0]);
});

test("deadline: same value, missing as none, gone item: nothing changes", () => {
  for (const [file, value] of [[due("2026-12-30"), "2026-12-30"], [due(null), null], [due(undefined), null]]) {
    assert.equal(setTo(file, value), file);
  }
  const f = due(null);
  assert.equal(setTo(f, "2026-12-30", "gone"), f);
});

test("deadline: a Shopping item is never changed", () => {
  const f = shop(item("t", "milk"));
  assert.equal(setTo(f, "2026-12-30"), f);
});

test("deadline: an unreadable stored value can be removed", () => {
  assert.equal(setTo(due("next friday"), null).items[0].deadline, null);
});

test("deadline: a value that is neither null nor a real date changes nothing", () => {
  const f = due("2026-12-30");
  for (const bad of ["2026-02-30", "next friday", "", undefined, 20261230]) assert.equal(setTo(f, bad), f);
});

test("isDate: shape and round trip", () => {
  for (const ok of ["2026-12-30", "2028-02-29"]) assert.equal(isDate(ok), true, ok);
  for (const bad of ["2026-02-30", "2027-02-29", "2026-13-01", "2026-00-10", "2026-1-2", "2026-12-30T00:00:00Z",
    "20260-12-30", " 2026-12-30", "2026-12-30\n", "next friday", "", null, undefined, 1]) {
    assert.equal(isDate(bad), false, String(bad));
  }
});

test("dueText: a real date shows, anything else does not", () => {
  assert.equal(dueText("2026-12-30"), "Due 2026-12-30");
  for (const stored of [null, undefined, "next friday", "2026-02-30"]) assert.equal(dueText(stored), null);
});
