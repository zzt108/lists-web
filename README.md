# lists-web

A small browser page for the shopping and to-do lists. The lists are JSON files
(`.data/shopping.json`, `.data/todo.json`) in the private GitHub repo `zzt108/Lists`;
the page reads and writes them through the GitHub Contents API with a fine-grained
personal access token (PAT) that you paste into the page. Plain ES modules, no build,
no dependencies.

A ticked item goes to the end of its list. **Put away** on the shopping list moves the bought names to **Reserved** (`reserved` in `shopping.json`, at most 99):
a click there puts a name back on the list, and its × button deletes it for good.

The **±** button of an open shopping item sets how many pieces to buy, 1 to 99: the row then shows "3× milk" (`quantity` in `shopping.json`; one piece has no field).
A bought item that is added again starts without the count.

## Run the tests

```powershell
npm test
```

(runs `node --test test/*.test.js`; needs Node.js 21 or newer for the glob)

## Token

Create a fine-grained token limited to the `zzt108/Lists` repository with
Contents read/write permission: <https://github.com/settings/personal-access-tokens/new>

Never commit a token. The spike script reads it from the `LISTS_PAT` environment variable only.

## Try it locally

Serve this folder with any static file server and open `index.html`. `test/manual/fake.html` is a developer-only page with an in-memory fake client (no network, no token); it is not linked from the real page.

## Version

The footer shows `Version pr<N>-<commit> built <local time>`. There is no build: GitHub Pages runs Jekyll on
every publish, and Jekyll fills in the commit and the time in `src/version.js` (it changes only files that start
with two `---` lines). Served by any other server, the page shows `Version dev`.

- Raise `pr` in `src/version.js` by hand in each pull request.
- For up to 10 minutes after a publish the browser may still use some old files from its cache, so the footer can
  differ from the running code.

## Known limits

Two tabs share one queue in `localStorage`. A `navigator.locks` lock per list stops the same operations being replayed twice; where the browser has no `navigator.locks`, a repeated tick is harmless, because it asks for a state ("done" or "not done"), and so is a repeated `add` of a new item, which finds that item already there. But a change made in one tab while the other one is syncing can be lost, and a repeated `add` of a bought item can be refused with "Already on the list".
