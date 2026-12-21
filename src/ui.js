// View layer. Item names are untrusted text: everything is built with createElement and
// textContent. No HTML-parsing APIs anywhere (a test greps the sources for them).
//
// Three parts: pure-ish rendering (render, buildRow, statusText), the controller (actions, sync
// state; no DOM) and the DOM binding (event listeners; only this part needs a real browser).

import { heroText, totalLine, leftCount, normalizeName, MAX_ITEMS } from "./ops.js";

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
};

/** Delay before a single click toggles a row, so a double-click can start a rename instead. */
export const CLICK_DELAY_MS = 250;

/** @param {string} list */
const placeholderFor = (list) => (list === "todo" ? "Add a to-do" : "Add an item");
/** @param {string} list */
const doneWord = (list) => (list === "todo" ? "done" : "bought");

/**
 * @param {number} n
 * @returns {string}
 */
export function offlineText(n) {
  return n > 0 ? `Offline, ${n} ${n === 1 ? "change" : "changes"} waiting` : "Offline";
}

/**
 * Status line text: a refused message and/or the sync problem.
 * @param {{ reason?: string|null, refused?: string|null, queueLength?: number }} s
 * @returns {string}
 */
export function statusText({ reason = null, refused = null, queueLength = 0 }) {
  /** @type {string|null} */
  let problem = null;
  if (reason === "auth") problem = TEXT.auth;
  else if (reason === "rate") problem = TEXT.rate;
  else if (reason === "offline") problem = offlineText(queueLength);
  else if (reason === "format") problem = TEXT.format;
  else if (reason === "server") problem = TEXT.server;
  else if (reason === "conflict") problem = TEXT.conflict;
  else if (reason) problem = TEXT.error;
  return [refused, problem].filter(Boolean).join(" · ");
}

/**
 * One list row. Pure: only attributes and text, no listeners (the panel uses event delegation).
 * @param {{ createElement(tag: string): any }} doc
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
  main.setAttribute("aria-label", `${state}, item ${n}: ${item.name}`);
  const name = doc.createElement("span");
  name.className = "name";
  name.textContent = item.name;
  const ring = doc.createElement("span");
  ring.className = "ring";
  main.appendChild(name);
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
  li.appendChild(edit);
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
 */

/**
 * Draw one panel from a store view. While a row is being renamed the item list is left alone,
 * so a background refresh cannot throw away what the user is typing.
 * @param {{ createElement(tag: string): any }} doc
 * @param {string} list
 * @param {PanelEls} els
 * @param {{ file: import("./ops.js").ListFile }} view
 * @param {{ status?: string, editingId?: string|null }} [opts]
 */
export function render(doc, list, els, view, opts = {}) {
  const file = view.file;
  const items = file.items;
  const full = items.length >= MAX_ITEMS;
  const anyDone = items.some((i) => i.done);

  els.hero.textContent = heroText(list, file);
  els.hero.className = items.length > 0 && leftCount(file) === 0 ? "hero all-done" : "hero";

  els.input.disabled = full;
  els.add.disabled = full;
  els.input.setAttribute("placeholder", full ? TEXT.full : placeholderFor(list));
  els.add.setAttribute("aria-label", full ? TEXT.full : TEXT.addItem);

  els.status.textContent = opts.status ?? "";

  if (!opts.editingId) {
    els.items.replaceChildren(...items.map((item, i) => buildRow(doc, list, item, i)));
  }

  els.empty.hidden = items.length > 0;
  els.emptyTitle.textContent = TEXT.emptyTitle;
  els.emptyHint.textContent = TEXT.emptyHint;

  const total = totalLine(list, file);
  els.foot.hidden = total === null;
  els.total.textContent = total ?? "";
  els.clear.hidden = !anyDone;
  const doneCount = items.filter((i) => i.done).length;
  els.clear.setAttribute("aria-label", `Clear ${doneCount} ${doneWord(list)}`);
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
   * @param {string} list
   * @param {{type: string, id?: string, name?: string}} input
   */
  function act(list, input) {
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
    toggle: (/** @type {string} */ list, /** @type {string} */ id) => act(list, { type: "toggle", id }),
    remove: (/** @type {string} */ list, /** @type {string} */ id) => act(list, { type: "delete", id }),
    clear: (/** @type {string} */ list) => act(list, { type: "clear" }),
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
  /** @type {Map<string, any>} one delayed toggle per row */
  const pending = new Map();

  const redraw = () => {
    const { view, status, editingId } = controller.snapshot(list);
    render(doc, list, els, view, { status, editingId });
  };

  const submit = () => {
    if (controller.add(list, els.input.value) !== null) els.input.value = "";
  };
  els.add.addEventListener("click", submit);
  els.input.addEventListener("keydown", (/** @type {KeyboardEvent} */ e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  els.clear.addEventListener("click", () => controller.clear(list));

  /** @param {HTMLElement} li */
  function startEdit(li) {
    const id = li.getAttribute("data-id");
    const item = controller.snapshot(list).view.file.items.find((i) => i.id === id);
    if (!id || !item) return;
    controller.setEditing(list, id);
    const input = doc.createElement("input");
    input.type = "text";
    input.className = "edit-input";
    input.maxLength = 500;
    input.value = item.name;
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

  els.items.addEventListener("click", (/** @type {MouseEvent} */ e) => {
    const target = /** @type {Element} */ (e.target);
    const btn = target.closest("[data-action]");
    const li = target.closest("li");
    if (!btn || !li) return;
    const id = li.getAttribute("data-id");
    if (!id) return;
    const action = btn.getAttribute("data-action");
    if (action === "delete") controller.remove(list, id);
    else if (action === "edit") startEdit(li);
    else if (action === "toggle") {
      if (e.detail > 1) return; // second click of a double-click
      clearTimeout(pending.get(id));
      pending.set(id, setTimeout(() => { pending.delete(id); controller.toggle(list, id); }, CLICK_DELAY_MS));
    }
  });
  els.items.addEventListener("dblclick", (/** @type {MouseEvent} */ e) => {
    const target = /** @type {Element} */ (e.target);
    const li = target.closest("li");
    if (!li || !target.closest('[data-action="toggle"]')) return;
    const id = li.getAttribute("data-id");
    if (id) { clearTimeout(pending.get(id)); pending.delete(id); }
    startEdit(li);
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
