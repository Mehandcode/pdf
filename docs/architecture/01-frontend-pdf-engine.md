# 01 — Frontend PDF Engine & Editor UI (Stages 2–4, client side)

Status: **Conforms to `00-foundation.md` (CANONICAL)**. All names, schemas, coordinate rules and
entitlements referenced here are the foundation's; where this document had to pin something the
foundation left open, it is listed in §16 (Amendments). Scope: Stage 2 (viewer), Stage 3
(annotations), Stage 4 (organizer, client side). Export (Stage 5) and compare (Stage 6) are out of
scope except where shared infrastructure (NavigationHistory, docSource) is defined here.

Audience: the implementing engineer. Everything here is architecture — structures, algorithms,
signatures, pseudo-code, UX behavior — not code.

Shared vocabulary (from foundation): `PageRef` (§4.5), `Annotation`/`ToolId`/`PointsOrBounds`
(§5.2), coordinate convention (§5.2.1), `annotation.page` binding (§4.6), `PLAN_LIMITS` (§7).

File map this spec covers (foundation §3):

| Area | Files |
|---|---|
| pdf-engine (no React, Node-unit-testable) | `packages/pdf-engine/src/{coords.ts, docSource.ts, pageSequence.ts, annotationOps.ts, eraser.ts, smoothing.ts, history.ts}` |
| Viewer UI | `apps/web/src/features/viewer/{VirtualizedPageList, PageCanvas, TextLayer, AnnotationLayer, ZoomControls, NavBar}.tsx` |
| Annotation UI | `apps/web/src/features/annotate/*` (toolbar, tool controllers, sidebar) |
| Organizer UI | `apps/web/src/features/organizer/*` (ThumbnailGrid, drag-drop, page ops) |
| Stores | `apps/web/src/stores/{viewer, annotations, organizer, project, session}.ts` (zustand) |

---

## 0. Document loading & `docSource.ts`

Before the per-page architecture, the shared document registry that everything reads from.

```ts
// packages/pdf-engine/src/docSource.ts
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

export interface LoadedDocument {
  documentId: string;              // documents.id (server) or a client uuid pre-save
  role: 'primary' | 'merged';
  pdf: PDFDocumentProxy;           // pdf.js handle
  pageCount: number;
  filename: string;
  /** page sizes in PDF points at rotation 0; filled lazily, index = sourcePageIndex */
  pageSizes: (PageSize | undefined)[];
}
export interface PageSize { width: number; height: number; /** source /Rotate */ intrinsicRotation: 0|90|180|270 }

export class DocSourceRegistry {
  /** Load bytes (from file picker or GET …/documents/:docId/content) into pdf.js. */
  async load(documentId: string, role: 'primary'|'merged', bytes: ArrayBuffer, filename: string): Promise<LoadedDocument>;
  get(documentId: string): LoadedDocument;                 // throws if unknown
  /** getPage is cached by pdf.js; this also memoizes pageSizes[sourcePageIndex]. */
  async getPage(documentId: string, sourcePageIndex: number): Promise<PDFPageProxy>;
  /** Resolve a PageRef to its source page + size (size may require an async getPage first). */
  sizeOf(ref: PageRef): PageSize | undefined;
  /** Kick a low-priority background sweep that resolves all pageSizes (batched, idle). */
  prefetchSizes(documentId: string, batch?: number): void;
  destroyAll(): void;                                      // pdf.destroy() on project close
}
```

- pdf.js worker is bundled locally (`pdfjs-dist/build/pdf.worker.min.mjs?url` via Vite) — no CDN
  (foundation §2).
- One `PDFDocumentProxy` per source document, shared by viewer, organizer thumbnails, and (later)
  export/text extraction. Never load the same bytes twice.
- `pageSizes` uses `page.getViewport({scale:1})` width/height plus `page.rotate` (intrinsic
  `/Rotate`). Sizes are in **CSS px at scale 1 = PDF points** (pdf.js scale-1 viewport unit is the
  PDF point), so all layout math below works directly in points × zoom.

---

## 1. Three-layer per-page rendering architecture

### 1.1 DOM structure (one "page shell" per `PageRef`, index `i` into `project.pages`)

```html
<div class="page-shell" role="region" aria-label="Page {i+1} of {N}"
     data-page-index="{i}" style="width: {cssW}px; height: {cssH}px; position: relative;">
  <!-- L1: raster of the PDF page -->
  <canvas class="pdf-canvas"        style="position:absolute; inset:0; z-index:1;"></canvas>
  <!-- L2: selectable text (pdf.js TextLayer output: absolutely positioned spans) -->
  <div    class="text-layer"        style="position:absolute; inset:0; z-index:2;"></div>
  <!-- L3: committed annotations (vector redraw target) -->
  <canvas class="annotation-canvas" style="position:absolute; inset:0; z-index:3;"></canvas>
  <!-- L3b: wet-ink overlay, exists ONLY while a draw gesture is active on this page -->
  <canvas class="wet-canvas"        style="position:absolute; inset:0; z-index:4;"></canvas>
  <!-- L4: DOM widgets: selection handles, comment popovers, link edit chip -->
  <div    class="widget-layer"      style="position:absolute; inset:0; z-index:5; pointer-events:none;"></div>
</div>
```

Stacking is by explicit `z-index` inside the positioned shell; no stacking-context surprises
because every layer is a direct child. `widget-layer` children opt back into pointer events
individually (`pointer-events:auto` on handles/popovers).

### 1.2 Pointer-event routing by mode

| Mode | `text-layer` pointer-events | `annotation-canvas` pointer-events |
|---|---|---|
| Pan/select mode (no tool) | `auto` (native text selection works) | `none` — clicks fall through except hit-tested selection (see below) |
| Text-markup tool active (`text-highlight/underline/strikeout`) | `auto` (selection drives quads) | `none` |
| Any drawing/placing tool active | `none` | `auto`, `touch-action: none` |
| Select/edit mode | `none` | `auto` (hit-testing) |

The annotation canvas never uses CSS `pointer-events` per-shape; hit-testing is geometric (§8).

### 1.3 Sizing & devicePixelRatio

Definitions:

- `zoom` — user zoom factor (1 = 100%); pdf.js `scale`.
- `cssW × cssH` — CSS pixel size of the shell: viewport at `{scale: zoom, rotation: (intrinsicRotation + pageRef.rotation) % 360}` → `.width/.height`.
- `dpr` — `window.devicePixelRatio`, re-read on `matchMedia('(resolution: …)')` change.
- `outputScale = min(dpr, capFor(page))` where `capFor` clamps so
  `cssW*outputScale * cssH*outputScale ≤ MAX_CANVAS_PIXELS = 2^24` (≈16.7 MP) — protects Safari/
  mobile canvas limits at high zoom.

For **both** canvases per page:

```
canvas.width  = round(cssW * outputScale)
canvas.height = round(cssH * outputScale)
canvas.style.width  = cssW + 'px'
canvas.style.height = cssH + 'px'
```

- PDF canvas: `page.render({ canvasContext, viewport, transform: [outputScale,0,0,outputScale,0,0] })`.
- Annotation canvas: before each redraw, `ctx.setTransform(outputScale,0,0,outputScale,0,0)`; all
  drawing code then works in CSS-px viewport space and converts geometry with `coords.ts` (§5).
- Text layer: pdf.js `TextLayer` builds spans against the **CSS-scale** viewport; a single
  `--scale-factor` CSS var per shell (pdf.js ≥4 requirement) is set to `zoom`.

### 1.4 Redraw ONLY the annotation layer while drawing (exact mechanism)

Design: **three separate paint surfaces so the expensive one never repaints during interaction.**

1. **PDF canvas** repaints only on: first render, zoom re-render, rotation change, DPR change.
   Never during annotation activity.
2. **Annotation canvas** holds all *committed* annotations of the page. Full-layer
   clear-and-redraw (`clearRect(0,0,cssW,cssH)` then draw every annotation of that page).
   Triggered by: commit/undo/redo/delete/erase/move/resize, zoom re-layout, page (re)mount.
   Full clear is chosen over dirty-rects: a page rarely has >200 annotations and vector redraw of
   a full page is <2 ms; dirty-rect bookkeeping with blend modes (multiply highlighter) is
   error-prone. Escape hatch (only if profiling demands): cache committed annotations into an
   `OffscreenCanvas` and blit, invalidated by the same triggers.
3. **Wet-ink canvas** (`wet-canvas`) is created lazily on `pointerdown` of a drawing tool and
   removed on gesture end. During the gesture, **only this canvas is cleared and redrawn** —
   the committed layer and PDF layer are untouched.

Event → frame pipeline (rAF batching):

```
onPointerMove(e):
  for ev of e.getCoalescedEvents():        # full input sampling, no dropped points
    gesture.rawPoints.push(viewportPointOf(ev))
  if !frameScheduled:
    frameScheduled = true
    requestAnimationFrame(drawWetFrame)

drawWetFrame():
  frameScheduled = false
  wetCtx.setTransform(outputScale,0,0,outputScale,0,0)
  wetCtx.clearRect(0,0,cssW,cssH)
  tool.renderPreview(wetCtx, gesture)      # e.g. smoothed pen outline, rubber-band rect/line

onPointerUp/Cancel:
  commit or discard (tool-specific, §6)
  remove wet canvas; annotationsStore.add(...) → committed-layer redraw (once)
```

At most one wet redraw per display frame regardless of pointer event rate (typically 240 Hz pens →
1 draw / 16.7 ms). Committed-layer redraws are also rAF-coalesced via a per-page
`invalidate(pageIndex)` that sets a flag consumed by a single shared rAF loop owner
(`AnnotationLayer` component).

---

## 2. Virtualized continuous scroll (100+ pages)

Owner: `features/viewer/VirtualizedPageList.tsx` (React shell) delegating layout math to a plain
class `PageWindowManager` (colocated in the feature; pure parts unit-testable).

### 2.1 Layout model — heights before render

- Layout is a vertical column of page shells with `GAP = 12px` and horizontal centering.
- `heights[i] = ceil(sizeOf(pages[i]).height_rotated * zoom)`; `offsets` is the prefix sum
  (offset[i] = Σ heights[<i] + GAP·i). Total scroll height = `offsets[N-1] + heights[N-1]`.
- **Estimation before sizes are known:** on open, only page 1's size is awaited; every unresolved
  page uses `estimate = size of the most common resolved size so far` (initially page 1's).
  `docSource.prefetchSizes()` resolves real sizes in idle batches (25 pages per
  `requestIdleCallback`); each batch that changes any height rebuilds the prefix sum and, if a
  resolved page is *above* the viewport, compensates `scrollTop += Δheight_above` so content does
  not jump (scroll anchoring).
- The list container is a single relatively-positioned div of the total height; mounted shells are
  absolutely positioned at `offsets[i]` (classic virtualization — unmounted pages cost zero DOM).

### 2.2 Windowing & IntersectionObserver

Two mechanisms cooperate:

- **Mount window** (what exists in the DOM): computed from `scrollTop`/`clientHeight` on scroll
  (rAF-throttled) via binary search over `offsets`:
  `mountRange = [firstVisible - OVERSCAN_PAGES, lastVisible + OVERSCAN_PAGES]`, `OVERSCAN_PAGES = 1`.
  Shells outside the range unmount (React returns null); placeholders are implicit (absolute
  positioning + fixed total height — nothing to render).
- **IntersectionObserver** (what gets *pixels*): one IO with
  `root = scroll container, rootMargin: '100% 0px'` observes every mounted shell. Entry
  `isIntersecting` drives render priority and the visible-page indicator
  (`viewerStore.currentPage` = page whose intersection ratio × area is largest).

IO handles render/release; the scroll handler handles mount/unmount and current-page fallback for
fast flings.

### 2.3 Render / release lifecycle

Per-page state machine: `unmounted → mounted(blank) → rendering → rendered ⇄ stale(zoom changed)`,
plus `released` (mounted, canvas freed).

- **render-on-enter**: when IO reports a shell within `rootMargin`, enqueue a pdf.js render task.
- **Render queue**: max **2 concurrent** `page.render()` tasks (Stage 2 acceptance: "no >2
  canvases per viewport rendered eagerly"); priority = distance of page center from viewport
  center; tasks for pages that left the window are `renderTask.cancel()`ed.
- **release-canvas-on-exit**: when a page leaves `mountRange` OR the live-canvas cap is hit, free
  the backing store: `canvas.width = canvas.height = 0` for both pdf and annotation canvases,
  destroy the text layer nodes, state → `released`/`unmounted`. pdf.js page proxies stay cached
  (cheap); pixels do not.
- **MAX_LIVE_CANVASES = 8** page-pairs (pdf + annotation). LRU by last-intersection time; eviction
  never touches pages currently intersecting.

Memory target: worst case A4 @ zoom 2 @ dpr 2 ≈ 1190×1684 CSS px → 4760×6736 device px is over the
16.7 MP cap, so `outputScale` clamps ≈ 13 MP ≈ 52 MB RGBA per canvas; ×8 live pairs bounded by cap
math to **≤ ~450 MB worst-case, ≤ ~120 MB at 100% zoom / dpr 2** — within R7's constraints. The
16.7 MP cap and MAX_LIVE are the two tuning knobs; both are constants in `VirtualizedPageList`.

### 2.4 `PageWindowManager` pseudo-code

```
class PageWindowManager:
  offsets: number[]; heights: number[]        # §2.1
  state: Map<pageIndex, 'blank'|'queued'|'rendering'|'rendered'|'stale'>
  liveLru: OrderedSet<pageIndex>
  queue: PriorityQueue<pageIndex, distanceFromViewportCenter>
  inFlight: Map<pageIndex, RenderTask>        # ≤ 2

  onScrollFrame(scrollTop, viewH):
    [first, last] = binarySearchRange(offsets, scrollTop, scrollTop+viewH)
    mountRange = [max(0, first-1), min(N-1, last+1)]
    emit(mountRange)                          # React mounts/unmounts shells
    viewerStore.setCurrentPage(dominantVisible(first, last))

  onIntersect(entries):
    for e in entries:
      i = pageIndexOf(e.target)
      if e.isIntersecting and state[i] in {blank, stale}: enqueue(i)
      liveLru.touch(i) if e.isIntersecting

  enqueue(i):
    state[i] = 'queued'; queue.push(i, dist(i)); pump()

  pump():
    while inFlight.size < 2 and queue.nonEmpty:
      i = queue.pop()
      if i outside mountRange: state[i]='blank'; continue
      evictIfOverCap(protect = i)
      state[i] = 'rendering'
      task = renderPage(i, currentZoom)                    # pdf.js
      inFlight.set(i, task)
      task.promise.then:  state[i]='rendered'; inFlight.delete(i); drawAnnotationLayer(i); pump()
      task.promise.catch(cancelled): state[i]='blank'; inFlight.delete(i); pump()

  evictIfOverCap(protect):
    while liveLru.size >= MAX_LIVE:
      victim = liveLru.oldestNotIntersecting(exclude = protect)
      release(victim)                                       # width=height=0, state='blank'

  onZoomChanged(newZoom, anchor):                           # §3.4
    rebuildHeights(newZoom); markAllRenderedAs('stale')
    applyCssPrescale(); restoreScroll(anchor); requeueVisible()
```

Unit-testable parts (Node): `binarySearchRange`, prefix-sum rebuild + scroll compensation, LRU
eviction policy — extracted as pure functions.

---

## 3. Zoom & fit modes

### 3.1 Modes

`viewerStore.zoomMode: {kind:'percent', value:number} | {kind:'fit-width'} | {kind:'fit-page'}`.

- `percent`: `zoom = value/100`, clamped to `[0.25, 8]`. Buttons step through
  `[25,33,50,67,75,90,100,110,125,150,175,200,250,300,400,800]`; the `%` input accepts any value.
- `fit-width`: `zoom = (containerW - 2*MARGIN) / maxRotatedPageWidthPts` (recomputed on container
  resize via ResizeObserver and on page-size resolution).
- `fit-page`: `zoom = min(fitWidthZoom, (containerH - 2*MARGIN) / rotatedHeightPts(currentPage))`.

Fit modes stay "sticky": window resize recomputes zoom; switching pages in fit-page recomputes
against the current page's size only if sizes differ by >1%.

### 3.2 Render scale vs CSS scale (two-phase zoom)

Zoom change is applied in two phases so interaction never blocks on pdf.js:

1. **CSS pre-scale (synchronous, same frame):** shells are resized to new `cssW/cssH`; each
   already-rendered canvas gets `transform: scale(newZoom/renderedZoom); transform-origin: 0 0`
   (slightly blurry but instant). Text layer is re-generated lazily (it is cheap) or CSS-scaled the
   same way until re-render.
2. **Re-render (async):** all rendered pages are marked `stale`; visible pages re-enter the render
   queue at the new scale; on completion the transform is removed and the crisp canvas swaps in.
   Annotation canvases are redrawn immediately at the new scale (vector, cheap) — annotations are
   never CSS-blurred.

`outputScale` (§1.3) folds in `dpr`; a `dpr` change (browser zoom / monitor move) is treated
exactly like a zoom change with `zoom` unchanged.

### 3.3 devicePixelRatio

- Never bake `dpr` into `zoom`; it only affects backing-store size (`outputScale`).
- Listen: `matchMedia(`(resolution: ${dpr}dppx)`).addEventListener('change', …)` re-arms itself
  and triggers the stale/re-render path.

### 3.4 Scroll anchoring on zoom change

Anchor = the document point that must remain fixed in the viewport.

- Toolbar/keyboard zoom: anchor = viewport center.
- Ctrl+wheel / pinch: anchor = cursor / pinch centroid.

```
beforeZoom:
  anchorClient = {x, y}                                   # in scroll-container client space
  i = pageAt(scrollTop + anchorClient.y)
  fracY = (scrollTop + anchorClient.y - offsets[i]) / heights[i]
  fracX = (scrollLeft + anchorClient.x - pageLeft(i)) / widths[i]

afterLayout(newZoom):                                      # heights rebuilt
  scrollTop  = offsets'[i] + fracY * heights'[i] - anchorClient.y
  scrollLeft = pageLeft'(i) + fracX * widths'(i) - anchorClient.x
```

Fractions of the page box are zoom-invariant, so this is exact regardless of estimation state.
The same helper serves NavigationHistory scroll restoration (§4).

---

## 4. Navigation model & `NavigationHistory`

### 4.1 Controls (`features/viewer/NavBar.tsx`)

- Prev / next page buttons (disabled at ends), current-page display `“{n} / {N}”` where the `n` is
  a `jump-to-page` input: type a number, Enter → navigate (clamped to `[1..N]`, invalid input
  shakes + reverts). This is a **jump** (history-pushing) navigation.
- **Back / Forward document-navigation buttons** — these traverse `NavigationHistory` (below), not
  browser history directly. Disabled when `!canBack()` / `!canForward()`.
- Zoom controls (§3), fit toggles, tool selector (Stage 3), organizer toggle (Stage 4).

### 4.2 Keyboard map (full)

Active when focus is inside the viewer surface (not in a text input/popover). All controls are
also tab-reachable (§13).

| Key | Action | Kind |
|---|---|---|
| `PageDown` / `PageUp` | next / previous page (scroll to page top) | jump* |
| `ArrowDown/Up` | scroll ±60 px | scroll |
| `ArrowRight/Left` (no tool active) | next / previous page | jump* |
| `Home` / `End` | first / last page | jump |
| `+` / `=` , `-` | zoom step in / out (anchor: center) | — |
| `Ctrl/Cmd+0` | fit-page; `Ctrl/Cmd+1` 100%; `Ctrl/Cmd+2` fit-width | — |
| `Alt+ArrowLeft` / `Alt+ArrowRight` | NavigationHistory back / forward | — |
| `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` | undo / redo on **current page** (§9) | — |
| `Delete`/`Backspace` | delete selected annotation(s) | — |
| `Escape` | cancel in-progress gesture; else clear selection; else deselect tool | — |
| `Enter` in jump input | jump to typed page | jump |
| `1..0`? — not bound (reserved) | | |
| Tool mnemonics: `V` select, `P` pen, `H` highlighter, `R` rect, `L` line, `C` comment, `T` text-highlight, `U` underline, `S` strikeout, `K` link, `G` signature, `E` eraser | select tool (premium tools no-op with upsell toast on free) | — |

\* prev/next are *adjacent* moves: they update the current history entry rather than pushing
(single-stepping through 30 pages must not create 30 back-stops); `Home`/`End` and the jump input
push.

### 4.3 `NavigationHistory` (`packages/pdf-engine/src/history.ts`) — data structure

Framework-free, generic over a `meta` payload so Stage 6 reuses it with `{pairIndex, hunkIndex}`.

```ts
export type NavEntryKind = 'jump' | 'link' | 'thumbnail' | 'search' | 'diff' | 'adjacent';

export interface NavEntry<M = unknown> {
  seq: number;              // monotonically increasing, unique for the session; browser-sync key
  kind: NavEntryKind;
  page: number;             // 0-based index into pages[]
  scrollFrac: number;       // §3.4 fracY within the page at time of *leaving* the entry
  browserSync: boolean;     // true for kinds jump|link|thumbnail (foundation Stage 2)
  meta?: M;
}

export class NavigationHistory<M = unknown> {
  private entries: NavEntry<M>[] = [];
  private index = -1;                     // pointer to current entry
  private nextSeq = 0;

  /** Truncate the forward branch (entries after index), append, advance.
   *  Coalesce: if the new entry has the same page as current AND kind==='adjacent', update
   *  current in place instead of pushing. Cap: 100 entries (drop oldest). */
  push(e: Omit<NavEntry<M>, 'seq'>): NavEntry<M>;

  /** Persist where the user is before moving away (called by scroll settle + before back/forward). */
  updateCurrent(patch: { page?: number; scrollFrac?: number }): void;

  back(): NavEntry<M> | null;             // index>0 ? entries[--index] : null
  forward(): NavEntry<M> | null;          // index<len-1 ? entries[++index] : null
  canBack(): boolean; canForward(): boolean;
  current(): NavEntry<M> | null;

  /** popstate integration: move the pointer to the entry with this seq (any direction).
   *  Returns null if seq unknown (evicted by cap / different document). */
  goToSeq(seq: number): NavEntry<M> | null;

  /** For tests/devtools */
  snapshot(): { entries: NavEntry<M>[]; index: number };
}
```

**Branch-truncate semantics (the unit-tested contract):** `push` after one or more `back`s deletes
`entries[index+1 ..]` before appending — a new branch destroys the old forward branch, exactly
like a browser. `back`/`forward` never mutate entries. `goToSeq` only moves `index`.

Session start seeds one entry: `{kind:'jump', page: settings.lastPage ?? 0, browserSync:true}`.

### 4.4 Wiring rules (who pushes what)

| User action | Effect |
|---|---|
| Jump input, `Home`/`End` | `updateCurrent(where-we-are)` then `push({kind:'jump', page, browserSync:true})` |
| Click internal PDF link (pdf.js annotation layer / text-layer link) | same with `kind:'link'` |
| Organizer/sidebar thumbnail click | same with `kind:'thumbnail'` |
| Prev/next buttons, PgUp/PgDn, arrows | `updateCurrent({page, scrollFrac})` only (kind stays; no push) |
| Free scrolling (settle, 150 ms debounce) | `updateCurrent({page: currentPage, scrollFrac})` |
| Back/forward buttons, `Alt+←/→` | §4.5 |

Applying any entry = `scrollTo(offsets[page] + scrollFrac*heights[page])` under an
`applyingNavEntry` flag so the scroll-settle handler does not `updateCurrent` mid-flight.

### 4.5 Browser-history integration (pushState/popstate) — no feedback loops

Only `browserSync` entries mirror into browser history. State payload:
`history.pushState({ pdfNav: { projectId, seq } }, '', `#page=${page+1}`)`.

Controller (lives in the viewer feature, not pdf-engine):

```
ignorePopstate = 0            # counter of popstates WE caused
onPush(entry):
  if entry.browserSync:
    history.pushState({pdfNav:{projectId, seq: entry.seq}}, '', '#page='+(entry.page+1))

uiBack():                                  # NavBar button / Alt+Left
  nav.updateCurrent(currentPos())
  from = nav.current(); target = nav.back(); if !target: return
  apply(target)
  k = countBrowserSync(entriesBetween(target, from, inclusiveOfFrom=true))
  if k > 0: ignorePopstate += 1; history.go(-k)       # one popstate per .go call

uiForward(): symmetric with history.go(+k)

window.onpopstate = (ev):
  if ignorePopstate > 0: ignorePopstate -= 1; return   # echo of our own history.go — swallow
  s = ev.state?.pdfNav
  if !s or s.projectId !== projectId: return           # route-level nav; let the router handle it
  nav.updateCurrent(currentPos())
  entry = nav.goToSeq(s.seq)
  if entry: apply(entry)
  else: apply fallback = parse '#page=' from location.hash  # entry evicted; still land right
```

Loop-avoidance invariants (test targets):

1. `apply()` never pushes (guarded by `applyingNavEntry`).
2. Every `history.go()` we issue pre-increments `ignorePopstate`; the swallow branch is the only
   consumer. Browser-initiated pops therefore always reach `goToSeq`.
3. `goToSeq` moves the internal pointer without calling `history.go` — browser and internal stacks
   converge without a second hop.
4. Non-sync entries between two sync entries are traversed internally in one `uiBack()` per press
   (each press = one internal step; `history.go` fires only when the step crosses a sync entry —
   `k∈{0,1}` in practice since `countBrowserSync` over a single step counts the departed entry).

Browser back on the seed entry leaves the viewer route — expected (router takes over).

---

## 5. Coordinate usage (per foundation §5.2.1)

All persisted geometry is **PDF points, origin bottom-left of the unrotated source page, y-up**.
Conversion happens only at the drawing surface, via `packages/pdf-engine/src/coords.ts`:

```ts
// coords.ts — pure, unit-tested round-trip at zoom {0.5,1,2} × rotation {0,90,180,270}
export interface ViewportLike {           // structural subset of pdf.js PageViewport
  convertToPdfPoint(vx: number, vy: number): [number, number];
  convertToViewportPoint(px: number, py: number): [number, number];
  width: number; height: number; scale: number; rotation: number;
}
export const toPdfPoint      = (vp: ViewportLike, p: {x:number;y:number}): {x:number;y:number} => …;
export const toViewportPoint = (vp: ViewportLike, p: {x:number;y:number}): {x:number;y:number} => …;
export const rectToViewport  = (vp: ViewportLike, r: RectPts): DOMRectLike => …; // maps 2 corners, normalizes
export const rectToPdf       = (vp: ViewportLike, r: DOMRectLike): RectPts => …; // returns LOWER-LEFT-anchored rect
```

**Draw time (pointer → PDF):** for a pointer event on page `i`:

```
shellRect = pageShell.getBoundingClientRect()
vx = ev.clientX - shellRect.left          # CSS px in viewport space (canvas CSS size == viewport size)
vy = ev.clientY - shellRect.top
pdf = toPdfPoint(viewportOf(i), {x: vx, y: vy})
```

`viewportOf(i) = page.getViewport({ scale: zoom, rotation: (intrinsicRotation + pages[i].rotation) % 360 })`.
Because the viewport is built at CSS scale (dpr lives only in the canvas transform, §1.3), no dpr
factor appears here. During CSS pre-scale (zoom phase 1, §3.2) drawing is allowed; the viewport
used is the *new* zoom's viewport, which matches the shell's new CSS size — correctness is
independent of the stale raster underneath.

**Render time (PDF → screen):** every annotation redraw maps stored geometry through
`toViewportPoint`/`rectToViewport` with the *current* viewport. This is the whole re-anchoring
story: zoom and `PageRef.rotation` changes produce a new viewport; stored coordinates never
change. Rect/quad rects are stored lower-left-anchored (§5.2 `RectPts`); `rectToViewport`
converts both corners and normalizes to top-left/size for canvas ops, so rotation cases fall out
of pdf.js's transform.

**Rotation rule restated (canonical):** rotating a page in the organizer changes only
`PageRef.rotation`; annotation coordinates are untouched and visually rotate with the page because
the viewport rotation includes it.

---

## 6. Per-tool interaction model (all ten `ToolId`s)

Common rules:

- Tool availability follows `entitlements.limits.allowedTools` (advisory; server re-checks on
  save). Free plan: `pen, highlighter, rect, comment, line`. Locked tools render with a lock badge
  and open the upsell dialog on click (foundation §7.2).
- Every committed annotation gets: `id: uuidv4()`, `page: i`, `author: session.displayName`,
  `timestamp: new Date().toISOString()`, tool defaults below; commit goes through
  `annotationOps` command `add` (§9) → store → layer redraw.
- Gestures shorter than 3 CSS px of travel are discarded for drag tools (accidental tap), except
  `comment` (click-to-place).
- `Escape` mid-gesture cancels without committing (wet canvas cleared).
- Style controls (color swatches, thickness slider 1–24 pt, opacity slider) live in the annotate
  toolbar and set per-tool defaults kept in `annotationsStore.toolStyles`.

Per-tool contract — **`PointsOrBounds` variant and field semantics are normative**:

| Tool | Variant produced | `content` | `thickness` | `opacity` | Gesture |
|---|---|---|---|---|---|
| `pen` | `points` (smoothed, ≥2) | `null` | stroke width in PDF pt (default 2) | 0–1 (default 1) | freehand drag |
| `highlighter` | `points` | `null` | band width in PDF pt (default 12) | default 0.45; rendered with `globalCompositeOperation='multiply'` | freehand drag |
| `text-highlight` | `quads` (1 rect per selected line fragment) | `null` | `0` (N/A) | default 0.4; multiply blend fill | text-layer selection |
| `text-underline` | `quads` | `null` | line weight in pt (default 1.5) drawn along each quad's baseline (bottom edge) | 1 | text-layer selection |
| `text-strikeout` | `quads` | `null` | line weight (default 1.5) drawn at each quad's vertical center | 1 | text-layer selection |
| `rect` | `bounds` | `null` | **>0 ⇒ hollow (stroke width); `0` ⇒ filled** (see §16-A1) | fill/stroke alpha (default 1 hollow, 0.3 filled) | drag box |
| `comment` | `bounds` (fixed 20×20 pt anchor box at click point) | comment text (editable) | `0` | 1 | click to place → popover |
| `link` | `bounds` (dragged region) | absolute `https://` URL | `0` | border rendered editor-only at fixed 1 px; stored opacity 1 | drag box → URL popover |
| `signature` (uploaded) | `bounds` (placed/resized image box) | PNG data URI ≤ 200 KB | `0` | 1 | place → drag/resize |
| `signature` (drawn) | `points` (one annotation per pad stroke, §16-A2) | `null` | pad stroke width (default 2.5) | 1 | signature pad dialog → place |
| `line` | `points` with **exactly 2** points | `null` | stroke width (default 2) | default 1 | drag; Shift constrains |

Tool controller details:

**pen** — `pointerdown` on annotation canvas: `setPointerCapture(pointerId)` (drag survives
leaving the shell; required on touch), start gesture, collect coalesced raw points in *viewport*
space (converting each to PDF at sample time is wasted work if cancelled; conversion happens once
on commit — but the wet preview draws in viewport space directly). On `pointerup`:
`smoothing.ts` → `smoothPenStroke(rawViewportPoints, {size: thickness*zoom}) → outline`, then take
the **centerline resample**: perfect-freehand is used for its input smoothing/ streamline; the
stored value is the smoothed centerline resampled by Ramer–Douglas–Peucker (ε = 0.75 CSS px) —
each surviving point mapped via `toPdfPoint`. Stored = `points` list; rendering reconstructs the
variable-width outline is **not** done — stroke is drawn as a round-cap/round-join polyline at
`thickness` (deterministic across client and pdf-lib export; P5).

```ts
// smoothing.ts
export function smoothPenStroke(raw: Pt[], opts: { streamline?: number; epsilonPx?: number }): Pt[];
// perfect-freehand getStroke for smoothing → centerline → RDP simplify. Pure; unit-tested for
// monotonic point-count reduction and endpoint preservation.
```

**highlighter** — same capture pipeline as pen, no perfect-freehand pressure dynamics
(`thinning:0`); straighter smoothing (higher streamline). Rendered under
`multiply` blend both on wet and committed layers (committed layer draws highlighter strokes
first, then other annotations, to keep multiply stacking stable).

**text-highlight / underline / strikeout** — tool active ⇒ text layer receives pointer events.
On `pointerup`, read `document.getSelection()`; if the range intersects this page's text layer:
`range.getClientRects()` → filter zero-area → merge rects on the same line (y-overlap ≥ 60% ⇒
union) → each rect converted corner-wise via `rectToPdf` → `quads.rects`. Selection is then
collapsed. Pages where pdf.js yields no text items disable these tools with a tooltip
(foundation R5). Multi-page selections split into one annotation per page.

**rect** — drag from `pointerdown` anchor to cursor; wet preview rubber-bands. Toolbar toggle
Hollow/Filled sets the §16-A1 encoding. Commit normalizes to positive width/height with
lower-left anchor in PDF space (`rectToPdf`). Minimum size 4×4 pt else discard.

**comment** — click places anchor (bounds = 20×20 pt box centered on click, clamped inside the
page). Immediately opens an editable popover (in `widget-layer`, `role="dialog"`) with a textarea;
Save commits with `content = text` (empty text on first save ⇒ annotation discarded); Cancel
discards. Rendered as a speech-bubble glyph; click in select mode reopens the popover; edits
update `content` + `timestamp` via `modify` command.

**link** — drag a region like rect; on release a popover asks for the URL. Validation:
`new URL(input)` must parse AND `protocol === 'https:'` (auto-prefix `https://` if scheme
missing); invalid keeps the popover open with an error. Commit: `bounds` + `content = url`. In
select mode the region shows a dashed border + chip with the hostname; Ctrl/Cmd+click opens the
URL (`noopener`).

**signature** — toolbar opens a chooser: *Upload PNG* or *Draw*.
*Upload:* file input accepts `image/png`; reject > 200 KB after data-URI encoding (schema cap)
with an inline error; then placement mode: ghost image follows cursor, click places `bounds` at
natural size scaled to fit ≤ 200×80 pt, then resize handles (aspect locked). `content` = data URI.
*Draw:* modal signature pad (fixed 3:1 canvas) using the pen pipeline; Accept converts each pad
stroke to a `signature`/`points` annotation, translated so the group's bounding box lands where
the user then clicks to place; committed as **one composite command** (§9) so undo removes the
whole signature.

**line** — drag start→end, wet preview. With **Shift** held (checked per pointermove), the
endpoint snaps to the nearest multiple of 45°:

```
dx = cur.x - start.x; dy = cur.y - start.y
theta = atan2(dy, dx)
snapped = round(theta / (PI/4)) * (PI/4)          # 0, ±45°, ±90°, ±135°, 180°
len = hypot(dx, dy)
end = { x: start.x + len*cos(snapped), y: start.y + len*sin(snapped) }
```

Snap math runs in viewport space (what the user sees); commit converts both points to PDF. The
`shift-constraint snapping` unit test asserts exact 0/45/90 outputs for representative vectors.

---

## 7. Adjustable partial vector ERASER (`packages/pdf-engine/src/eraser.ts`)

The eraser is an **editing mode, not a `ToolId`** — it never creates annotations of its own type
and is available on every plan (it only mutates existing annotations; server-side nothing changes
shape-wise). Toolbar exposes it next to the tools with a radius slider (**4–48 CSS px**, default
12). A circle cursor of the current radius follows the pointer.

### 7.1 Public API (pure — the unit-test surface)

```ts
export interface EraseResult {
  removedIds: string[];          // annotations fully consumed or replaced
  added: Annotation[];           // replacement fragments (fresh ids, style preserved)
}

/** One eraser step: circle at center (PDF points) with radius (PDF points). Pure. */
export function eraseAt(
  pageAnnotations: readonly Annotation[],
  center: Pt,
  radius: number,
): EraseResult;

/** Segment–circle intersection params t ∈ (0,1), ascending. Exported for tests. */
export function segmentCircleParams(a: Pt, b: Pt, c: Pt, r: number): number[];

/** Split one polyline by the circle; each returned run has ≥2 points. Exported for tests. */
export function splitPolyline(points: readonly Pt[], c: Pt, r: number): Pt[][];
```

Radius conversion at call site: `radiusPdf = radiusCssPx / zoom` (dpr is not involved; §5).
Continuous drags are handled by the caller sampling circles along the pointer path at spacing
`≤ radius/2` (linear interpolation between successive pointer positions) and applying `eraseAt`
sequentially to the evolving annotation set — this approximates the exact swept capsule with
error < radius/8, visually indistinguishable, and keeps the geometry to circle-only math.

### 7.2 Geometry — `splitPolyline` (the "eraser geometry" test target)

Erased predicate: `inside(p) = dist(p, c) ≤ r` (stroke *centerline* based; thickness is
intentionally ignored — erasing targets the path, which matches user expectation and keeps the
algorithm exact).

`segmentCircleParams`: solve `|a + t·d − c|² = r²`, `d = b − a` →
`(d·d)t² + 2(d·(a−c))t + (|a−c|² − r²) = 0`; return real roots in open interval `(0,1)`,
deduplicated (tangency), ascending. Degenerate `d·d < ε` ⇒ `[]`.

```
splitPolyline(points, c, r):
  runs = [];  cur = []
  keepPoint(p):  if cur empty or dist(p, cur.last) > ε: cur.push(p)
  closeRun():    if cur.length ≥ 2: runs.push(cur);  cur = []

  for i in 0 .. points.length-2:
    a = points[i]; b = points[i+1]
    if i == 0 and not inside(a): keepPoint(a)
    state = inside(a)                          # true = inside eraser
    for t in segmentCircleParams(a, b, c, r):
      p = lerp(a, b, t)
      if state:                                # exiting the circle → start keeping
        keepPoint(p)
      else:                                    # entering the circle → cut here
        keepPoint(p); closeRun()
      state = not state
    if not state: keepPoint(b)                 # segment tail is kept
    else: closeRun()                           # tail erased; run (if any) already closed above
  closeRun()
  return runs
```

Properties the unit tests assert: (a) a circle crossing the middle of a straight N-point stroke
yields exactly 2 runs; (b) original endpoints outside the circle are preserved verbatim
(**endpoint preservation**); (c) new endpoints lie exactly on the circle (|p−c| = r ± 1e-9);
(d) a circle covering the whole stroke yields 0 runs; (e) a non-intersecting circle yields 1 run
equal to the input; (f) multiple disjoint crossings yield the correct **split counts**.

### 7.3 Applying to annotations by variant

```
eraseAt(annots, c, r):
  removed = []; added = []
  for a in annots:
    switch a.pointsOrBounds.type:
      'points':
        runs = splitPolyline(a.points, c, r)
        if runs == [a.points unchanged]: continue          # fast path: no crossing & no point inside
        removed.push(a.id)
        for run in runs:
          if a.tool == 'line' and run.length < 2: skip
          added.push({ ...a, id: uuid(), pointsOrBounds: {type:'points', points: run},
                       timestamp: now() })                  # color/thickness/opacity/tool/author preserved
      'bounds' | 'quads':
        # bounds-type annotations are atomic: partial erase is meaningless for a rect/comment/
        # link/signature-image; the eraser DELETES the whole annotation when the circle
        # intersects its geometry.
        hit = circleIntersectsRect(c, r, boundsOf(a))       # for quads: any rect hit
              and (a.tool != 'rect-hollow-case' or circleNearRectEdge(c, r+thickness/2, rect))
        if hit: removed.push(a.id)
  return {removedIds: removed, added}
```

Refinement for hollow rects (`rect` with `thickness > 0`): hit only when the circle is within
`r + thickness/2` of the rect *outline* (its 4 edges), not anywhere in the interior — erasing
"through" an empty hollow rect must not delete it. Filled rects, quads, comments, links and
uploaded signatures use full-rectangle intersection.

`line` splitting naturally produces shorter 2-point lines (interior of a line segment has no
intermediate vertices; runs are `[a, entry]` and `[exit, b]`) — schema-valid `points` with 2 pts.

### 7.4 Undo integration

All `eraseAt` results within one pointer-drag accumulate into a single `erase` command
`{removed: Annotation[] (full copies), added: Annotation[]}` pushed on `pointerup` (§9) — one
Ctrl+Z restores the pre-drag state exactly, including original ids.

---

## 8. Selection & editing (`packages/pdf-engine/src/annotationOps.ts` + widget layer)

### 8.1 Hit-testing (pure functions, unit-tested)

```ts
export function hitTest(
  annots: readonly Annotation[],   // annotations of one page, in z-order (array order = paint order)
  p: Pt,                           // PDF points
  tolerancePdf: number,            // = max(4 css px / zoom, …) computed by caller
): Annotation | null;              // topmost hit (iterate in reverse paint order)
```

| Variant / tool | Test |
|---|---|
| `points` (pen/highlighter/signature-drawn) | `min over segments of pointToSegmentDistance(p, s) ≤ thickness/2 + tolerance` |
| `points` (line) | same, single segment |
| `bounds`, filled rect / comment / link / signature-upload | point-in-rect expanded by `tolerance` |
| `bounds`, hollow rect (`thickness>0`) | distance to rect outline ≤ `thickness/2 + tolerance` (interior clicks fall through — you can select things inside a hollow rect) |
| `quads` | point in any rect (expanded by `tolerance`); underline/strikeout additionally accept the full quad (thin lines need the fat target) |

`pointToSegmentDistance` is the standard projection-clamped formula; exported for reuse by the
eraser tests.

### 8.2 Selection model & handles

- `annotationsStore.selection: string[]` (annotation ids, single page at a time).
- Click (select mode) → topmost hit becomes the selection; Shift+click toggles membership;
  click empty space clears; drag on empty space = marquee (PDF-rect intersects annotation bbox).
- Selected annotations get: bbox outline (widget layer, DOM `div` positioned via
  `rectToViewport`), and handles:

| Type | Handles |
|---|---|
| `bounds` (rect, link, signature-upload) | 8 resize handles + move (drag body); signature-upload resize is aspect-locked (Shift unlocks) |
| `bounds` (comment) | move only (fixed-size anchor) |
| `points` | move (drag body) + 4 corner scale handles on the bbox — scaling maps every point through the bbox affine `p' = origin' + (p − origin) · (size'/size)` |
| `quads` | move only as a block (translate every rect); no resize (they are text-anchored; re-anchoring to different text means re-creating) |

- Move/resize live-updates a *draft* copy rendered on the committed canvas pass (original hidden),
  commit on pointerup as one `modify` command with `{before, after}` full snapshots.
- Arrow keys nudge selection by 1 pt (Shift: 10 pt) — each keydown burst (500 ms settle) is one
  `modify` command.
- Content editing: comment/link popovers (§6) issue `modify` with the new `content`.
- **Every mutation sets `timestamp: new Date().toISOString()`** on the resulting annotation
  (foundation §5.2: "edits update it"). Undo restores the previous timestamp (snapshots are full).

### 8.3 `annotationOps.ts` public surface

```ts
export type Command =
  | { kind: 'add';      page: number; annotations: Annotation[] }            // composite-capable (drawn signature)
  | { kind: 'delete';   page: number; annotations: Annotation[] }            // full copies for undo
  | { kind: 'modify';   page: number; before: Annotation[]; after: Annotation[] } // index-aligned
  | { kind: 'erase';    page: number; removed: Annotation[]; added: Annotation[] }
  | { kind: 'clearPage';page: number; removed: Annotation[] };

export class AnnotationOps {
  constructor(read: () => Annotation[], write: (next: Annotation[]) => void);  // bound to the store
  apply(cmd: Command): void;          // mutate + push on the page's undo stack, clear its redo stack
  undo(page: number): boolean;        // pop undo, apply inverse, push on redo
  redo(page: number): boolean;
  canUndo(page: number): boolean; canRedo(page: number): boolean;
  clearPage(page: number): void;      // builds + applies a clearPage command (undoable)
  resetAllStacks(): void;             // called after pageSequence ops (§9.4) and project load
}
```

---

## 9. Per-page undo / redo

### 9.1 Command model

A **command is one user-perceived gesture**, never a raw store delta: one pen stroke, one erase
drag (all its splits), one move/resize drag, one nudge burst, one popover save, one clearPage, one
multi-annotation paste/signature placement. Commands carry **full annotation copies** (not ids)
on both sides where needed — undo must work even after later commands changed neighbors, and
copies make inverse application trivial and allocation-cheap at our sizes (≤10k annots/project).

### 9.2 Per-page stacks — semantics (the unit-tested contract)

```
stacks: Map<pageIndex, { undo: Command[]; redo: Command[] }>   # lazily created
LIMIT = 100 per page (drop oldest on overflow)

apply(cmd):
  mutateStore(cmd, direction=forward)
  s = stacks.get(cmd.page); s.undo.push(cmd); s.redo.length = 0     # branch truncation
  markDirty()

undo(page):
  s = stacks.get(page); if s.undo empty: return false
  cmd = s.undo.pop(); mutateStore(cmd, direction=inverse); s.redo.push(cmd)
  markDirty(); return true

redo(page): symmetric (redo.pop → forward → undo.push)

mutateStore(cmd, dir):
  add:      forward = insert annotations;         inverse = remove by id
  delete:   forward = remove by id;               inverse = re-insert (original array position not
                                                  preserved; re-append — paint order change on undo
                                                  of delete is accepted and documented)
  modify:   forward = replace before→after by id; inverse = replace after→before
  erase:    forward = remove `removed` ids, append `added`; inverse = remove `added` ids, re-append `removed`
  clearPage:forward = remove all with .page==page; inverse = re-append `removed`
```

- Undo/redo is **isolated per page** (Stage 3 acceptance): `Ctrl+Z` targets
  `viewerStore.currentPage`; drawing on page 5 then page 7 then Ctrl+Z on page 5 undoes the page-5
  stroke and leaves page 7 intact. Tests assert exactly this interleaving plus
  clearPage→undo restoring all annotations with original ids/timestamps.
- `clearPage` is a normal command (undoable), triggered from the annotate toolbar with a confirm
  when the page has > 20 annotations.

### 9.3 Dirty tracking & Save interaction

Every successful `apply`/`undo`/`redo` calls `projectStore.markDirty('annotations')`. Undoing back
to the exact save point does **not** auto-clear dirty (no content hashing in v1 — cheap and
predictable; Save with unchanged payload is harmless). Save/autosave never mutate or clear the
stacks — undo history survives a Save. Project load and **any pageSequence operation** call
`resetAllStacks()` (§9.4).

### 9.4 Interaction with the organizer

Page-sequence ops re-index `annotation.page` (§11.3); per-page command objects hold stale page
indices afterwards, so the annotation stacks are **cleared** on any sequence op. The organizer has
its own single-level-N undo instead: a snapshot stack of `{pages, annotations}` (structural
sharing — arrays of shared immutable objects, so a snapshot is two array copies), capped at 50,
managed by `organizerStore`. This is decisive and cheap; cross-model command fusion is explicitly
rejected for v1.

---

## 10. Annotation sidebar (`features/annotate/AnnotationSidebar.tsx`)

- Toggled panel (right side, 320 px, collapsible; state in `project.settings.sidebarOpen`).
- **List**: all annotations across pages, grouped by page (sticky page headers "Page 3"), each row:
  tool icon + color chip, snippet (`content` first 80 chars for comment/link; tool name otherwise),
  **author** (`annotation.author` — displayName captured at creation, foundation §5.2),
  relative timestamp (title attr = full ISO). Sorted by `(page, timestamp)`.
- Virtualized with the same windowing utility if > 200 rows (plain list below that).
- **Date filter**: preset select — All / Today / Last 7 days / Last 30 days / Custom range (two
  date inputs) — filtering on `timestamp`. Filter state is ephemeral (not persisted).
- Secondary filters: by tool (icon toggles) and by author (dropdown, distinct authors) —
  future-proofs OQ3 with zero schema impact.
- **Click-to-navigate**: row click scrolls the viewer so the annotation's bbox is centered
  (`NavigationHistory.push({kind:'thumbnail', page, …})` — it is a jump-class navigation), then
  flashes the annotation (2 pulses of the selection outline) and selects it.
- **Edit**: pencil button — comment/link rows open their popover; style-only annotations open a
  mini style editor (color/thickness/opacity) issuing `modify` commands. **Delete**: trash button
  → `delete` command (undoable from the annotation's page). Both re-render list reactively.
- Annotation count vs `maxAnnotationsPerProject` meter at the panel footer (advisory, §7.2).

---

## 11. Organizer (Stage 4, client) — `features/organizer/*` + `pageSequence.ts`

### 11.1 UI

- Full-screen overlay grid (`ThumbnailGrid.tsx`) toggled from the NavBar; also a slim always-on
  thumbnail rail variant (same components, `variant='rail'`).
- Each cell: thumbnail (see 11.2), **current position number (1-based) as the primary label**, and
  a secondary line + tooltip with the **original source page**: `“{filename-short} p.{sourcePageIndex+1}”`
  plus a `rotation` badge when ≠0 — this satisfies "numbering before AND after rearrangement":
  current position is always the big number; provenance never changes, so after any rearrangement
  both are visible (e.g. big **4**, small *report.pdf p.9*). Cells of merged documents get a
  colored edge stripe per source document.
- Selection: click = single; Ctrl/Cmd+click = toggle; Shift+click = range; Ctrl/Cmd+A = all.
  Selected count + bulk action bar (rotate ⟲⟳, duplicate, delete, move-to-position input).
- **Drag-and-drop reorder**: HTML5-free custom pointer-based DnD (pointer capture; touch-friendly):
  dragging a selected cell drags the whole selection (stacked ghost with count badge); a drop
  indicator line shows the insertion gap; `Escape` cancels. Drop → `multiMove`. Auto-scroll near
  grid edges.
- Context menu / buttons per cell: rotate 90° CW/CCW, duplicate, delete.
- **Merge-insert**: "Insert pages…" opens a picker → uploads via
  `POST /api/projects/:id/documents` (`role='merged'`) when the project is saved, or loads purely
  client-side pre-save; then a source-page picker (thumbnails of the merged doc, multi-select,
  "all") and an insertion position (defaults to end / after current selection) → `insertMerged`.
  Client pre-checks combined `pages.length ≤ maxPages` (advisory).
- Every op runs through `organizerStore.applySequenceOp` (snapshot-undo §9.4, dirty marking) and
  the viewer relayouts reactively (offsets rebuilt; annotations re-render via remapped `page`).

### 11.2 Thumbnail rendering & cache

- Rendered with the **same** `PDFDocumentProxy` from `docSource` (never reload bytes), at
  `thumbScale = THUMB_W / pageWidthPts`, `THUMB_W = 140` CSS px × min(dpr, 2).
- Cache: LRU `Map<string, ImageBitmap>` keyed `“${documentId}:${sourcePageIndex}”` —
  **rotation and position are NOT in the key**; rotation is applied by CSS transform on the `<img>`
  /canvas element, so rotating pages costs zero re-renders. Cap: 120 entries or 32 MB
  (`bitmap.width*height*4` accounting), evict LRU; evicted bitmaps `.close()`d.
- Render queue: 2 concurrent, viewport-visible cells first (IntersectionObserver on cells,
  identical pattern to §2); placeholder = grey card with page number.
- Duplicated pages share the cache entry (same key) — free.

### 11.3 `pageSequence.ts` — operations and the annotation.page remap (foundation §4.6)

All ops are **pure**: `(state) → state`, where
`interface SequenceState { pages: PageRef[]; annotations: Annotation[] }`. They remap
`annotation.page` **atomically in the same operation** (canonical rule §4.6). This is the
"page ordering / rearrangement" unit-test surface.

```ts
export interface SequenceState { pages: PageRef[]; annotations: Annotation[] }

export function movePage(s: SequenceState, from: number, to: number): SequenceState;
/** indices: ascending, deduped; insertAt: index in the ORIGINAL array before which the block lands.
 *  Relative order of moved pages is preserved. */
export function multiMove(s: SequenceState, indices: number[], insertAt: number): SequenceState;
/** delta applied clockwise, additive mod 360 onto each PageRef.rotation. Annotations untouched (§5). */
export function rotatePages(s: SequenceState, indices: number[], delta: 90 | 180 | 270): SequenceState;
/** Copy inserted immediately after each source index; new PageRef.id; annotations deep-copied
 *  with fresh ids (and fresh timestamps NOT set — copies keep original timestamps/authors). */
export function duplicatePages(s: SequenceState, indices: number[]): SequenceState;
/** Removes pages and their annotations. Guard: result must keep ≥1 page (caller enforces, fn throws). */
export function deletePages(s: SequenceState, indices: number[]): SequenceState;
/** Insert PageRefs for documentId's sourcePageIndices at position `at` (rotation 0, fresh ids). */
export function insertMerged(s: SequenceState, at: number, documentId: string,
                             sourcePageIndices: number[]): SequenceState;
```

**Canonical remap algorithm** — every op is expressed as a *provenance list* and funneled through
one remapper (single code path = single test focus):

```
# Slot provenance for the new pages array:
#   {kind:'moved', from: oldIndex}          — the old page now lives here
#   {kind:'duplicated', from: oldIndex}     — a fresh copy of old page
#   {kind:'new'}                            — inserted merged page
# Old indices absent from any slot are DELETED.

remap(state, slots: Slot[], makePageRef: (slot, i) => PageRef): SequenceState:
  newPages = slots.map(makePageRef)

  indexMap = Map<oldIndex, newIndex>()          # 'moved' slots (each old index appears ≤ once)
  dupTargets = MultiMap<oldIndex, newIndex>()   # 'duplicated' slots
  for newIdx, slot in slots:
    if slot.kind == 'moved':      indexMap.set(slot.from, newIdx)
    if slot.kind == 'duplicated': dupTargets.add(slot.from, newIdx)

  newAnnots = []
  for a in state.annotations (original order):
    ni = indexMap.get(a.page)
    if ni != undefined:
      newAnnots.push(ni == a.page ? a : {...a, page: ni})   # identity preserved when unmoved
    # else: page deleted → annotation dropped (§4.6)
    for d in dupTargets.get(a.page):
      newAnnots.push({...a, id: uuid(), page: d})            # deep copy, fresh id (§4.6)

  return { pages: newPages, annotations: newAnnots }
```

Per-op provenance construction:

| Op | Slots |
|---|---|
| `movePage(from,to)` | old order with `from` removed and re-inserted at adjusted `to` (`to > from ⇒ to-1` after removal); all slots `moved` |
| `multiMove(indices, insertAt)` | remaining = old \ indices (order kept); block = indices (order kept); insert block at `insertAt − countRemovedBefore(insertAt)`; all `moved` |
| `rotatePages` | identity slots (`moved`, from=i) with `makePageRef` bumping `rotation = (r + delta) % 360` — indexMap is identity ⇒ annotations returned **unchanged by reference** |
| `duplicatePages(indices)` | walk old order; each slot `moved`; after each `i ∈ indices` insert `{duplicated, from:i}` |
| `deletePages(indices)` | old order minus `indices`, all `moved` — dropped indices ⇒ their annotations vanish |
| `insertMerged(at, doc, srcIdxs)` | old order as `moved` with `srcIdxs.length` `new` slots spliced at `at`; `makePageRef(new_k)` = `{id: uuid(), documentId, sourcePageIndex: srcIdxs[k], rotation: 0}` |

Unit tests (foundation Stage 4): each op × remap — move shifts indices correctly (annotations on
pages between `from` and `to` shift by 1); delete drops exactly the deleted pages' annotations;
duplicate deep-copies with new ids (and copies land on the duplicate's index); multiMove preserves
relative order of both the moved block and its annotations; rotate is an annotation no-op;
insertMerged shifts annotations on pages ≥ `at` by `srcIdxs.length`. Server re-validates
`annotation.page < pages.length` on Save regardless.

---

## 12. Client state — zustand stores (foundation §3 `apps/web/src/stores/`)

All stores are plain zustand (no middleware beyond `subscribeWithSelector`); pdf-engine classes
(`AnnotationOps`, `NavigationHistory`, `DocSourceRegistry`) are held as non-reactive refs in a
module-level `EngineContext` created per opened project, not inside stores.

### 12.1 Shapes

```ts
// stores/project.ts — identity, persistence, dirty/conflict state
interface ProjectStore {
  projectId: string | null;            // null = anonymous/unsaved session (P2)
  name: string;
  updatedAt: string | null;            // server updatedAt → next PUT's baseUpdatedAt
  documents: ProjectDTO['documents'];  // for content fetching
  docMetadata: ProjectPayload['docMetadata'];
  settings: Record<string, unknown>;   // client-pinned keys: §12.5
  dirty: { pages: boolean; annotations: boolean; settings: boolean; meta: boolean };
  saveState: 'idle' | 'saving' | 'autosaving' | 'conflict' | 'error';
  lastSavedAt: string | null; lastAutosaveAt: string | null;
  markDirty(k: keyof ProjectStore['dirty']): void;
  buildPayload(): ProjectPayload;      // assembles from all stores; the ONLY payload builder
  save(): Promise<void>; saveAs(name: string): Promise<void>;   // §12.3
  load(projectId: string): Promise<void>;                       // §12.4
}

// stores/viewer.ts
interface ViewerStore {
  zoomMode: ZoomMode;                  // §3.1
  zoom: number;                        // resolved numeric zoom
  currentPage: number;                 // dominant visible page (0-based)
  pageCount: number;                   // = pages.length mirror
  navVersion: number;                  // bumped when NavigationHistory changes (button enablement)
  activeTool: ToolId | 'select' | 'eraser';
  eraserRadiusPx: number;
  setZoomMode/ setCurrentPage/ requestPageJump(page, kind)/ …
}

// stores/annotations.ts
interface AnnotationsStore {
  annotations: Annotation[];           // the authoritative array (whole project)
  pages: PageRef[];                    // co-located: sequence ops replace both atomically
  selection: string[];
  toolStyles: Record<ToolId, { color: string; thickness: number; opacity: number; fill?: boolean }>;
  byPage(page: number): Annotation[];  // memoized index, invalidated on array replace
  applyCommand(cmd: Command): void;    // delegates to AnnotationOps (§8.3) then markDirty('annotations')
  undo(page: number): void; redo(page: number): void;
}

// stores/organizer.ts
interface OrganizerStore {
  open: boolean; selection: string[];  // PageRef ids (stable across reorder — ids, not indices)
  snapshots: { pages: PageRef[]; annotations: Annotation[] }[]; snapshotIndex: number;  // §9.4
  applySequenceOp(op: (s: SequenceState) => SequenceState): void;
    // = push snapshot, run op, write pages+annotations to annotationsStore,
    //   engine.annotationOps.resetAllStacks(), markDirty('pages'), viewer relayout
  undo(): void; redo(): void;
}
```

`sessionStore` (Stage 1) supplies `user.displayName` (annotation author) and
`entitlements: EntitlementsDTO` (tool locks, autosave flag, limits meters).

### 12.2 Dirty tracking & autosave trigger

- Any mutation path calls `markDirty(section)`. `isDirty = any(dirty.*)`.
- **Autosave (premium-only, foundation §7.1/§7.2):** armed only when
  `entitlements.limits.autosave === true` AND `projectId !== null`. Trigger: a
  `subscribeWithSelector` watcher on `isDirty` starts/resets a **30 s debounce** (foundation R6);
  on fire, if still dirty and no save in flight → `POST /api/projects/:id/autosave` with
  `buildPayload()`; success sets `lastAutosaveAt` and **does not clear dirty** (autosave is a
  recovery snapshot, not a Save — `projects` row untouched per §5.3). Failures (429/413/402) log +
  back off ×2 up to 5 min; 402 disarms (entitlement changed).
- `beforeunload` handler: if `isDirty`, show the native prompt; no network in the handler.

### 12.3 Save / Save As / conflict (409)

```
save():
  saveState='saving'
  PUT /api/projects/:id  body = { ...buildPayload(), baseUpdatedAt: updatedAt }
  200 → apply ProjectDTO: updatedAt = fresh; dirty = all false; saveState='idle'; toast "Saved"
  409 CONFLICT → saveState='conflict'; open ConflictDialog:
      [Reload their version]  → load(projectId)   # discards local; confirm first, offers
                                                  # "download my version as JSON" escape hatch
      [Overwrite]             → GET /api/projects/:id (fresh updatedAt only) →
                                re-PUT with baseUpdatedAt = fresh.updatedAt → 200 path
      (foundation §5.4 reload-or-overwrite)
  403/413 (limits) → saveState='error'; surface envelope message + upsell if PLAN_REQUIRED-ish
saveAs(name):
  if projectId == null: →  POST /api/projects (multipart: primary bytes + payload)  # first save
  else:                 →  POST /api/projects/:id/copy {name}; then navigate to the new project id
                           (original untouched — Stage 4 acceptance)
```

Anonymous flow (P2): everything works in-memory; Save prompts login/register, then runs the
`POST /api/projects` first-save path with the in-memory primary bytes + payload. Merged documents
added pre-save are uploaded (`POST /:id/documents role=merged`) immediately after project
creation, before the first PUT, and their client-temp documentIds are rewritten in `pages`.

### 12.4 Load & autosave-recovery prompt (foundation revisions endpoints)

```
load(projectId):
  dto        = GET /api/projects/:id
  recovery   = GET /api/projects/:id/revisions/latest-autosave     # 200 payload | 204 none
  if recovery is 200 and recovery.createdAt > dto.updatedAt:
      show RecoveryDialog("An autosaved version from {rel-time} is newer than the last save."):
        [Recover]      → adopt recovery.payload as working state; dirty = all true
                         (user must Save to persist; matches Stage 4 e2e "accept recovery")
        [Discard]      → proceed with dto payload
  fetch document bytes: GET …/documents/:docId/content per dto.documents (primary first, merged lazily
                        on first PageRef touch) → docSource.load(...)
  hydrate stores: pages/annotations → annotationsStore; settings/meta/name/updatedAt → projectStore
  seed NavigationHistory with settings.lastPage; engine.annotationOps.resetAllStacks()
```

### 12.5 `settings` payload (client-pinned keys; opaque to server per foundation)

`{ zoomMode: ZoomMode; lastPage: number; sidebarOpen: boolean; organizerVariant: 'grid'|'rail' }` —
written into `buildPayload().settings`; unknown keys preserved round-trip (spread), so future
additions don't churn `schema_version`.

---

## 13. Accessibility & touch

**Keyboard reachability:** every NavBar/toolbar/sidebar/organizer control is a real
`<button>`/`<input>` in DOM order; the page list container is `tabindex=0` (receives the §4.2
map); roving tabindex within toolbars (arrow keys move, one tab stop per toolbar). Organizer grid:
`role="listbox"` `aria-multiselectable`, cells `role="option"` with arrow-key 2D navigation,
Space=select, Ctrl+X/V keyboard move (cut selection, paste after focused cell) as the DnD
equivalent. Focus rings never suppressed.

**ARIA:** page shells `role="region"` + label (§1.1); NavBar `role="toolbar"` labels; jump input
`aria-label="Page number"` with `aria-describedby` total; back/forward `aria-disabled` mirrors
`canBack/canForward`; sidebar list `role="list"`, rows `role="listitem"` with an accessible name
`"{tool} by {author}, page {n}, {date}"`; popovers `role="dialog"` `aria-modal` with focus trap +
return-focus; toasts `role="status"`; annotation canvas `aria-hidden="true"` (annotations are
surfaced accessibly through the sidebar, which is the screen-reader path). Live region announces
page changes ("Page 12 of 150") politely, throttled.

**Pointer & touch:** all interactions use Pointer Events exclusively. Drawing surfaces set
`touch-action: none` **only while a drawing tool is active** (otherwise pan/pinch native gestures
own the viewport); `setPointerCapture` on every drag gesture (draw, erase, move/resize, DnD) so
strokes survive leaving the element — this is the touch-drawing correctness lynchpin.
`pointerType==='touch'` with a second touch cancels an in-progress stroke (< 250 ms old) and hands
over to pinch-zoom. Pinch-zoom implemented on the scroll container via two-pointer tracking →
§3.4 anchored zoom. Hit tolerance doubles for touch. Palm rejection: when `pointerType==='pen'`
events are seen in a gesture window, concurrent touch pointers are ignored.

**Contrast/motion:** selection/handles meet 3:1 against both page white and dark UI; flash
animation respects `prefers-reduced-motion`.

---

## 14. Performance summary (engineering constraints, per foundation R7)

| Concern | Mechanism | Section |
|---|---|---|
| Draw latency | wet-ink canvas only repaints during gestures; 1 redraw/frame via rAF; coalesced events | §1.4 |
| Committed redraw cost | vector redraw per page only, rAF-coalesced invalidation; PDF raster never repaints on annotation edits | §1.4 |
| Memory on 100+ pages | windowed mounts, ≤8 live canvas pairs, `width=0` backing-store release, 16.7 MP per-canvas cap | §2.3 |
| Zoom responsiveness | CSS pre-scale then async re-render; annotations redraw vector-crisp immediately | §3.2 |
| Render contention | 2-concurrent pdf.js render queue, priority by viewport distance, cancel on exit | §2.3/§2.4 |
| Thumbnails | shared PDFDocumentProxy, LRU ImageBitmap cache (120 / 32 MB), rotation via CSS not re-render | §11.2 |
| Large annotation sets | per-page memoized index `byPage`, sidebar virtualization > 200 rows | §10/§12 |
| Layout math | prefix-sum offsets + binary search; idle-batched real page sizes with scroll compensation | §2.1 |
| GC pressure | pure sequence ops share unchanged objects; snapshots are two array copies | §11.3/§9.4 |

Budgets: first page visible < 1.5 s for a 10 MB doc (worker parse dominant); scroll at 60 fps with
render tasks off-main-thread (pdf.js worker); wet-ink pointer-to-paint < 16 ms.

---

## 15. Acceptance-criteria & test alignment (foundation §8)

| Foundation criterion / named test | Where satisfied in this spec |
|---|---|
| S2: 150-page PDF, ≤2 canvases per viewport rendered eagerly | §2.3 render queue (2 concurrent) + §2.4 `pump()` |
| S2: jump→back returns to prior page; browser back mirrors jump entries | §4.3–§4.5 |
| S2 **coordinate conversion** unit tests (zoom {0.5,1,2} × rot {0,90,180,270} round-trip) | §5 `coords.ts` pure functions |
| S2 **navigation history** unit (push/back/forward/truncate-on-new-branch) + e2e | §4.3 branch-truncate contract; §4.5 popstate protocol |
| S3: drawing at any zoom stores identical PDF-point coords; zoom-change redraw stays anchored | §5 draw-time conversion + render-time re-anchoring; §3.2 vector redraw |
| S3: undo/redo isolated per page; **undo/redo stack semantics incl. clearPage** | §9.2 pseudo-code contract |
| S3: **eraser geometry** (split counts, endpoint preservation) | §7.2 `splitPolyline` properties (a)–(f) |
| S3: shift-constraint snapping | §6 line tool math |
| S3: eraser splits stroke into two annotations preserving style | §7.3 fragment construction (`{...a, id: uuid()}`) |
| S3: free user premium tools locked (server rejects forged save) | §6 common rules (advisory) + foundation §7.2 (authoritative) |
| S3 e2e: draw pen + rect, save, reload, same coords | §6 commit paths + §12.3/§12.4 payload round-trip |
| S4 **page ordering / rearrangement** unit suite (every op × remap) | §11.3 remap algorithm + per-op provenance table |
| S4: reorder+rotate+duplicate+delete+merge → Save → reload exact | §11.3 pure ops + §12.3 Save + §12.4 load |
| S4: Save As leaves original untouched | §12.3 `saveAs` → `POST /:id/copy` |
| S4 e2e **reopening** | §12.4 load flow |
| S4 e2e **autosave recovery** (kill tab, reopen, recover) | §12.2 autosave loop + §12.4 RecoveryDialog |
| S4: concurrent second-tab save → 409 flow | §12.3 ConflictDialog (reload-or-overwrite, §5.4) |
| All controls keyboard-reachable | §4.2 + §13 |

Node-unit-testable modules (no browser): `coords.ts`, `history.ts`, `eraser.ts`,
`pageSequence.ts`, `annotationOps.ts` stacks, `smoothing.ts`, windowing pure functions (§2.4).

---

## 16. AMENDMENTS / CONFLICTS WITH FOUNDATION

No contradictions found. Four gaps required pinning; one naming inconsistency noted.

**A1 — Rect hollow/filled encoding (gap).** `AnnotationSchema` has no fill flag, and §5.2 pins
`content = null` for `rect`. Pinned here: `rect` with `thickness > 0` = hollow (stroke weight =
thickness); `thickness === 0` = filled (fill alpha = `opacity`). This extends §5.2's "thickness:
0 where N/A (comment, link, uploaded signature)" list with a meaningful fourth zero case, within
the existing schema (no shape change). Export (Stage 5) must honor the same encoding.

**A2 — Multi-stroke drawn signature (gap).** The schema's `points` variant holds one polyline and
has no grouping field. Pinned: each pad stroke becomes its own `signature` annotation; placement
commits them as one composite `add` command (§8.3) so undo/delete treats the signature as a unit
within the session. After reload they are independent annotations (acceptable; schema-conformant;
P5 vector rule preserved — no rasterization of drawn signatures).

**A3 — Eraser is not a `ToolId` (clarification).** Foundation lists ten tools and separately ships
`eraser.ts`. Pinned: the eraser is an edit mode available on all plans; it produces no annotation
of an "eraser" type, only mutates/splits existing ones (fragments keep the source annotation's
`tool`). No entitlement question arises because saved payloads contain only the ten ToolIds.

**A4 — Stored pen stroke fidelity (clarification of §2 "perfect-freehand … output resampled to
our point-list shape").** Pinned: perfect-freehand is used for input smoothing; the **persisted**
value is the simplified centerline (RDP ε≈0.75 css px at draw zoom) rendered everywhere as a
round-cap constant-width polyline at `thickness`. Variable-width outlines are not persisted (the
schema cannot express them, and export parity with pdf-lib requires a deterministic shape).

**A5 — Store filename spelling (inconsistency in foundation §3).** Foundation lists stores as
`…, organiser, compare` but the feature directory as `features/organizer/`. Pinned: American
spelling everywhere in code — `stores/organizer.ts`. Foundation §3's store list should be amended
accordingly.

---

*End of 01-frontend-pdf-engine.md. Downstream: Stage 5 export and Stage 6 compare consume
`docSource.ts`, `coords.ts`, `NavigationHistory` and the A1/A2/A4 pinned encodings above.*
