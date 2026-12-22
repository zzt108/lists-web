import { createClient } from "./github.js";
import { startApp } from "./app.js";

/** @returns {string} UTC ISO time without milliseconds */
const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

/** @returns {string} random 8-character id */
function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => (b % 36).toString(36)).join("");
}

/** Cross-tab lock per list when the browser has one; otherwise run directly (see README). */
const lock = navigator.locks
  ? (/** @type {string} */ name, /** @type {() => Promise<any>} */ fn) => navigator.locks.request(`lists.sync.${name}`, fn)
  : undefined;

startApp({
  document,
  window,
  storage: localStorage,
  makeClient: (token) => createClient({ token }),
  now,
  newId,
  lock,
  // @ts-ignore: no valid script until GitHub Pages has filled it in
  loadVersion: () => import("./version.js"),
});
