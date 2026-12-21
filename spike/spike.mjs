// Throwaway spike: records the real GitHub Contents API statuses for conflict handling.
// Usage (PowerShell): set LISTS_PAT in the environment, then `node spike/spike.mjs`.
// Works only on a temporary branch `spike` of zzt108/Lists and deletes it at the end.
// Never touches `master`, never prints the token.

const OWNER_REPO = 'zzt108/Lists';
const API = 'https://api.github.com';
const BRANCH = 'spike';
const BASE = 'master';
const DIR = '.data';

const token = process.env.LISTS_PAT;
if (!token) {
  console.error('LISTS_PAT is not set. Set it in your shell (never in a file) and run again. Nothing was done.');
  process.exit(1);
}

async function api(method, path, body, extraHeaders = {}) {
  // Safety: the only writes allowed are creating/deleting the spike ref and PUTs targeting the spike branch.
  if (method !== 'GET') {
    const ok =
      (method === 'POST' && path === `/repos/${OWNER_REPO}/git/refs` && body?.ref === `refs/heads/${BRANCH}`) ||
      (method === 'DELETE' && path === `/repos/${OWNER_REPO}/git/refs/heads/${BRANCH}`) ||
      (method === 'PUT' && path.startsWith(`/repos/${OWNER_REPO}/contents/${DIR}/spike-`) && body?.branch === BRANCH);
    if (!ok) throw new Error(`Refusing unsafe write: ${method} ${path}`);
  }
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204 or 304: no body */ }
  return { status: res.status, etag: res.headers.get('etag'), json };
}

const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const filePath = (name) => `/repos/${OWNER_REPO}/contents/${DIR}/${name}`;
const results = [];

function report(label, expected, r) {
  const msg = r.json?.message ?? '(no message)';
  console.log(`${label}: status ${r.status} (expected ${expected}) - ${msg}`);
  results.push({ label, expected, status: r.status, message: msg });
}

function put(name, text, sha) {
  return api('PUT', filePath(name), {
    message: `spike: ${name}`,
    content: b64(text),
    branch: BRANCH,
    ...(sha ? { sha } : {}),
  });
}

async function main() {
  const base = await api('GET', `/repos/${OWNER_REPO}/git/ref/heads/${BASE}`);
  if (base.status !== 200) throw new Error(`Cannot read ${BASE}: status ${base.status} - ${base.json?.message}`);
  const baseSha = base.json.object.sha;

  const created = await api('POST', `/repos/${OWNER_REPO}/git/refs`, { ref: `refs/heads/${BRANCH}`, sha: baseSha });
  if (created.status !== 201) throw new Error(`Cannot create branch ${BRANCH}: status ${created.status} - ${created.json?.message}`);
  console.log(`Branch ${BRANCH} created from ${BASE} (${baseSha.slice(0, 7)}).`);

  // Scratch file on the spike branch, so the real data files are not even touched there.
  const first = await put('spike-a.json', '{"v":1}\n');
  if (first.status !== 201) throw new Error(`Cannot create scratch file: status ${first.status} - ${first.json?.message}`);
  const oldSha = first.json.content.sha;
  const second = await put('spike-a.json', '{"v":2}\n', oldSha);
  if (second.status !== 200) throw new Error(`Cannot update scratch file: status ${second.status} - ${second.json?.message}`);

  // (a) PUT with a stale sha (oldSha is no longer the current blob sha)
  report('(a) PUT with stale sha', 409, await put('spike-a.json', '{"v":3}\n', oldSha));

  // (b) PUT without sha on an existing file
  report('(b) PUT without sha, file exists', 422, await put('spike-a.json', '{"v":4}\n'));

  // (c) PUT without sha creating the same new file twice
  const c1 = await put('spike-c.json', '{"c":1}\n');
  console.log(`(c) first create: status ${c1.status} (expected 201)`);
  report('(c) second create, same path, no sha', 422, await put('spike-c.json', '{"c":2}\n'));

  // (d) GET with If-None-Match
  const g1 = await api('GET', `${filePath('spike-a.json')}?ref=${BRANCH}`);
  if (g1.status !== 200 || !g1.etag) throw new Error(`Cannot read scratch file for ETag: status ${g1.status}`);
  report('(d) GET with If-None-Match', 304, await api('GET', `${filePath('spike-a.json')}?ref=${BRANCH}`, null, { 'If-None-Match': g1.etag }));
}

let failed = false;
try {
  await main();
} catch (err) {
  failed = true;
  console.error(`Spike failed: ${err.message}`);
} finally {
  try {
    const del = await api('DELETE', `/repos/${OWNER_REPO}/git/refs/heads/${BRANCH}`);
    console.log(`Branch ${BRANCH} delete: status ${del.status} (expected 204)${del.status === 204 ? '' : ' - CHECK AND DELETE IT BY HAND'}`);
    if (del.status !== 204 && del.status !== 422) failed = true;
  } catch (err) {
    failed = true;
    console.error(`Could not delete branch ${BRANCH}: ${err.message} - delete it by hand.`);
  }
}
process.exitCode = failed ? 1 : 0;
