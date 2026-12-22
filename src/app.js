// Wiring: token dialog, store, controller, panels and refresh triggers. All environment pieces
// (storage, client factory, clock, ids, lock) are parameters, so main.js passes the real ones and
// the developer-only page under test/manual passes a fake client. The token is never logged,
// never put in the page and only handed to makeClient.

import { createStore } from "./store.js";
import { AuthError } from "./github.js";
import { createController, bindPanel, bindTabs } from "./ui.js";

export const TOKEN_KEY = "lists.token";
export const LISTS = ["shopping", "todo"];
export const REFRESH_MS = 30_000;
const MIN_GAP_MS = 1_000; // focus and visibilitychange often fire together

/** @typedef {{ pr: number, commit: string, builtAt: string }} VersionInfo */

/**
 * The version line, with the publish time in the browser's time zone.
 * @param {VersionInfo|null} info
 * @returns {string} "Version dev" when the page was not published by GitHub Pages
 */
export function versionText(info) {
  const built = new Date(info?.builtAt ?? "");
  if (!info || !/^[0-9a-f]{7,}$/.test(info.commit) || Number.isNaN(built.getTime())) return "Version dev";
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const date = [built.getFullYear(), two(built.getMonth() + 1), two(built.getDate())].join("-");
  return `Version pr${info.pr}-${info.commit.slice(0, 7)} built ${date} ${two(built.getHours())}:${two(built.getMinutes())}`;
}

/**
 * @param {Object} env
 * @param {Document} env.document
 * @param {Window} env.window
 * @param {{ getItem(k: string): string|null, setItem(k: string, v: string): void, removeItem(k: string): void }} env.storage
 * @param {(token: string) => { getFile: Function, putFile: Function }} env.makeClient
 * @param {() => string} env.now
 * @param {() => string} env.newId
 * @param {<T>(name: string, fn: () => Promise<T>) => Promise<T>} [env.lock]
 * @param {() => Promise<VersionInfo>} [env.loadVersion] fails when the page was not published by GitHub Pages
 */
export function startApp({ document: doc, window: win, storage, makeClient, now, newId, lock, loadVersion }) {
  /** @type {ReturnType<typeof makeClient>|null} */
  let client = null;
  const loadClient = () => {
    const token = storage.getItem(TOKEN_KEY);
    client = token ? makeClient(token) : null;
  };
  const needClient = () => {
    if (!client) throw new AuthError(401); // no token: same path as a wrong token, cache stays
    return client;
  };
  const store = createStore({
    client: {
      getFile: (...a) => needClient().getFile(...a),
      putFile: (...a) => needClient().putFile(...a),
    },
    storage,
    now,
    newId,
    lock,
  });
  loadClient();

  const tokenSection = /** @type {HTMLElement} */ (doc.getElementById("token-section"));
  const tokenInput = /** @type {HTMLInputElement} */ (doc.getElementById("token-input"));
  const tokenMessage = /** @type {HTMLElement} */ (doc.getElementById("token-message"));

  /** @param {string} message */
  function showTokenDialog(message) {
    tokenMessage.textContent = message;
    if (tokenSection.hidden) {
      tokenSection.hidden = false;
      tokenInput.focus();
    }
  }

  /** @type {Record<string, () => void>} */
  const redraws = {};
  const controller = createController({
    store,
    lists: LISTS,
    onChange: (list) => redraws[list]?.(),
    onAuth: () => showTokenDialog(storage.getItem(TOKEN_KEY) ? "GitHub did not accept the token." : ""),
  });

  for (const list of LISTS) {
    const root = /** @type {HTMLElement} */ (doc.querySelector(`[data-list="${list}"]`));
    redraws[list] = bindPanel(doc, list, root, controller);
    redraws[list](); // cached state at once, before any network answer
  }
  bindTabs(doc);

  if (!storage.getItem(TOKEN_KEY)) showTokenDialog("");

  doc.getElementById("token-save")?.addEventListener("click", saveToken);
  tokenInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") saveToken();
  });
  function saveToken() {
    const token = tokenInput.value.trim();
    if (!token) {
      tokenMessage.textContent = "Paste your token first.";
      return;
    }
    storage.setItem(TOKEN_KEY, token);
    tokenInput.value = "";
    tokenMessage.textContent = "";
    tokenSection.hidden = true;
    loadClient();
    refresh(true);
  }
  doc.getElementById("forget-token")?.addEventListener("click", () => {
    storage.removeItem(TOKEN_KEY);
    tokenInput.value = "";
    loadClient();
    tokenSection.hidden = true; // showTokenDialog re-opens it and focuses the box
    showTokenDialog("");
    refresh(true); // no token: every list shows "Sign in to GitHub", cached items stay
  });

  let last = 0;
  /** @param {boolean} [force] */
  function refresh(force = false) {
    const t = Date.now();
    if (!force && t - last < MIN_GAP_MS) return;
    last = t;
    controller.refreshAll();
  }
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "visible") refresh();
  });
  win.addEventListener("focus", () => refresh());
  win.addEventListener("online", () => refresh(true));
  win.setInterval(() => {
    if (doc.visibilityState === "visible") refresh(true);
  }, REFRESH_MS);
  refresh(true);

  /** @param {VersionInfo|null} info */
  const showVersion = (info) => {
    const el = doc.getElementById("version");
    if (el) el.textContent = versionText(info);
  };
  showVersion(null);
  loadVersion?.().then(showVersion, () => {}); // a failed load keeps "Version dev"

  return { controller, store };
}
