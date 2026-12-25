import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeName, isDuplicate, applyOp, replay,
  leftCount, heroText, totalLine, displayItems, serialize, parse, isDate, dueText,
  reservedNames, visibleReserved, quantityOf, shownName,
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

test("normalizeName does not cut an emoji in half", () => {
  assert.equal(normalizeName("a".repeat(499) + "🥛"), "a".repeat(499));
  assert.equal(normalizeName("a".repeat(498) + "🥛"), "a".repeat(498) + "🥛");
  assert.equal(normalizeName("a".repeat(498) + "🥛🥛"), "a".repeat(498) + "🥛");
  const loneHalf = "a".repeat(499) + "\uD83E";
  assert.equal(normalizeName(loneHalf + "a"), loneHalf, "a half that was alone before the cut stays");
});

test("normalizeName trims again after the cut", () => {
  assert.equal(normalizeName("a".repeat(499) + " b"), "a".repeat(499));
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

test("totalLine: only a full list has one", () => {
  assert.equal(totalLine(many(99)), "List full");
  assert.equal(totalLine(many(98)), null);
  assert.equal(totalLine(shop(item("1", "a", true), item("2", "b"))), null);
  assert.equal(totalLine(shop(item("1", "a", true))), null);
  assert.equal(totalLine(shop()), null);
});

test("displayItems: done items come last, file order inside both groups, on both lists", () => {
  for (const list of [shop, todo]) {
    const f = list(item("1", "a", true), item("2", "b"), item("3", "c", true), item("4", "d"));
    assert.deepEqual(displayItems(f).map((i) => i.id), ["2", "4", "1", "3"]);
    assert.deepEqual(f.items.map((i) => i.id), ["1", "2", "3", "4"], "the file keeps its order");
  }
});

test("displayItems: an unticked item returns to its place", () => {
  const f = shop(item("1", "a"), item("2", "b"), item("3", "c"));
  const toggle = (file, done) => applyOp(file, { type: "toggle", id: "2", done }, ctx).file;
  const ticked = toggle(f, true);
  assert.deepEqual(displayItems(ticked).map((i) => i.id), ["1", "3", "2"]);
  assert.deepEqual(displayItems(toggle(ticked, false)).map((i) => i.id), ["1", "2", "3"]);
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

// ---- quantity
const milk = (quantity, done = false) => shop(item("m", "milk", done, quantity === undefined ? {} : { quantity }));
const setCount = (file, quantity, id = "m") => applyOp(file, { type: "quantity", id, quantity }, ctx).file;

test("quantity: set, highest and one piece; only that field changes, a new one goes to the end", () => {
  const before = milk();
  for (const n of [3, 99]) {
    const set = setCount(before, n);
    assert.deepEqual(set.items[0], { ...before.items[0], quantity: n });
    assert.equal(Object.keys(set.items[0]).at(-1), "quantity");
  }
  assert.deepEqual(setCount(milk(3), 1), before, "one piece has no field");
  assert.equal(setCount(milk(3), 5).items[0].quantity, 5);
  assert.equal("quantity" in before.items[0], false, "input not mutated");
});

test("quantity: same count, out of range, gone item, to-do: nothing changes", () => {
  for (const [file, n] of [[milk(3), 3], [milk(), 1], [milk(), 100], [milk(3), 0], [milk(3), -1], [milk(3), 2.5],
    [milk(3), "5"], [milk(3), null], [milk(3), undefined]]) {
    assert.equal(setCount(file, n), file, String(n));
  }
  const f = milk();
  assert.equal(setCount(f, 3, "gone"), f);
  const t = todo(item("m", "tax return"));
  assert.equal(setCount(t, 3), t);
});

test("quantity: a bought item can still get one", () => {
  assert.equal(setCount(milk(undefined, true), 3).items[0].quantity, 3);
});

test("shownName: the quantity stands in front; one piece or an unreadable value shows only the name", () => {
  const shown = (quantity) => shownName("shopping", milk(quantity).items[0]);
  for (const [stored, text] of [[3, "3× milk"], [2, "2× milk"], [99, "99× milk"]]) assert.equal(shown(stored), text);
  for (const stored of [undefined, null, 1, 0, -3, 100, 2.5, "3", {}, [3], true]) {
    assert.equal(shown(stored), "milk", JSON.stringify(stored));
    assert.equal(quantityOf(milk(stored).items[0]), 1, JSON.stringify(stored));
  }
  assert.equal(shownName("todo", item("t", "tax return", false, { quantity: 3 })), "tax return");
});

test("quantityOf: 3.0 in the file reads as 3", () => {
  assert.equal(quantityOf(parse('{"items":[{"id":"m","quantity":3.0}]}').items[0]), 3);
});

test("shownName: an item without a readable name shows no count and no \"undefined\"", () => {
  for (const [name, text] of [[undefined, ""], [null, ""], ["", ""], ["  ", "  "]]) {
    assert.equal(shownName("shopping", item("m", name, false, { quantity: 3 })), text);
  }
});

test("quantity: ticking and unticking keep it, a rename too", () => {
  const toggled = replay(milk(3), [{ type: "toggle", id: "m", done: true }, { type: "toggle", id: "m", done: false }], ctx).file;
  assert.deepEqual(toggled, milk(3));
  assert.equal(applyOp(milk(3), { type: "rename", id: "m", name: "oat milk" }, ctx).file.items[0].quantity, 3);
});

test("quantity: Put away keeps only the name, and put back has none", () => {
  const away = applyOp(milk(3, true), { type: "clear" }, ctx).file;
  assert.deepEqual([away.items, away.reserved], [[], ["milk"]]);
  const back = applyOp(away, { type: "add", id: "n", name: "milk" }, ctx).file;
  assert.equal("quantity" in back.items[0], false);
});

test("quantity: an add of a bought item removes it, an add of an open one is refused and keeps it", () => {
  assert.deepEqual(applyOp(milk(3, true), { type: "add", id: "n", name: "Milk" }, ctx).file, milk());
  const open = milk(3);
  assert.deepEqual(applyOp(open, { type: "add", id: "n", name: "milk" }, ctx), { file: open, refused: "Already on the list" });
  const t = todo(item("t", "tax return", true, { quantity: 3 }));
  assert.equal(applyOp(t, { type: "add", id: "n", name: "tax return" }, ctx).file.items[0].quantity, 3, "ignored on a to-do");
});

// ---- reserved
const withReserved = (file, reserved) => ({ ...file, reserved });
const clear = (file) => applyOp(file, { type: "clear" }, ctx).file;
const forget = (file, name) => applyOp(file, { type: "forget", name }, ctx).file;
const itemNames = (file) => file.items.map((i) => i.name);

test("clear on shopping moves the bought names to reserved, the others stay", () => {
  const f = shop(item("a", "milk", true), item("b", "bread"));
  assert.deepEqual(clear(f), { list: "shopping", items: [item("b", "bread")], reserved: ["milk"] });
  assert.equal("reserved" in f, false, "input not mutated");
});

test("clear: a name already reserved in another spelling is replaced", () => {
  assert.deepEqual(clear(withReserved(shop(item("a", "Milk", true)), ["milk"])).reserved, ["Milk"]);
});

test("clear on to-do deletes the done items and leaves a reserved field alone", () => {
  const f = todo(item("a", "tax return", true), item("b", "call mum"));
  assert.deepEqual(clear(f), todo(item("b", "call mum")));
  assert.deepEqual(clear(withReserved(f, ["tea"])), withReserved(todo(item("b", "call mum")), ["tea"]));
});

test("clear puts the names in front of reserved in list order", () => {
  const f = withReserved(shop(item("a", "milk", true), item("b", "eggs", true)), ["tea"]);
  assert.deepEqual(clear(f).reserved, ["milk", "eggs", "tea"]);
});

test("clear keeps the first of two equal names", () => {
  const f = shop(item("a", "Milk", true), item("b", "eggs", true), item("c", "milk", true));
  assert.deepEqual(clear(f).reserved, ["Milk", "eggs"]);
});

test("clear replaces a damaged reserved with the readable names", () => {
  const f = shop(item("a", "milk", true));
  assert.deepEqual(clear(withReserved(f, "tea")).reserved, ["milk"]);
  assert.deepEqual(clear(withReserved(f, [7, " tea ", "TEA", ""])).reserved, ["milk", "tea"]);
});

test("clear without a name to store adds no key and leaves even a damaged reserved as it is", () => {
  const nothingDone = shop(item("a", "milk"));
  assert.equal(clear(nothingDone), nothingDone);
  const blank = shop(item("a", "  ", true));
  assert.deepEqual(clear(blank), shop());
  for (const damaged of ["tea", [7, " tea ", "TEA"]]) {
    assert.deepEqual(clear(withReserved(blank, damaged)), withReserved(shop(), damaged));
  }
});

test("clear keeps the unknown fields of the file and of the items left", () => {
  const eggs = item("b", "eggs", false, { shop: "corner" });
  const f = { ...shop(item("a", "milk", true), eggs), note: "keep me" };
  assert.deepEqual(clear(f), { list: "shopping", items: [eggs], note: "keep me", reserved: ["milk"] });
});

test("a file whose list is not todo counts as shopping", () => {
  const f = clear({ items: [item("a", "milk", true)] });
  assert.deepEqual(f, { items: [], reserved: ["milk"] });
  assert.deepEqual(forget(f, "milk"), { items: [], reserved: [] });
});

test("reserved keeps the 99 names cleared last; a longer one is cut only when Clear writes", () => {
  const full = Array.from({ length: 99 }, (_, i) => `name ${i + 1}`);
  const cleared = clear(withReserved(shop(item("a", "milk", true)), full)).reserved;
  assert.deepEqual(cleared, ["milk", ...full.slice(0, 98)]);
  const longer = withReserved(shop(), [...full, "name 100", "name 101"]);
  assert.equal(reservedNames(longer).length, 101);
  assert.equal(forget(longer, "name 1").reserved.length, 100);
});

test("reservedNames: a missing or damaged reserved reads as empty", () => {
  assert.deepEqual(reservedNames(shop(item("a", "milk"))), []);
  for (const raw of [null, "tea", 7, { tea: 1 }, []]) {
    assert.deepEqual(reservedNames(withReserved(shop(), raw)), [], JSON.stringify(raw));
  }
});

test("reservedNames: unreadable entries are skipped, too long and repeated ones are cut and shown once", () => {
  const mixed = ["tea", 7, null, true, { name: "x" }, ["y"], "", "  ", " jam "];
  assert.deepEqual(reservedNames(withReserved(shop(), mixed)), ["tea", "jam"]);
  const long = ["Tea", "a".repeat(501), "jam", "tea ", "a".repeat(500)];
  assert.deepEqual(reservedNames(withReserved(shop(), long)), ["Tea", "a".repeat(500), "jam"]);
});

test("visibleReserved: a name on the list, bought or not, is hidden and shows again once it is removed", () => {
  const f = withReserved(shop(item("a", "MILK"), item("b", "Jam", true)), ["milk", "tea", "jam"]);
  assert.deepEqual(visibleReserved(f), ["tea"]);
  assert.deepEqual(visibleReserved(applyOp(f, { type: "delete", id: "a" }, ctx).file), ["milk", "tea"]);
  const added = applyOp(withReserved(shop(), ["milk"]), { type: "add", id: "n", name: "Milk" }, ctx).file;
  assert.deepEqual(visibleReserved(added), []);
  assert.deepEqual(visibleReserved(applyOp(added, { type: "rename", id: "n", name: "oat milk" }, ctx).file), ["milk"]);
});

test("visibleReserved: an item without a readable name does not block the section", () => {
  assert.deepEqual(visibleReserved(withReserved(shop({ id: "a" }, item("b", 7)), ["milk"])), ["milk"]);
});

test("putting back is a normal add: on top, not bought, and reserved no longer shows it", () => {
  const f = withReserved(shop(item("b", "bread")), ["milk"]);
  const { file } = applyOp(f, { type: "add", id: "n", name: "milk" }, ctx);
  assert.deepEqual(file.items.map((i) => [i.name, i.done]), [["milk", false], ["bread", false]]);
  assert.deepEqual(visibleReserved(file), []);
});

test("putting back works beside an item without a text name, which stays as it is", () => {
  for (const damaged of [{ id: "a", done: false }, item("a", 7), item("a", null)]) {
    const { file, refused } = applyOp({ items: [damaged], reserved: ["milk"] }, { type: "add", id: "n", name: "milk" }, ctx);
    assert.equal(refused, null);
    assert.deepEqual(file.items.map((i) => i.id), ["n", "a"]);
    assert.equal(file.items[1], damaged);
    assert.equal(isDuplicate([damaged, item("b", "Milk")], "milk"), true, "the items after it are still compared");
  }
});

test("putting back a name that was bought meanwhile unticks it, without a second row", () => {
  const f = withReserved(shop(item("a", "milk", true), item("b", "bread")), ["milk"]);
  const { file } = applyOp(f, { type: "add", id: "n", name: "milk" }, ctx);
  assert.deepEqual(file.items.map((i) => [i.name, i.done]), [["milk", false], ["bread", false]]);
});

test("putting back a name deleted from reserved meanwhile puts it on the list", () => {
  const { file } = replay(withReserved(shop(item("b", "bread")), []), [{ type: "add", id: "n", name: "milk" }], ctx);
  assert.deepEqual(itemNames(file), ["milk", "bread"]);
});

test("putting back on a full list is refused and the name stays reserved", () => {
  const f = withReserved(many(99), ["milk"]);
  const r = applyOp(f, { type: "add", id: "n", name: "milk" }, ctx);
  assert.equal(r.refused, "List full");
  assert.deepEqual(visibleReserved(r.file), ["milk"]);
});

test("add never touches reserved, not even a damaged one", () => {
  const stored = ["Milk", 7, " tea ", "TEA"];
  for (const f of [shop(item("a", "eggs")), shop(item("a", "milk", true))]) { // a new item, and a bought one that is unticked
    const add = (file) => applyOp(file, { type: "add", id: "n1", name: "milk" }, ctx).file;
    const file = withReserved(f, stored);
    assert.notEqual(add(file), file);
    assert.deepEqual(add(file).reserved, ["Milk", 7, " tea ", "TEA"]);
    assert.equal("reserved" in add(f), false);
  }
});

test("forget removes the name for good, in any spelling, and leaves the list alone", () => {
  const f = withReserved(shop(item("a", "eggs")), ["tea", "Milk", "jam"]);
  assert.deepEqual(forget(f, " MILK "), withReserved(shop(item("a", "eggs")), ["tea", "jam"]));
  assert.deepEqual(f.reserved, ["tea", "Milk", "jam"], "input not mutated");
});

test("forget of the last name leaves an empty reserved", () => {
  assert.deepEqual(forget(withReserved(shop(), ["milk"]), "milk").reserved, []);
});

test("forget of a name that is not reserved, or of no name, changes nothing", () => {
  const f = shop(item("a", "milk"));
  for (const file of [f, withReserved(f, ["tea"]), withReserved(f, "tea"), withReserved(f, [7, " tea "])]) {
    for (const name of ["milk", "  ", undefined]) assert.equal(forget(file, name), file);
  }
});

test("forget on to-do changes nothing", () => {
  const f = withReserved(todo(item("a", "call mum")), ["milk"]);
  assert.equal(forget(f, "milk"), f);
});

test("forget finds a name that was cut and writes only the readable names", () => {
  const f = withReserved(shop(), ["a".repeat(501), 7, " tea ", "TEA"]);
  assert.deepEqual(forget(f, reservedNames(f)[0]).reserved, ["tea"]);
});

test("the saved text after Clear and forget: reserved comes last, as in the app", () => {
  const cleared = clear(shop(item("a", "milk", true), item("b", "tea", true)));
  assert.equal(serialize(cleared), '{\n  "list": "shopping",\n  "items": [],\n  "reserved": [\n    "milk",\n    "tea"\n  ]\n}\n');
  assert.equal(serialize(forget(forget(cleared, "milk"), "tea")), '{\n  "list": "shopping",\n  "items": [],\n  "reserved": []\n}\n');
});
