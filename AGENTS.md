# AGENTS.md — StageDocs

## Overview

StageDocs is a dependency-free, vanilla-JavaScript PWA that reads Google Docs lyrics and
setlists offline on a tablet during live performance. It authenticates with Google Identity
Services (OAuth implicit token client), pulls documents through the Drive v3 and Docs v1 REST
APIs, converts Docs JSON to sanitized HTML, and caches everything in IndexedDB plus a
service-worker app shell. Stage mode adds fullscreen, screen wake lock, resizable lyrics text,
and keyboard/foot-pedal paging.

There is **no build system, no package manager, no bundler, and no automated tests**. Files are
served as-is.

## Build / Run / Test

```bash
# Serve locally (required: OAuth origin must match the authorized JS origin)
npx serve -l 8080 .

# Open http://localhost:8080
```

- No install step, no `package.json`, no compile step — edit `.js`/`.css`/`.html` directly.
- No lint/format tooling is configured. Follow the existing style (2-space indent, double
  quotes, semicolons).
- No test suite. Verify changes by hand: serve, paste a Google OAuth Client ID in ⚙️ Settings,
  connect, search Drive, add a doc, toggle stage mode, and page with keyboard + mouse.
- Service worker caching can serve stale files while developing: hard-reload, or unregister the
  SW in DevTools → Application, or bump `CACHE_NAME`.

## Architecture

Single-page app, one global script, no modules or imports. `index.html` loads
`https://accounts.google.com/gsi/client`, then `./app.js`, which ends by calling `init()`.

```
index.html        Static shell: topbar, sidebar, reader viewport, footer, 2 modals, toast.
                  Every ID referenced by app.js lives here.
app.js            Entire application logic (~870 lines), organized by `// --- Section ---` banners:
                    IndexedDB layer      Promise wrappers over docs/sets/meta stores
                    UI helpers           toast, network badge, date formatting
                    Google OAuth (GIS)   token client, ensureToken()
                    Drive & Docs API     search, fetch, Docs-JSON → HTML conversion
                    Setlist management   sets CRUD, ordering, index doc, sidebar render
                    Reader & pagination  openDocument, recalcPagination, goPage/goSong
                    Refresh actions      per-doc and whole-set sync (recursive link crawl)
                    Stage mode           fullscreen + Wake Lock
                    Keyboard listener    maps keys/pedal to page/song/index actions
                    init()               restore state from IndexedDB, bind all DOM events
style.css         Hand-written CSS, custom properties in `:root`; multi-column layout
                  drives horizontal pagination; `body.stage-mode` hides chrome.
sw.js             Cache-first app shell (same-origin only; Google API calls pass through).
manifest.json     PWA metadata (standalone, dark theme).
GUIDA_CONFIGURAZIONE_OAUTH.md
                  Italian step-by-step Google Cloud OAuth setup (scopes, test users, client ID).
```

### Data flow

1. `init()` opens IndexedDB `StageDocsDB` v1 and restores `settings`, `activeSetId`, and the last
   opened document from the `meta` store.
2. Search: `searchGoogleDocs()` → Drive v3 `files.list` (Google Docs only, newest first).
3. Ingest: `fetchAndStoreDoc()` → Docs v1 `documents.get` → `parseGoogleDocToHtml()` → stored in
   the `docs` store. With `recursive`, it follows internal links found in the text (used for
   index docs) with a `visited` set to avoid loops.
4. Read: `openDocument()` loads the cached record, injects `doc.html` into `#readerPages`,
   reattaches click handlers to `.doc-internal-link`, and paginates.
5. Pagination: content is laid out in CSS columns; `recalcPagination()` measures
   `clientWidth`/`scrollWidth`, sets `columnWidth`/`columnGap`, and translates the container by
   `currentPage * (innerWidth + 64)`. Call it after any layout change (resize, font size,
   sidebar toggle, stage mode) — there is a JS `gap = 64` constant that **must** stay in sync
   with `column-gap` in `style.css`.

### Persistence keys

- Stores: `docs` (keyPath `id`), `sets` (`id`), `meta` (`key`).
- `meta` keys: `settings`, `activeSetId`, `activeDocId`.
- `settings` shape: `{ clientId, fontSize, keys: { nextPage, prevPage, nextSong, prevSong, goIndex } }`.
- Bump `DB_VERSION` and add an `onupgradeneeded` migration when changing the schema.
- The OAuth access token is held only in memory (`state.accessToken`); a 401 clears it and forces
  re-authentication. Never persist tokens.

## Conventions observed

- One plain `<script>`, function declarations at top level, a single mutable `state` object.
- Async persistence is always `await dbPut(...)` immediately after mutating `state`; there is no
  reactive framework — re-render explicitly (`renderSidebar()`, `renderSetSelector()`).
- IndexedDB access is wrapped in hand-rolled Promises; keep that pattern instead of callbacks.
- Errors are surfaced to the user via `showToast(err.message)`; unexpected external-link
  failures log `console.warn`. Silent `catch (_) {}` is reserved for fullscreen/wake-lock.
- User-facing strings, toasts, and most code comments are **Italian** — keep new UI text Italian.
- HTML built from Google content always goes through `escapeHtml()` first, then is decorated with
  tags. Preserve that order; never interpolate raw Docs text into `innerHTML`.
- DOM is addressed directly with `document.getElementById` and `onclick`/`onchange` handlers;
  there is no event delegation. Removing an element from `index.html` will throw in `init()`.

## Gotchas for agents

- If you add a file to the app shell, update `ASSETS` in `sw.js`; if you change cached files,
  bump `CACHE_NAME` or the old version keeps being served.
- `sw.js` deliberately skips cross-origin requests; don't add caching for `googleapis.com` or the
  GIS script — the app must fail gracefully offline via cached IndexedDB data.
- Pagination bugs usually mean `recalcPagination()` was not called after a size/DOM change, or
  the CSS `column-width` math diverges from the JS step width.
- Recursive sync must respect the `visited` set and the `recursive: false` child flag, otherwise
  deeply linked docs cause repeated fetches or runaway recursion.
- The keyboard handler must ignore keystrokes while inputs are focused or a modal is open;
  preserve those guards when adding shortcuts.
- Repository initialized on branch `main`; there is no remote and no CI configuration, so no
  pipeline runs on push and no branch/commit convention is enforced yet. Keep commits small and
  imperative (e.g. `Initial commit: StageDocs PWA offline reader`).
