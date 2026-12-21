# lists-web

A small browser page for the shopping and to-do lists. The lists are JSON files
(`.data/shopping.json`, `.data/todo.json`) in the private GitHub repo `zzt108/Lists`;
the page reads and writes them through the GitHub Contents API with a fine-grained
personal access token (PAT) that you paste into the page. Plain ES modules, no build,
no dependencies.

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

## Known limits

Two tabs share one queue in `localStorage`. A `navigator.locks` lock per list stops the same operations being replayed twice; where the browser has no `navigator.locks`, a duplicate replay is harmless for `add` (refused as duplicate) but a `toggle` could flip twice.
