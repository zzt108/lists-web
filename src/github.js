// GitHub Contents API client for the Lists data repo. No dependencies besides the pure ops module.
// The token goes only into the Authorization header: never into a URL, a message or a log.

import { parse, serialize } from "./ops.js";

export const OWNER = "zzt108";
export const REPO = "Lists";
export const BRANCH = "master";
const API = "https://api.github.com";

/** Stale or missing sha (HTTP 409 / 422): read again and replay. */
export class ConflictError extends Error {
  /** @param {number} status */
  constructor(status) {
    super(`Conflict (HTTP ${status})`);
    this.name = "ConflictError";
    this.status = status;
  }
}

/** Wrong or expired token (HTTP 401, or 403 without rate-limit headers). */
export class AuthError extends Error {
  /** @param {number} status */
  constructor(status) {
    super(`Not authorised (HTTP ${status})`);
    this.name = "AuthError";
    this.status = status;
  }
}

/** Rate limit hit (HTTP 403/429 with rate-limit headers). */
export class RateLimitError extends Error {
  /** @param {number} status */
  constructor(status) {
    super(`Rate limited (HTTP ${status})`);
    this.name = "RateLimitError";
    this.status = status;
  }
}

/** The file was read but is not a list file (not JSON, or no "items" array). */
export class FormatError extends Error {
  constructor() {
    super("File format not recognised");
    this.name = "FormatError";
  }
}

/** Fetch threw, or GitHub answered with an unexpected status. */
export class NetworkError extends Error {
  /** @param {number} [status] */
  constructor(status) {
    super(status ? `Unexpected answer (HTTP ${status})` : "Network error");
    this.name = "NetworkError";
    this.status = status ?? null;
  }
}

/**
 * @param {string} text
 * @returns {string}
 */
function toBase64(text) {
  let bin = "";
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * @param {string} b64 may contain line breaks (GitHub wraps at 60 chars)
 * @returns {string}
 */
function fromBase64(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/**
 * Map a non-success response to a typed error.
 * @param {Response} res
 * @returns {Error}
 */
function errorFor(res) {
  const s = res.status;
  if (s === 409 || s === 422) return new ConflictError(s);
  if (s === 401) return new AuthError(s);
  if (s === 403 || s === 429) {
    const limited =
      s === 429 ||
      res.headers.get("x-ratelimit-remaining") === "0" ||
      res.headers.get("retry-after") !== null;
    return limited ? new RateLimitError(s) : new AuthError(s);
  }
  return new NetworkError(s);
}

/**
 * @param {{ token: string, fetch?: typeof fetch }} deps
 */
export function createClient({ token, fetch: fetchFn = globalThis.fetch }) {
  /**
   * @param {string} path
   * @param {RequestInit & { headers?: Record<string,string> }} init
   * @returns {Promise<Response>}
   */
  async function call(path, init) {
    const url = `${API}/repos/${OWNER}/${REPO}/contents/${path}`;
    try {
      return await fetchFn(url + (init.method === "PUT" ? "" : `?ref=${BRANCH}`), {
        ...init,
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          ...init.headers,
        },
      });
    } catch {
      throw new NetworkError();
    }
  }

  return {
    /**
     * @param {string} path e.g. ".data/shopping.json"
     * @param {string} [etag] from an earlier read; enables a free 304
     * @returns {Promise<{status:304}|{status:404}|{status:200, file: import("./ops.js").ListFile, sha: string, etag: string|null}>}
     */
    async getFile(path, etag) {
      const res = await call(path, { method: "GET", headers: etag ? { "If-None-Match": etag } : {} });
      if (res.status === 304) return { status: 304 };
      if (res.status === 404) return { status: 404 };
      if (res.status !== 200) throw errorFor(res);
      let body;
      try {
        body = await res.json();
      } catch {
        throw new NetworkError(200);
      }
      /** @type {import("./ops.js").ListFile} */
      let file;
      try {
        file = parse(fromBase64(String(body.content ?? "")));
      } catch {
        throw new FormatError();
      }
      return {
        status: 200,
        file,
        sha: body.sha,
        etag: res.headers.get("etag"),
      };
    },

    /**
     * @param {string} path
     * @param {import("./ops.js").ListFile} file
     * @param {string|undefined} sha omitted when creating
     * @param {string} message commit message
     * @returns {Promise<{sha: string}>}
     */
    async putFile(path, file, sha, message) {
      /** @type {Record<string, string>} */
      const payload = { message, content: toBase64(serialize(file)), branch: BRANCH };
      if (sha) payload.sha = sha;
      const res = await call(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.status !== 200 && res.status !== 201) throw errorFor(res);
      let body;
      try {
        body = await res.json();
      } catch {
        throw new NetworkError(res.status);
      }
      return { sha: body.content.sha };
    },
  };
}
