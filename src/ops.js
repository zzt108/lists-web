// Pure list logic: no I/O, no clock, no randomness.
// `id` and time arrive through ctx: { now: () => "2026-12-21T06:50:00Z", newId: () => "k3f9a2" }.

/**
 * @typedef {Object} Item
 * @property {string} id
 * @property {string} name
 * @property {boolean} done
 * @property {string} addedBy
 * @property {string} addedAt
 * @property {string|null} doneAt
 * @property {string} [startDate]
 * @property {string|null} [deadline]
 * @property {unknown} [quantity] shopping only: pieces to buy, 2 to 99, no field for one piece; read it with `quantityOf`
 *
 * @typedef {Object} ListFile
 * @property {string} list "shopping" or "todo"
 * @property {Item[]} items
 * @property {unknown} [reserved] shopping only: names bought before, last cleared first; read it with `reservedNames`
 *
 * @typedef {{type:"add", id:string, name:string}
 *   | {type:"toggle", id:string, done?:boolean}
 *   | {type:"rename", id:string, name:string}
 *   | {type:"delete", id:string}
 *   | {type:"clear"}
 *   | {type:"forget", name:string}
 *   | {type:"deadline", id:string, deadline:string|null}
 *   | {type:"quantity", id:string, quantity:number}} Op
 *   `done` of a toggle is the wanted state; it is missing only in a queue of the older version, then the toggle flips.
 *   `forget` is for shopping only: it removes the name from `reserved`, not from the list.
 *   `quantity` is for shopping only: the wanted number, not a difference, so a repeated replay does no harm.
 *
 * @typedef {Object} Ctx
 * @property {() => string} now UTC ISO string without milliseconds
 *
 * @typedef {Object} Result
 * @property {ListFile} file
 * @property {string|null} refused
 */

export const MAX_ITEMS = 99;
export const MAX_RESERVED = 99;
export const MAX_NAME = 500;
export const MAX_QUANTITY = 99;
export const REFUSED_DUPLICATE = "Already on the list";
export const REFUSED_FULL = "List full";

/**
 * Trim and cut to 500 characters; empty becomes null (rejected).
 * @param {unknown} name
 * @returns {string|null}
 */
export function normalizeName(name) {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  // Not between the two halves of an emoji, as in the app.
  const cut = /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(trimmed.slice(MAX_NAME - 1, MAX_NAME + 1)) ? MAX_NAME - 1 : MAX_NAME;
  const text = trimmed.slice(0, cut).trim();
  return text === "" ? null : text;
}

/**
 * True for a real `YYYY-MM-DD` date. Shape first, then a round trip through UTC, because
 * JavaScript rolls 2026-02-30 over to March.
 * @param {unknown} text
 * @returns {boolean}
 */
export function isDate(text) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/**
 * "Due 2026-12-30"; null for no value or anything that is not a real date.
 * @param {unknown} deadline
 * @returns {string|null}
 */
export function dueText(deadline) {
  return isDate(deadline) ? `Due ${deadline}` : null;
}

/** @param {unknown} n @returns {n is number} */
const isQuantity = (n) => Number.isInteger(n) && Number(n) >= 1 && Number(n) <= MAX_QUANTITY;

/**
 * Pieces to buy; a missing field or anything but a whole number from 1 to 99 is one piece. No meaning on a to-do.
 * @param {Item} item
 * @returns {number}
 */
export function quantityOf(item) {
  return isQuantity(item.quantity) ? item.quantity : 1;
}

/** @param {Item} item @returns {Item} */
function withoutQuantity({ quantity, ...rest }) {
  return rest;
}

/**
 * The pieces to show and to say: 1 (no count) on To-do and without a readable name.
 * @param {string} list
 * @param {Item} item
 * @returns {number}
 */
export function shownQuantity(list, item) {
  return list !== "todo" && typeof item.name === "string" && item.name.trim() !== "" ? quantityOf(item) : 1;
}

/**
 * "3× milk"; the name alone without a count to show (then maybe empty).
 * @param {string} list
 * @param {Item} item
 * @returns {string}
 */
export function shownName(list, item) {
  const n = shownQuantity(list, item);
  return n > 1 ? `${n}× ${item.name}` : item.name ?? "";
}

/** @param {string} name */
const key = (name) => name.trim().normalize("NFC").toLowerCase();

/**
 * @param {Item[]} items
 * @param {string} name
 * @returns {Item|undefined} the item with the same name, if any
 */
export function findDuplicate(items, name) {
  const k = key(name);
  return items.find((i) => typeof i.name === "string" && key(i.name) === k); // one without a readable name matches nothing
}

/**
 * @param {Item[]} items
 * @param {string} name
 */
export function isDuplicate(items, name) {
  return findDuplicate(items, name) !== undefined;
}

/**
 * Cleaned like an added name; unreadable ones are skipped and the first of equal names is kept.
 * @param {unknown[]} names
 * @returns {string[]}
 */
function distinctNames(names) {
  /** @type {Map<string, string>} */
  const byKey = new Map();
  for (const entry of names) {
    const name = normalizeName(entry);
    if (name !== null && !byKey.has(key(name))) byKey.set(key(name), name);
  }
  return [...byKey.values()];
}

/**
 * The readable names in the file's `reserved`, last cleared first. A missing or damaged one reads as empty.
 * @param {ListFile} file
 * @returns {string[]}
 */
export function reservedNames(file) {
  return Array.isArray(file.reserved) ? distinctNames(file.reserved) : [];
}

/**
 * What the Reserved section shows: the reserved names that are not on the list.
 * @param {ListFile} file
 * @returns {string[]}
 */
export function visibleReserved(file) {
  // An item without a readable name must not block the section.
  const onList = new Set(file.items.filter((i) => typeof i.name === "string").map((i) => key(i.name)));
  return reservedNames(file).filter((name) => !onList.has(key(name)));
}

/**
 * @param {ListFile} file
 * @param {Op} op
 * @param {Ctx} ctx
 * @returns {Result}
 */
export function applyOp(file, op, ctx) {
  const same = { file, refused: null };
  switch (op.type) {
    case "add": {
      const name = normalizeName(op.name);
      if (name === null) return same;
      // Sent again after a lost answer: this very item is already saved.
      if (file.items.some((i) => i.id === op.id)) return same;
      const dup = findDuplicate(file.items, name);
      if (dup) {
        if (!dup.done) return { file, refused: REFUSED_DUPLICATE };
        // A new purchase: the old count does not come back.
        const again = file.list === "todo" ? (/** @type {Item} */ i) => i : withoutQuantity;
        return {
          file: mapItem(file, dup.id, (i) => ({ ...again(i), done: false, doneAt: null })),
          refused: null,
        };
      }
      if (file.items.length >= MAX_ITEMS) return { file, refused: REFUSED_FULL };
      const at = ctx.now();
      /** @type {Item} */
      const item = { id: op.id, name, done: false, addedBy: "pc", addedAt: at, doneAt: null };
      if (file.list === "todo") {
        item.startDate = at.slice(0, 10);
        item.deadline = null;
      }
      return { file: { ...file, items: [item, ...file.items] }, refused: null };
    }
    case "toggle": {
      const cur = file.items.find((i) => i.id === op.id);
      if (!cur) return same;
      const was = cur.done === true; // a missing field is "not done", as in the app
      const done = op.done ?? !was;
      if (done === was) return same;
      return {
        file: mapItem(file, op.id, (i) => ({ ...i, done, doneAt: done ? ctx.now() : null })),
        refused: null,
      };
    }
    case "rename": {
      const name = normalizeName(op.name);
      if (name === null || !file.items.some((i) => i.id === op.id)) return same;
      return { file: mapItem(file, op.id, (i) => ({ ...i, name })), refused: null };
    }
    case "delete": {
      if (!file.items.some((i) => i.id === op.id)) return same;
      return { file: { ...file, items: file.items.filter((i) => i.id !== op.id) }, refused: null };
    }
    case "clear": {
      const done = file.items.filter((i) => i.done);
      if (done.length === 0) return same;
      const left = { ...file, items: file.items.filter((i) => !i.done) };
      return { file: file.list === "todo" ? left : reserve(left, done.map((i) => i.name)), refused: null };
    }
    case "forget": {
      const name = normalizeName(op.name);
      if (file.list === "todo" || name === null) return same;
      const names = reservedNames(file);
      const reserved = names.filter((n) => key(n) !== key(name));
      return reserved.length === names.length ? same : { file: { ...file, reserved }, refused: null };
    }
    case "deadline": {
      const cur = file.items.find((i) => i.id === op.id);
      if (file.list !== "todo" || !cur) return same;
      if (op.deadline !== null && !isDate(op.deadline)) return same;
      // A missing field counts as null; an unreadable value differs from null, so it can be removed.
      if ((cur.deadline ?? null) === op.deadline) return same;
      return { file: mapItem(file, op.id, (i) => ({ ...i, deadline: op.deadline })), refused: null };
    }
    case "quantity": {
      const cur = file.items.find((i) => i.id === op.id);
      if (file.list === "todo" || !cur || !isQuantity(op.quantity) || op.quantity === quantityOf(cur)) return same;
      const set = (/** @type {Item} */ i) => (op.quantity === 1 ? withoutQuantity(i) : { ...i, quantity: op.quantity });
      return { file: mapItem(file, op.id, set), refused: null };
    }
    default:
      return same;
  }
}

/**
 * @param {ListFile} file
 * @param {string} id
 * @param {(i: Item) => Item} fn
 * @returns {ListFile}
 */
function mapItem(file, id, fn) {
  return { ...file, items: file.items.map((i) => (i.id === id ? fn(i) : i)) };
}

/**
 * Puts the names in front, so an equal name already there is replaced; without a readable name the file stays as it is.
 * @param {ListFile} file
 * @param {unknown[]} names
 * @returns {ListFile}
 */
function reserve(file, names) {
  const added = distinctNames(names);
  if (added.length === 0) return file;
  return { ...file, reserved: distinctNames([...added, ...reservedNames(file)]).slice(0, MAX_RESERVED) };
}

/**
 * Apply ops in order on a fresh file.
 * @param {ListFile} file
 * @param {Op[]} ops
 * @param {Ctx} ctx
 * @returns {{file: ListFile, refused: string[]}}
 */
export function replay(file, ops, ctx) {
  let cur = file;
  /** @type {string[]} */
  const refused = [];
  for (const op of ops) {
    const r = applyOp(cur, op, ctx);
    cur = r.file;
    if (r.refused) refused.push(r.refused);
  }
  return { file: cur, refused };
}

/** @param {ListFile} file */
export function leftCount(file) {
  return file.items.filter((i) => !i.done).length;
}

/**
 * @param {string} list
 * @param {ListFile} file
 */
export function heroText(list, file) {
  return `${leftCount(file)} ${list === "todo" ? "to do" : "to buy"}`;
}

/**
 * The line under the list: only a full list has one.
 * @param {ListFile} file
 * @returns {string|null}
 */
export function totalLine(file) {
  return file.items.length >= MAX_ITEMS ? REFUSED_FULL : null;
}

/**
 * The items as every screen shows them: open ones first, done ones after them, in file order inside
 * both groups. The file keeps its own order, so an unticked item returns to its place.
 * @param {ListFile} file
 * @returns {Item[]}
 */
export function displayItems(file) {
  return [...file.items.filter((i) => !i.done), ...file.items.filter((i) => i.done)];
}

/** @param {ListFile} file */
export function serialize(file) {
  return JSON.stringify(file, null, 2) + "\n";
}

/**
 * @param {string} text
 * @returns {ListFile}
 */
export function parse(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error("List file is not valid JSON");
  }
  if (data === null || typeof data !== "object" || !Array.isArray(data.items)) {
    throw new Error('List file has no "items" array');
  }
  return data;
}
