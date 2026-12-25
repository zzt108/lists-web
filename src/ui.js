// View layer. Item names are untrusted text: everything is built with createElement and
// textContent. No HTML-parsing APIs anywhere (a test greps the sources for them).
//
// Three parts: pure-ish rendering (render, buildRow, statusText), the controller (actions, sync
// state; no DOM) and the DOM binding (event listeners; only this part needs a real browser).

import { heroText, totalLine, displayItems, leftCount, normalizeName, isDate, dueText, visibleReserved, quantityOf, shownQuantity, shownName, MAX_ITEMS, MAX_QUANTITY } from "./ops.js";

export const TEXT = {
  emptyTitle: "Start your list",
  emptyHint: "Type a name above and press Add to add the first item",
  auth: "Sign in to GitHub",
  rate: "GitHub is busy, retrying later",
  format: "File format not recognised",
  server: "GitHub is not answering, retrying later",
  conflict: "Could not save, will retry",
  error: "Could not save, will retry",
  addItem: "Add item",
  full: "List full",
  save: "Save",
  noDeadline: "No deadline",
  noName: "no name",
  cancel: "Cancel",
  oneLess: "One less",
  oneMore: "One more",
};

/** The dates the deadline editor offers. */
export const MIN_DATE = "1900-01-01";
export const MAX_DATE = "2100-12-31";

/** The same path as the app's `ic_calendar.xml`; inline, because the policy blocks image files. */
const CALENDAR_PATH = "M3.5,4.5L16.5,4.5L16.5,17L3.5,17ZM3.5,8.5L16.5,8.5M7,2.5L7,6M13,2.5L13,6";
const SVG_NS = "http://www.w3.org/2000/svg";

/** Delay before a single click toggles a row, so a double-click can start a rename instead. */
export const CLICK_DELAY_MS = 250;

/** The longest time a mouse press holds back a redraw, in case its release never arrives. */
const MAX_PRESS_MS = 5000;

/** @param {string} text */
const isPickable = (text) => isDate(text) && text >= MIN_DATE && text <= MAX_DATE;

/** @param {string} list */
const placeholderFor = (list) => (list === "todo" ? "Add a to-do" : "Add an item");
/**
 * What the button does, for screen readers.
 * @param {string} list
 * @param {number} n
 */
const clearLabel = (list, n) => (list === "todo" ? `Clear ${n} done` : `Put away ${n} bought to Reserved`);

/**
 * @param {number} n
 * @returns {string}
 */
export function offlineText(n) {
  return withWaiting("Offline", n);
}

/**
 * The problem, and how many changes are not saved yet because of it.
 * @param {string} problem
 * @param {number} n
 */
const withWaiting = (problem, n) => (n > 0 ? `${problem}, ${n} ${n === 1 ? "change" : "changes"} waiting` : problem);

/**
 * Status line text: a refused message and/or the sync problem.
 * @param {{ reason?: string|null, refused?: string|null, queueLength?: number }} s
 * @returns {string}
 */
export function statusText({ reason = null, refused = null, queueLength = 0 }) {
  /** @type {string|null} */
  let problem = null;
  if (reason === "auth") problem = withWaiting(TEXT.auth, queueLength);
  else if (reason === "rate") problem = TEXT.rate;
  else if (reason === "offline") problem = offlineText(queueLength);
  else if (reason === "format") problem = TEXT.format;
  else if (reason === "server") problem = TEXT.server;
  else if (reason === "conflict") problem = TEXT.conflict;
  else if (reason) problem = TEXT.error;
  return [refused, problem].filter(Boolean).join(" · ");
}

/** @param {{ createElementNS(ns: string, tag: string): any }} doc */
function calendarIcon(doc) {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "cal");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", CALENDAR_PATH);
  svg.appendChild(path);
  return svg;
}

/**
 * One list row. Pure: only attributes and text, no listeners (the panel uses event delegation).
 * To-do rows also get the due text and the calendar button, open Shopping rows the ± button.
 * @param {{ createElement(tag: string): any, createElementNS(ns: string, tag: string): any }} doc
 * @param {string} list
 * @param {import("./ops.js").Item} item
 * @param {number} index 0-based
 */
export function buildRow(doc, list, item, index) {
  const n = index + 1;
  const li = doc.createElement("li");
  li.className = item.done ? "row done" : "row";
  li.setAttribute("data-id", item.id);

  const main = doc.createElement("button");
  main.className = "row-main";
  main.setAttribute("type", "button");
  main.setAttribute("data-action", "toggle");
  main.setAttribute("aria-pressed", item.done ? "true" : "false");
  const state = item.done ? (list === "todo" ? "Done" : "Bought") : list === "todo" ? "Not done" : "Not bought";
  const due = list === "todo" ? dueText(item.deadline) : null;
  const dueLabel = due === null ? "" : `, ${due.charAt(0).toLowerCase()}${due.slice(1)}`;
  const quantity = shownQuantity(list, item);
  const pieces = quantity > 1 ? `, ${quantity} pieces` : "";
  main.setAttribute("aria-label", `${state}, item ${n}: ${item.name ?? TEXT.noName}${dueLabel}${pieces}`);
  const name = doc.createElement("span");
  name.className = "name";
  name.textContent = shownName(list, item);
  const ring = doc.createElement("span");
  ring.className = "ring";
  if (due === null) {
    main.appendChild(name);
  } else {
    const label = doc.createElement("span");
    label.className = "label";
    const line = doc.createElement("span");
    line.className = "due";
    // the date is its own span so a narrow row wraps before it, not at one of its hyphens
    line.textContent = "Due ";
    const date = doc.createElement("span");
    date.className = "date";
    date.textContent = due.slice("Due ".length);
    line.appendChild(date);
    label.appendChild(name);
    label.appendChild(line);
    main.appendChild(label);
  }
  main.appendChild(ring);

  const edit = doc.createElement("button");
  edit.className = "icon-btn";
  edit.setAttribute("type", "button");
  edit.setAttribute("data-action", "edit");
  edit.setAttribute("aria-label", `Rename item ${n}`);
  edit.textContent = "\u270E";

  const del = doc.createElement("button");
  del.className = "icon-btn";
  del.setAttribute("type", "button");
  del.setAttribute("data-action", "delete");
  del.setAttribute("aria-label", `Delete item ${n}`);
  del.textContent = "\u00D7";

  li.appendChild(main);
  if (list === "todo") {
    const calendar = doc.createElement("button");
    calendar.className = "icon-btn";
    calendar.setAttribute("type", "button");
    calendar.setAttribute("data-action", "deadline");
    calendar.setAttribute("aria-label", `${item.deadline != null ? "Change" : "Set"} deadline, item ${n}`);
    calendar.appendChild(calendarIcon(doc));
    li.appendChild(calendar);
  } else if (!item.done) {
    const count = doc.createElement("button");
    count.className = "icon-btn";
    count.setAttribute("type", "button");
    count.setAttribute("data-action", "quantity");
    count.setAttribute("aria-label", `Change quantity, item ${n}`);
    count.textContent = "\u00B1";
    li.appendChild(count);
  }
  li.appendChild(edit);
  li.appendChild(del);
  return li;
}

/**
 * One row of the Reserved section: the name puts it back on the list, the button at the end deletes it.
 * Pure, like `buildRow`.
 * @param {{ createElement(tag: string): any }} doc
 * @param {string} name
 * @param {boolean} full the list takes no more items, so only deleting works
 */
function buildReservedRow(doc, name, full) {
  const li = doc.createElement("li");
  li.className = "row";
  li.setAttribute("data-name", name);

  const back = doc.createElement("button");
  back.className = "row-main put-back";
  back.setAttribute("type", "button");
  back.setAttribute("data-action", "put-back");
  back.setAttribute("aria-label", `Put back ${name}`);
  back.disabled = full;
  const plus = doc.createElement("span");
  plus.className = "plus";
  plus.textContent = "+";
  const text = doc.createElement("span");
  text.className = "name";
  text.textContent = name;
  back.appendChild(plus);
  back.appendChild(text);

  const del = doc.createElement("button");
  del.className = "icon-btn";
  del.setAttribute("type", "button");
  del.setAttribute("data-action", "forget");
  del.setAttribute("aria-label", `Delete ${name} from Reserved`);
  del.textContent = "\u00D7";

  li.appendChild(back);
  li.appendChild(del);
  return li;
}

/**
 * @typedef {Object} PanelEls
 * @property {any} hero
 * @property {any} input
 * @property {any} add
 * @property {any} status
 * @property {any} items
 * @property {any} empty
 * @property {any} emptyTitle
 * @property {any} emptyHint
 * @property {any} foot
 * @property {any} total
 * @property {any} clear
 * @property {any} reserved the Reserved section; it and its parts are null on To-do
 * @property {any} reservedHead
 * @property {any} reservedTitle
 * @property {any} reservedItems
 */

/**
 * Draw one panel from a store view. While a row is being edited (name, deadline or quantity) the item list
 * is left alone, so a background refresh cannot throw away what the user is typing. `keepRows`
 * leaves it alone too, and `keepReserved` the Reserved section.
 * @param {{ createElement(tag: string): any, createElementNS(ns: string, tag: string): any }} doc
 * @param {string} list
 * @param {PanelEls} els
 * @param {{ file: import("./ops.js").ListFile }} view
 * @param {{ status?: string, editingId?: string|null, keepRows?: boolean, keepReserved?: boolean }} [opts]
 */
export function render(doc, list, els, view, opts = {}) {
  const file = view.file;
  const items = displayItems(file);
  const full = items.length >= MAX_ITEMS;
  const doneCount = items.length - leftCount(file);
  const total = totalLine(file);

  els.hero.textContent = heroText(list, file);
  els.hero.className = items.length > 0 && leftCount(file) === 0 ? "hero all-done" : "hero";

  els.input.disabled = full;
  els.add.disabled = full;
  els.input.setAttribute("placeholder", full ? TEXT.full : placeholderFor(list));
  els.add.setAttribute("aria-label", full ? TEXT.full : TEXT.addItem);

  els.status.textContent = opts.status ?? "";

  if (!opts.editingId && !opts.keepRows) {
    els.items.replaceChildren(...items.map((item, i) => buildRow(doc, list, item, i)));
    // With the rows, because these two also move what is below them.
    els.empty.hidden = items.length > 0;
    els.foot.hidden = total === null && doneCount === 0;
  }
  if (els.reserved && !opts.keepReserved) {
    const names = visibleReserved(file);
    els.reserved.hidden = names.length === 0;
    els.reservedTitle.textContent = `Reserved (${names.length})`;
    els.reservedItems.replaceChildren(...names.map((name) => buildReservedRow(doc, name, full)));
  }

  els.emptyTitle.textContent = TEXT.emptyTitle;
  els.emptyHint.textContent = TEXT.emptyHint;

  els.total.textContent = total ?? "";
  els.clear.hidden = doneCount === 0;
  els.clear.setAttribute("aria-label", clearLabel(list, doneCount));
}

/**
 * Actions and sync state for all lists. No DOM here: `onChange(list)` tells the view to redraw.
 * @param {Object} deps
 * @param {ReturnType<typeof import("./store.js").createStore>} deps.store
 * @param {(list: string) => void} deps.onChange
 * @param {() => void} [deps.onAuth] called when a sync answers "auth"
 * @param {string[]} [deps.lists]
 */
export function createController({ store, onChange, onAuth = () => {}, lists = ["shopping", "todo"] }) {
  /** @type {Record<string, { reason: string|null, notice: string|null, running: Promise<void>|null, again: boolean, editingId: string|null }>} */
  const state = {};
  for (const l of lists) state[l] = { reason: null, notice: null, running: null, again: false, editingId: null };

  /** @param {string} list */
  async function syncOnce(list) {
    const s = state[list];
    try {
      const r = await store.sync(list);
      if (r.ok) {
        s.reason = null;
        s.notice = r.refused[0] ?? null;
      } else {
        s.reason = r.reason;
      }
    } catch {
      s.reason = "error";
    }
    onChange(list);
    if (s.reason === "auth") onAuth();
  }

  /**
   * Syncs of one list never overlap; a request during a running sync runs once more afterwards.
   * @param {string} list
   * @returns {Promise<void>}
   */
  function sync(list) {
    const s = state[list];
    if (s.running) {
      s.again = true;
      return s.running;
    }
    s.running = (async () => {
      try {
        do {
          s.again = false;
          await syncOnce(list);
        } while (s.again);
      } finally {
        s.running = null;
      }
    })();
    return s.running;
  }

  /**
   * Any change closes an open editor, so the rows are redrawn.
   * @param {string} list
   * @param {{type: string, id?: string, name?: string, done?: boolean, deadline?: string|null, quantity?: number}} input
   */
  function act(list, input) {
    state[list].editingId = null;
    state[list].notice = null;
    store.enqueue(list, input);
    onChange(list);
    return sync(list);
  }

  /** @param {string} list */
  function snapshot(list) {
    const view = store.getView(list);
    const s = state[list];
    const status = statusText({
      reason: s.reason,
      refused: view.refused[0] ?? s.notice,
      queueLength: view.queue.length,
    });
    return { view, status, editingId: s.editingId };
  }

  return {
    snapshot,
    sync,
    /** Flush the queue and re-read every list. */
    refreshAll: () => Promise.all(lists.map(sync)),
    /**
     * @param {string} list
     * @param {string} text
     * @returns {Promise<void>|null} null when nothing was sent (empty text or full list)
     */
    add(list, text) {
      const name = normalizeName(text);
      if (name === null) return null;
      if (store.getView(list).file.items.length >= MAX_ITEMS) return null;
      return act(list, { type: "add", name });
    },
    /**
     * @param {string} list
     * @param {string} id
     * @param {boolean} done the state the clicked row asks for
     */
    toggle: (list, id, done) => act(list, { type: "toggle", id, done }),
    remove: (/** @type {string} */ list, /** @type {string} */ id) => act(list, { type: "delete", id }),
    clear: (/** @type {string} */ list) => act(list, { type: "clear" }),
    /** Delete a name from Reserved. Putting one back is a normal `add`. */
    forget: (/** @type {string} */ list, /** @type {string} */ name) => act(list, { type: "forget", name }),
    /**
     * Rename; an empty or unchanged name just leaves edit mode.
     * @param {string} list
     * @param {string} id
     * @param {string} text
     * @returns {Promise<void>|null}
     */
    rename(list, id, text) {
      state[list].editingId = null;
      const name = normalizeName(text);
      const current = store.getView(list).file.items.find((i) => i.id === id);
      if (name === null || !current || current.name === name) {
        onChange(list);
        return null;
      }
      return act(list, { type: "rename", id, name });
    },
    /**
     * Set or remove (null) a deadline; an unchanged or unusable value just leaves edit mode.
     * @param {string} list
     * @param {string} id
     * @param {string|null} deadline
     * @returns {Promise<void>|null}
     */
    setDeadline(list, id, deadline) {
      state[list].editingId = null;
      const current = store.getView(list).file.items.find((i) => i.id === id);
      const usable = deadline === null || isPickable(deadline);
      if (!usable || !current || (current.deadline ?? null) === deadline) {
        onChange(list);
        return null;
      }
      return act(list, { type: "deadline", id, deadline });
    },
    /**
     * Set the pieces to buy; the number the editor opened with just leaves edit mode.
     * Not compared with the current one: a picked number that a sync has brought meanwhile is still the user's choice.
     * @param {string} list
     * @param {string} id
     * @param {number} quantity
     * @param {number} opened
     * @returns {Promise<void>|null}
     */
    setQuantity(list, id, quantity, opened) {
      state[list].editingId = null;
      const current = store.getView(list).file.items.find((i) => i.id === id);
      if (!current || quantity === opened) {
        onChange(list);
        return null;
      }
      return act(list, { type: "quantity", id, quantity });
    },
    /**
     * @param {string} list
     * @param {string|null} id
     */
    setEditing(list, id) {
      state[list].editingId = id;
    },
    /** @param {string} list */
    cancelEdit(list) {
      state[list].editingId = null;
      onChange(list);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// DOM binding (browser only)

/**
 * @param {ParentNode} root a panel element
 * @returns {PanelEls}
 */
export function findPanelElements(root) {
  const q = (/** @type {string} */ role) => /** @type {any} */ (root.querySelector(`[data-role="${role}"]`));
  return {
    hero: q("hero"), input: q("input"), add: q("add"), status: q("status"), items: q("items"),
    empty: q("empty"), emptyTitle: q("empty-title"), emptyHint: q("empty-hint"),
    foot: q("foot"), total: q("total"), clear: q("clear"),
    reserved: q("reserved"), reservedHead: q("reserved-head"),
    reservedTitle: q("reserved-title"), reservedItems: q("reserved-items"),
  };
}

/**
 * Wire one panel's events. Event delegation on the item list, so a redraw needs no re-binding.
 * @param {Document} doc
 * @param {string} list
 * @param {HTMLElement} root
 * @param {ReturnType<typeof createController>} controller
 */
export function bindPanel(doc, list, root, controller) {
  const els = findPanelElements(root);
  /** @type {Map<string, { timer: any, done: boolean }>} one delayed toggle per row, with the state it asks for */
  const pending = new Map();

  /** @param {string|null} id @returns {any} */
  const rowOf = (id) => Array.from(els.items.children).find((/** @type {any} */ li) => li.getAttribute("data-id") === id);

  /** The row buttons that open an editor and get the focus back from it. */
  const OPENERS = ["deadline", "quantity"];

  /** Focus the row's calendar or ± button; the add box when the row, or its button, is gone. */
  const focusOpener = (/** @type {string} */ id, /** @type {string} */ action) => {
    const button = Array.from(rowOf(id)?.children ?? []).find((/** @type {any} */ c) => c.getAttribute("data-action") === action);
    /** @type {any} */ (button ?? els.input).focus();
  };

  /** Where the focus is in the Reserved section (index -1: the header); null when it is elsewhere. */
  const reservedFocus = () => {
    const active = /** @type {any} */ (doc.activeElement);
    if (!els.reserved || !active) return null;
    if (active === els.reservedHead) return { index: -1, name: null, action: null };
    const li = active.closest?.("li");
    const index = Array.from(els.reservedItems.children).indexOf(li);
    if (index < 0) return null;
    return { index, name: li.getAttribute("data-name"), action: active.getAttribute("data-action") };
  };

  /**
   * Focus the same name again, else the row that took its place, else the header. Without a section it
   * is the add box, or the first item when a full list disables that.
   * @param {{ index: number, name: string|null, action: string|null }} was
   */
  const focusReserved = ({ index, name, action }) => {
    const rows = /** @type {any[]} */ (Array.from(els.reservedItems.children));
    const row = rows.find((li) => li.getAttribute("data-name") === name) ?? rows[index];
    const usable = /** @type {any[]} */ (Array.from(row?.children ?? [])).filter((b) => !b.disabled);
    const button = usable.find((b) => b.getAttribute("data-action") === action) ?? usable[0];
    const outside = els.input.disabled ? els.items.children[0].children[0] : els.input;
    (button ?? (els.reserved.hidden ? outside : els.reservedHead)).focus();
  };

  /** The items the rows were last built from; null when a row holds an editor. @type {string|null} */
  let drawn = null;
  /** The same for the Reserved section: it can change while the items stay the same. @type {string|null} */
  let drawnReserved = null;
  /** The mouse button is down on the list or on Reserved: new rows now would swallow the click. */
  let pressed = false;
  let stale = false;
  /** @type {any} */
  let releaseTimer;

  /** End of a mouse press: draw what was held back. */
  const release = () => {
    clearTimeout(releaseTimer);
    pressed = false;
    if (stale) redraw();
  };

  const redraw = () => {
    const { view, status, editingId } = controller.snapshot(list);
    const items = JSON.stringify(view.file.items);
    const reserved = JSON.stringify([visibleReserved(view.file), view.file.items.length >= MAX_ITEMS]);
    const keepRows = editingId !== null || pressed || items === drawn;
    const keepReserved = pressed || reserved === drawnReserved;
    stale = pressed && ((editingId === null && items !== drawn) || reserved !== drawnReserved);
    if (!keepRows) drawn = items;
    if (!keepReserved) drawnReserved = reserved;
    // A redraw replaces the rows: keep a keyboard user on the calendar or ± button they were on.
    const active = /** @type {any} */ (doc.activeElement);
    const opener = active?.getAttribute?.("data-action");
    const kept = !keepRows && OPENERS.includes(opener) ? active.closest("li") : null;
    const keptId = kept && rowOf(kept.getAttribute("data-id")) === kept ? kept.getAttribute("data-id") : null;
    const keptReserved = keepReserved ? null : reservedFocus();
    render(doc, list, els, view, { status, editingId, keepRows, keepReserved });
    if (keptId) focusOpener(keptId, opener);
    if (keptReserved) focusReserved(keptReserved);
  };

  const submit = () => {
    runWaitingToggles(); // first, so that a name ticked a moment ago is unticked and not refused
    if (controller.add(list, els.input.value) !== null) els.input.value = "";
  };
  els.add.addEventListener("click", submit);
  els.input.addEventListener("keydown", (/** @type {KeyboardEvent} */ e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      if (!e.repeat) submit(); // the Enter that closed an editor may still be held
    }
  });
  els.clear.addEventListener("click", (/** @type {MouseEvent} */ e) => {
    if (e.detail > 1) return; // the second click of a double-click on the × of the last row, whose place Clear took
    runWaitingToggles(); // first, so that Clear also takes the rows ticked a moment ago
    controller.clear(list);
  });

  // The timers end with the page; the queue is stored at once and sent on the next visit.
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") runWaitingToggles();
  });
  doc.defaultView?.addEventListener("pagehide", runWaitingToggles);

  /** Run the delayed toggles now: a late one would close an editor opened meanwhile, or miss a Clear. */
  function runWaitingToggles() {
    const toggles = [...pending];
    for (const [, { timer }] of toggles) clearTimeout(timer);
    pending.clear();
    for (const [id, { done }] of toggles) controller.toggle(list, id, done);
  }

  /**
   * Run the waiting toggles and close an open editor, then mark this row as edited. Closing redraws
   * the rows, so the row is looked up by its id afterwards.
   * @param {string} id
   * @param {(item: import("./ops.js").Item) => boolean} [allowed] checked after the toggles
   */
  function openEditor(id, allowed = () => true) {
    runWaitingToggles();
    if (controller.snapshot(list).editingId) controller.cancelEdit(list);
    const items = displayItems(controller.snapshot(list).view.file);
    const index = items.findIndex((i) => i.id === id);
    const li = rowOf(id);
    if (index < 0 || !li || !allowed(items[index])) return null;
    controller.setEditing(list, id);
    drawn = null; // the caller replaces the row's content
    return { li, item: items[index], n: index + 1 };
  }

  /** @param {string} id */
  function startEdit(id) {
    const open = openEditor(id);
    if (!open) return;
    const { li, item } = open;
    const input = doc.createElement("input");
    input.type = "text";
    input.className = "edit-input";
    input.maxLength = 500;
    input.value = item.name ?? "";
    input.setAttribute("aria-label", "Rename item");
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        controller.rename(list, id, input.value);
      } else if (e.key === "Escape") {
        e.preventDefault();
        controller.cancelEdit(list);
      }
    });
    input.addEventListener("blur", () => {
      if (controller.snapshot(list).editingId === id) controller.cancelEdit(list);
    });
    li.replaceChildren(input);
    input.focus();
    input.select();
  }

  /**
   * What the deadline and the quantity editor share: the box, its text buttons, and closing with Cancel,
   * Escape or a change, which gives the focus back to the button that opened the editor.
   * @param {string} id
   * @param {string} action the `data-action` of that button
   */
  function editorFrame(id, action) {
    const box = doc.createElement("div");
    box.className = `${action}-edit`;
    const button = (/** @type {string} */ text, /** @type {() => void} */ onClick) => {
      const b = doc.createElement("button");
      b.className = "edit-btn";
      b.setAttribute("type", "button");
      b.textContent = text;
      b.addEventListener("click", () => {
        release(); // the press is over: closing the editor must draw the row before it gets the focus
        onClick();
      });
      return b;
    };
    const close = (/** @type {() => void} */ change) => {
      moved = true;
      change();
      focusOpener(id, action);
    };
    const cancel = () => close(() => controller.cancelEdit(list));
    box.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      }
    });
    return { box, button, close, cancel };
  }

  /** @param {string} id */
  function startDeadline(id) {
    const open = openEditor(id);
    if (!open) return;
    const { li, item, n } = open;
    const { box, button, close, cancel } = editorFrame(id, "deadline");

    const input = doc.createElement("input");
    input.type = "date";
    input.className = "date-input";
    input.min = MIN_DATE;
    input.max = MAX_DATE;
    const stored = item.deadline;
    input.value = typeof stored === "string" && isPickable(stored) ? stored : "";
    input.setAttribute("aria-label", `Deadline, item ${n}: ${item.name ?? TEXT.noName}`);

    const finish = (/** @type {string|null} */ deadline) => close(() => controller.setDeadline(list, id, deadline));
    const save = () => {
      if (canSave()) finish(input.value);
    };
    // An unchanged date cannot be saved: closing would look like a save.
    const canSave = () => isPickable(input.value) && input.value !== stored;

    const saveButton = button(TEXT.save, save);
    const update = () => { saveButton.disabled = !canSave(); };
    input.addEventListener("input", update);
    input.addEventListener("change", update);
    update();
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        if (!e.repeat) save(); // the Enter that opened the editor may still be held
      }
    });

    box.appendChild(input);
    box.appendChild(saveButton);
    if (stored != null) box.appendChild(button(TEXT.noDeadline, () => finish(null)));
    box.appendChild(button(TEXT.cancel, cancel));
    li.replaceChildren(box);
    input.focus();
  }

  /** @param {string} id */
  function startQuantity(id) {
    const open = openEditor(id, (item) => !item.done); // a waiting tick may have bought it just now
    if (!open) return;
    const { li, item, n } = open;
    const { box, button, close, cancel } = editorFrame(id, "quantity");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", `Quantity, item ${n}: ${item.name ?? TEXT.noName}`);

    const opened = quantityOf(item);
    let picked = opened;
    const number = doc.createElement("span");
    number.className = "count";
    number.setAttribute("aria-live", "polite");
    const step = (/** @type {string} */ text, /** @type {string} */ label, /** @type {number} */ by) => {
      const b = button(text, () => {
        picked = Math.min(MAX_QUANTITY, Math.max(1, picked + by));
        update();
      });
      b.className = "step-btn";
      b.setAttribute("aria-label", label);
      return b;
    };
    const minus = step("\u2212", TEXT.oneLess, -1);
    const plus = step("+", TEXT.oneMore, 1);
    const saveButton = button(TEXT.save, () => close(() => controller.setQuantity(list, id, picked, opened)));
    const update = () => {
      number.textContent = String(picked);
      // Not `disabled`: that would take the keyboard focus away.
      minus.setAttribute("aria-disabled", String(picked === 1));
      plus.setAttribute("aria-disabled", String(picked === MAX_QUANTITY));
      // Against the count at opening: a sync meanwhile must not turn an untouched number into a change.
      saveButton.disabled = picked === opened;
    };
    update();
    // The Enter that opened the editor may still be held, and one press is one step.
    box.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.repeat) e.preventDefault();
    });

    for (const part of [minus, number, plus, saveButton, button(TEXT.cancel, cancel)]) box.appendChild(part);
    li.replaceChildren(box);
    plus.focus();
  }

  // The row of the last first click. A slow double-click can have its second click on the next row,
  // because the ticked one has moved to the end by then.
  /** @type {string | null} */
  let clickedId = null;
  els.items.addEventListener("click", (/** @type {MouseEvent} */ e) => {
    const target = /** @type {Element} */ (e.target);
    const btn = target.closest("[data-action]");
    const li = target.closest("li");
    if (!btn || !li) return;
    const id = li.getAttribute("data-id");
    if (!id) return;
    if (!(e.detail > 1)) clickedId = id;
    release(); // the rows held back during the press, before an editor opens in one of them
    const action = btn.getAttribute("data-action");
    if (action === "delete") {
      if (e.detail > 1) return; // second click of a double-click: the next row may have moved into the place
      controller.remove(list, id);
    } else if (action === "edit") startEdit(id);
    else if (action === "deadline") startDeadline(id);
    else if (action === "quantity") {
      moved = true;
      startQuantity(id);
    }
    else if (action === "toggle") {
      if (e.detail > 1) return; // second click of a double-click
      // From the clicked button itself: the rows may have been redrawn since the user saw it.
      const done = btn.getAttribute("aria-pressed") !== "true";
      clearTimeout(pending.get(id)?.timer);
      const timer = setTimeout(() => { pending.delete(id); controller.toggle(list, id, done); }, CLICK_DELAY_MS);
      pending.set(id, { timer, done });
    }
  });
  // A click in Reserved, also on its header, moves the page. So the second click of a double-click hits
  // something else: another name, the header, or even Clear or a delete button of the list. It does nothing.
  // The same for a click that opens or closes the quantity editor, which changes what is under the mouse.
  let moved = false;
  for (const type of els.reserved ? ["mousedown", "click", "dblclick"] : []) {
    doc.addEventListener(type, (/** @type {any} */ e) => {
      if (e.detail < 2) moved = false;
      if (!moved) return;
      e.preventDefault(); // on mousedown it also keeps the focus where the redraw put it
      e.stopPropagation();
    }, true);
  }
  els.reserved?.addEventListener("click", (/** @type {MouseEvent} */ e) => {
    const btn = /** @type {any} */ (e.target).closest("[data-action]");
    const name = btn?.closest("li")?.getAttribute("data-name");
    if (e.detail > 1) { // second click of a double-click that began on the header or outside the section
      e.preventDefault(); // the header does not open or close again
      (btn ?? els.reservedHead).focus();
      release();
      return;
    }
    moved = true;
    (btn ?? els.reservedHead).focus(); // not every browser does this on a click; the redraw moves the focus on from here
    if (!name) return; // the header: the browser opens and closes the section
    release();
    if (btn.getAttribute("data-action") === "forget") controller.forget(list, name);
    else controller.add(list, name);
  });
  // A held Enter would go on with the next name, because the focus moves there.
  els.reserved?.addEventListener("keydown", (/** @type {KeyboardEvent} */ e) => {
    if (e.key === "Enter" && e.repeat) e.preventDefault();
  });
  // New rows between press and release would swallow the click, whether a sync or a rename closing on
  // blur draws them. So they wait for the click, which comes right after mouseup.
  const press = (/** @type {MouseEvent} */ e) => {
    if (e.button !== 0) return;
    pressed = true;
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(release, MAX_PRESS_MS);
  };
  els.items.addEventListener("mousedown", press);
  els.reserved?.addEventListener("mousedown", press);
  doc.addEventListener("mouseup", () => {
    if (!pressed) return;
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(release, 0);
  });
  // A held Enter that saved or cancelled lands on the calendar or ± button: it must not open the editor again.
  els.items.addEventListener("keydown", (/** @type {KeyboardEvent} */ e) => {
    const action = /** @type {Element} */ (e.target).closest("[data-action]")?.getAttribute("data-action") ?? "";
    if (e.key === "Enter" && e.repeat && OPENERS.includes(action)) e.preventDefault();
  });
  els.items.addEventListener("dblclick", (/** @type {MouseEvent} */ e) => {
    const target = /** @type {Element} */ (e.target);
    const li = target.closest("li");
    if (!li || !target.closest('[data-action="toggle"]')) return;
    const id = li.getAttribute("data-id");
    if (!id || id !== clickedId) return;
    clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
    startEdit(id);
  });

  return redraw;
}

/**
 * Tabs for the narrow layout: the CSS shows the panel named in body[data-tab].
 * @param {Document} doc
 */
export function bindTabs(doc) {
  const tabs = /** @type {HTMLElement[]} */ ([...doc.querySelectorAll("[data-tab]")].filter((el) => el.getAttribute("role") === "tab"));
  /** @param {HTMLElement} tab */
  function select(tab) {
    doc.body.setAttribute("data-tab", tab.getAttribute("data-tab") ?? "shopping");
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.setAttribute("tabindex", on ? "0" : "-1");
    }
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
      select(next);
      next.focus();
    });
  });
}
