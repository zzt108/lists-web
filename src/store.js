// Queue and sync: every user change is an operation in a per-list queue; a sync reads the
// fresh file, replays the queue on it and saves with the fresh sha. No DOM, no localStorage:
// storage, client, clock, id source and lock are injected.

import { applyOp, replay, normalizeName, serialize } from "./ops.js";
import { ConflictError, AuthError, RateLimitError, NetworkError, FormatError } from "./github.js";

export const MAX_TRIES = 3;

/**
 * How long after our own save GitHub may still return the version before it. There must be a limit:
 * a sha is the hash of the content, so a later, correct version can carry a sha that we replaced.
 */
export const OLD_READ_LIMIT_MS = 60_000;

/**
 * @typedef {import("./ops.js").ListFile} ListFile
 * @typedef {import("./ops.js").Op} Op
 * @typedef {{ sha: string, at: string }} Replaced a version our own save replaced, and when
 * @typedef {{ file: ListFile, sha: string, etag: string|null, replaced: Replaced[] }} Cache
 * @typedef {{ ok: true, refused: string[], changed: boolean }
 *   | { ok: false, reason: "auth"|"rate"|"offline"|"server"|"format"|"conflict" }} SyncResult
 */

/**
 * Without the entries that are too old, from the future (the clock was moved back) or unreadable.
 * @param {Replaced[]} replaced
 * @param {string} now
 * @returns {Replaced[]}
 */
function recent(replaced, now) {
  return replaced.filter((r) => {
    const age = Date.parse(now) - Date.parse(r?.at);
    return age >= 0 && age <= OLD_READ_LIMIT_MS;
  });
}

/**
 * Whether a read that returned `readSha` is older than this cache: another version, which our own
 * save replaced a short time ago.
 * @param {Cache} cache
 * @param {string} readSha
 * @param {string} now
 */
export function isOldRead(cache, readSha, now) {
  return readSha !== cache.sha && recent(cache.replaced, now).some((r) => r.sha === readSha);
}

/**
 * @param {Object} deps
 * @param {{ getFile: Function, putFile: Function }} deps.client
 * @param {{ getItem(k: string): string|null, setItem(k: string, v: string): void, removeItem(k: string): void }} deps.storage
 * @param {() => string} deps.now UTC ISO string without milliseconds
 * @param {() => string} deps.newId
 * @param {<T>(name: string, fn: () => Promise<T>) => Promise<T>} [deps.lock]
 */
export function createStore({ client, storage, now, newId, lock = (_name, fn) => fn() }) {
  const ctx = { now };
  const pathOf = (/** @type {string} */ list) => `.data/${list}.json`;
  const queueKey = (/** @type {string} */ list) => `lists.queue.${list}`;
  const cacheKey = (/** @type {string} */ list) => `lists.cache.${list}`;

  /** @returns {Op[]} */
  function readQueue(/** @type {string} */ list) {
    try {
      const q = JSON.parse(storage.getItem(queueKey(list)) ?? "[]");
      return Array.isArray(q) ? q : [];
    } catch {
      return [];
    }
  }
  const writeQueue = (/** @type {string} */ list, /** @type {Op[]} */ q) =>
    storage.setItem(queueKey(list), JSON.stringify(q));

  /** @returns {Cache|null} */
  function readCache(/** @type {string} */ list) {
    try {
      const c = JSON.parse(storage.getItem(cacheKey(list)) ?? "null");
      if (!c || !c.file || !Array.isArray(c.file.items)) return null;
      // The older version stored no list.
      return { ...c, replaced: Array.isArray(c.replaced) ? c.replaced : [] };
    } catch {
      return null;
    }
  }
  const writeCache = (/** @type {string} */ list, /** @type {Cache} */ c) =>
    storage.setItem(cacheKey(list), JSON.stringify(c));

  /**
   * Build an op from UI input and append it to the persisted queue.
   * @param {string} list
   * @param {{type: string, id?: string, name?: string, done?: boolean, deadline?: string|null, quantity?: number}} input
   * @returns {Op}
   */
  function enqueue(list, input) {
    const op = /** @type {Op} */ (input.type === "add" ? { ...input, id: newId() } : { ...input });
    writeQueue(list, [...readQueue(list), op]);
    return op;
  }

  /**
   * Cached file with the pending queue replayed on top.
   * @param {string} list
   * @returns {{ file: ListFile, queue: Op[], refused: string[] }}
   */
  function getView(list) {
    const base = readCache(list)?.file ?? { list, items: [] };
    const queue = readQueue(list);
    const r = replay(base, queue, ctx);
    return { file: r.file, queue, refused: r.refused };
  }

  /**
   * Replay step by step, collecting a commit message part for every op that changed something.
   * @param {ListFile} fresh
   * @param {Op[]} ops
   * @param {string} list
   */
  function replayWithMessages(fresh, ops, list) {
    let cur = fresh;
    /** @type {string[]} */
    const refused = [];
    /** @type {string[]} */
    const parts = [];
    for (const op of ops) {
      const before = cur;
      const r = applyOp(cur, op, ctx);
      cur = r.file;
      if (r.refused) refused.push(r.refused);
      if (cur === before) continue;
      const item = before.items.find((i) => "id" in op && i.id === op.id);
      const name = item?.name ?? "(no name)";
      switch (op.type) {
        case "add": parts.push(`Add ${normalizeName(op.name)} to ${list}`); break;
        case "toggle": parts.push(`${item?.done ? "Untick" : "Tick"} ${name}`); break;
        case "rename": parts.push(`Rename ${name} to ${normalizeName(op.name)}`); break;
        case "delete": parts.push(`Remove ${name} from ${list}`); break;
        case "clear": {
          const n = before.items.filter((i) => i.done).length;
          parts.push(`Clear ${n} done ${n === 1 ? "item" : "items"} from ${list}`);
          break;
        }
        case "forget": parts.push(`Remove ${normalizeName(op.name)} from reserved`); break;
        case "deadline":
          parts.push(op.deadline === null ? `Remove deadline of ${name}` : `Set deadline of ${name} to ${op.deadline}`);
          break;
        case "quantity": parts.push(`Set quantity of ${name} to ${op.quantity}`); break;
      }
    }
    return { file: cur, refused, message: combine(parts, list) };
  }

  /**
   * @param {string[]} parts
   * @param {string} list
   */
  function combine(parts, list) {
    if (parts.length === 0) return `Update ${list}`;
    if (parts.length <= 3) return parts.join("; ");
    return `${parts.slice(0, 3).join("; ")}; +${parts.length - 3} more`;
  }

  /**
   * One read-replay-put cycle, up to MAX_TRIES on conflicts. Throws typed client errors.
   * @param {string} list
   * @returns {Promise<SyncResult>}
   */
  async function syncOnce(list) {
    const path = pathOf(list);
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      const ops = readQueue(list);
      const cached = readCache(list);
      const replaced = cached?.replaced ?? [];
      // After a conflict the cache is stale: read without the ETag.
      const r = await client.getFile(path, attempt === 1 ? cached?.etag ?? undefined : undefined);

      /** @type {Cache} */
      let fresh;
      if (r.status === 304 && cached) {
        fresh = cached;
      } else if (r.status === 404) {
        const empty = { list, items: [] };
        try {
          const created = await client.putFile(path, empty, undefined, `Create ${list}`);
          fresh = { file: empty, sha: created.sha, etag: null, replaced };
        } catch (e) {
          if (e instanceof ConflictError) continue; // someone created it first: read it
          throw e;
        }
      } else if (r.status === 200) {
        // Only on the first try: after a conflict GitHub's answer is taken as it is, so a wrong guess corrects itself.
        fresh = attempt === 1 && cached && isOldRead(cached, r.sha, now())
          ? cached
          : { file: r.file, sha: r.sha, etag: r.etag ?? null, replaced };
      } else {
        throw new NetworkError(r.status);
      }

      const { file: next, refused, message } = replayWithMessages(fresh.file, ops, list);
      const changed = serialize(next) !== serialize(fresh.file);
      let saved = fresh;
      if (changed) {
        try {
          const put = await client.putFile(path, next, fresh.sha, message);
          const at = now();
          saved = { file: next, sha: put.sha, etag: null, replaced: recent([...replaced, { sha: fresh.sha, at }], at) };
        } catch (e) {
          if (e instanceof ConflictError) continue;
          throw e;
        }
      }
      writeCache(list, saved);
      // Only the replayed ops go; ops enqueued meanwhile stay.
      writeQueue(list, readQueue(list).slice(ops.length));
      return { ok: true, refused, changed };
    }
    return { ok: false, reason: "conflict" };
  }

  /**
   * Sync one list inside the lock. Queue and cache survive every failure.
   * @param {string} list
   * @returns {Promise<SyncResult>}
   */
  function sync(list) {
    return lock(list, async () => {
      try {
        return await syncOnce(list);
      } catch (e) {
        if (e instanceof AuthError) return { ok: false, reason: "auth" };
        if (e instanceof RateLimitError) return { ok: false, reason: "rate" };
        if (e instanceof FormatError) return { ok: false, reason: "format" };
        if (e instanceof NetworkError) return { ok: false, reason: e.status ? "server" : "offline" };
        throw e;
      }
    });
  }

  return { enqueue, getView, sync };
}
