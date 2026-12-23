// DEVELOPER ONLY. Same wiring as src/main.js (via startApp) but with an in-memory fake client
// instead of the GitHub client. Not linked from index.html, not loaded by production code.
// window.fake lets a developer flip the "network" off and look at the fake remote file.

import { startApp } from "../../src/app.js";
import { NetworkError } from "../../src/github.js";

const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
let counter = 0;
const newId = () => `f${(++counter).toString(36).padStart(5, "0")}`;

const mem = new Map([["lists.token", "fake-not-a-real-token"]]);
const storage = {
  getItem: (k) => mem.get(k) ?? null,
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

const item = (id, name, done = false) => ({ id, name, done, addedBy: "claude", addedAt: "2026-12-21T09:00:00Z", doneAt: done ? "2026-12-21T09:30:00Z" : null });
const remote = {
  shopping: { file: { list: "shopping", items: [item("s2", "bread"), item("s1", "milk")], reserved: ["eggs", "Milk", "oat flakes", "a long name that needs more than one line on a phone: lactose-free cream cheese with chives"] }, sha: "sha0", etag: "e0" },
  todo: { file: { list: "todo", items: [{ ...item("t2", "renew library card"), deadline: "2027-01-15" }, item("t1", "call dentist")] }, sha: "sha0", etag: "e0" },
};
const fake = { offline: false, remote, commits: [] };
window.fake = fake;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let version = 0;

const client = {
  async getFile(path, etag) {
    await wait(40);
    if (fake.offline) throw new NetworkError();
    const r = remote[path.replace(".data/", "").replace(".json", "")];
    if (etag && etag === r.etag) return { status: 304 };
    return { status: 200, file: structuredClone(r.file), sha: r.sha, etag: r.etag };
  },
  async putFile(path, file, sha, message) {
    await wait(40);
    if (fake.offline) throw new NetworkError();
    const r = remote[path.replace(".data/", "").replace(".json", "")];
    r.file = structuredClone(file);
    r.sha = `sha${++version}`;
    r.etag = `e${version}`;
    fake.commits.push(message);
    return { sha: r.sha };
  },
};

startApp({ document, window, storage, makeClient: () => client, now, newId });
