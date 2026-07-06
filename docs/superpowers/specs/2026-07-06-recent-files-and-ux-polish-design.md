# WS1 — Recent Files Landing Page + UI/UX Polish Pass (Design Spec)

Date: 2026-07-06 · Author: Fable architecture agent · Status: DESIGN ONLY (no source changes)

Conforms to `docs/architecture/00-foundation.md` (canonical) and `01-frontend-pdf-engine.md`.
Deviations are called out explicitly as **Foundation amendments** in §4. Locked product decision
applied throughout: **professional restraint** — no persistent flashing, single gentle pulse,
+15–20% sizing on key controls, WCAG-safe.

---

## 1. Summary & scope

### In scope

| # | Item | One-liner |
|---|---|---|
| S1 | Recent Files landing page | First authed screen shows recently opened documents with one-click reopen; serious-legal look; all existing dashboard features preserved. |
| S2 | `lastOpenedAt` tracking | Server-tracked (recommended, see §2.1) — additive column + DTO field. |
| S3 | Highlight tool button | Separate button LEFT of Rectangle; filled rect, border width 0, visually distinct. Implemented as a **rect preset** (recommended, see §2.3) — no `ToolId` change. |
| S4 | Sidebar tool-TYPE filter | Always-visible chip row in `AnnotationSidebar`; pure predicate in `sidebarFilters.ts`, unit-tested. |
| S5 | Prominent Undo | Bigger, labelled, high-visibility Undo (and paired Redo) in the annotate toolbar. |
| S6 | Hotkeys | Ctrl/Cmd+Z = Undo (already implemented — harden scoping); Ctrl/Cmd+F = in-app Find (new minimal find feature, §2.4); correctly scoped, no inappropriate browser-find hijack. |
| S7 | Tooltips everywhere | One short sentence per interactive control; copy table in §5.3.5. |
| S8 | Rail-view attention | Grid View + Close buttons in the rail: large, high-contrast, SINGLE gentle pulse on rail open, then static. |
| S9 | Global sizing pass | +15–20% on key controls + subtle hover-scale, in `styles/global.css`, reduced-motion-safe. |

### Out of scope

- Any `AnnotationSchema` / `ToolId` / `PointsOrBounds` change (S3 deliberately avoids one — see §2.3 and §4).
- OCR-based find on scanned pages (WS4). Find v1 searches the pdf.js text layer only (born-digital text); scanned pages simply produce no matches (honest empty state, §8).
- Image documents/objects (WS2), blur/redaction/compression (WS3), text objects (WS4).
- Server-side ordering/pagination changes to `GET /api/projects` (client sorts ≤100 summaries).
- Redesigning Pricing/Auth/Compare pages (they inherit the global sizing pass only).

---

## 2. Approaches & recommendations

Four decisions carry the design; each evaluated with 2–3 options.

### 2.1 D1 — Where does "recently opened" live?

| Option | Mechanics | Pros | Cons |
|---|---|---|---|
| **A. Server-tracked `last_opened_at` (RECOMMENDED)** | Nullable `timestamptz` on `projects`; `GET /api/projects/:id` (the project-open path) sets it to `now()`; surfaced via `ProjectSummaryDTO.lastOpenedAt`. | Cross-device (a legal user on office desktop + home laptop sees the same list); survives cache clears; server-generated value, zero client input to trust; trivially additive. | A GET with a side effect (needs an explicit foundation amendment, §4.3); one extra `UPDATE` per project open. |
| B. Client `localStorage` | `{projectId → openedAtIso}[]` map keyed per user id, written by `editorLoader`. | Zero server change; no migration. | Per-device and per-browser — the "serious-legal" persona explicitly expects reliability; lies after cache clear; must be reconciled against deleted projects; per-user keying on a shared machine is fragile. |
| C. Hybrid (server + localStorage cache) | B as optimistic cache, A as truth. | Instant paint before fetch. | Two sources of truth for a list that paints in one round-trip anyway; not worth it at v1. |

**Recommendation: A.** Rationale: "clear recently-opened docs" and one-click reopen must be
*trustworthy* to a legal audience; only the server can be. The GET-side-effect concern is
narrow and safe: the written value is server-generated `now()` (no client-controlled data), it
never touches `updated_at` (the optimistic-concurrency token — see the hard rule in §4.1), and
a CSRF-forced GET can at worst refresh a timestamp the victim's own dashboard shows. Amendment
recorded in §4.3 with a POST-beacon alternative if reviewers reject write-on-GET.

### 2.2 D2 — Route shape for the landing page

| Option | Shape | Pros | Cons |
|---|---|---|---|
| **A. Evolve `DashboardPage` → `HomePage`, served at `/` (RECOMMENDED)** | `/` renders `HomePage` (Recent Files hero on top; usage/plan/subscription/create/all-projects below). `/dashboard` becomes `<Navigate to="/" replace>` for old bookmarks. | One surface, zero feature duplication ("preserve all existing dashboard features" is structural, not a copy); no second data fetch; `RequireAuth` unchanged. | `/` route element switches on auth (already does — it currently redirects by status). |
| B. New `/recent` page + keep `/dashboard` | Two pages, `/` → `/recent`. | Smaller diff to DashboardPage. | Splits usage meters/plan/create across pages or duplicates them; two fetches; navigation ambiguity ("where are my projects?"). |

**Recommendation: A.** The existing dashboard sections are *reorganized, not removed* (§5.3.1).

### 2.3 D3 — Highlight button: new `ToolId 'highlight'` vs rect preset

| Option | Mechanics | Pros | Cons |
|---|---|---|---|
| **A. Rect preset via a web-level UI tool id (RECOMMENDED)** | `ActiveTool` (web `stores/viewer.ts`, NOT shared) gains `'highlight'`. Picking it arms the rect gesture controller with a dedicated style slot; the **committed annotation is a plain canonical `rect`**: `fill:true, thickness:0`, default `color:#ffe066`, `opacity:0.35`. | Zero shared-schema change — `AnnotationSchema` stays pinned; no server tool-validation, `PLAN_LIMITS.allowedTools`, export, hit-test, or eraser changes (rect paths already handle `fill:true` per foundation §11 A-RECT); free-plan availability falls out of `rect` being free; old clients/exports render it perfectly. | Sidebar/exports label it "Rectangle" unless the UI derives a display kind; a user's own filled rectangle is indistinguishable from a highlight (mitigated: display-kind heuristic below is honest — it labels *appearance*, not intent). |
| B. New `ToolId 'highlight'` (additive enum member) | Extend `ToolIdSchema`, `PLAN_LIMITS.allowedTools` (both plans), `TOOL_PLAN_MAP`, server save-validation fixtures, `TOOL_LABELS`, `exportPdf.ts` branch, hit-testing/eraser dispatch. | First-class identity: exact sidebar filtering, future multiply-blend rendering keyed off the tool. | Touches the **pinned canonical enum** plus engine + API + export test surfaces for what is, today, purely a styling default — disproportionate for a UX-polish workstream; risks colliding with Opus's cross-WS object-model merge (§4.5). |

**Recommendation: A**, with a **display-kind helper** so the UI still *reads* right:
`displayKind(a): ToolId | 'highlight-area'` in `sidebarFilters.ts` returns `'highlight-area'`
for `a.tool==='rect' && a.fill===true && a.thickness===0`, else `a.tool`. Sidebar snippets and
chips use it ("Highlight (box)" label); the *filter predicate* itself operates on display kinds
so highlights are filterable separately from hollow/stroked rectangles. This is a pure,
unit-tested classification of appearance — no schema field claims intent it can't verify.

**Rendering note (restraint over cleverness):** the highlight renders through the existing
filled-rect path (source-over alpha 0.35). Text under a 0.35-alpha yellow fill remains legible.
Multiply blend (like the freehand `highlighter`) would be nicer but has no schema carrier under
option A; if Opus's reconciliation later promotes `'highlight'` to a ToolId (§4.5 fallback), the
preset's stored shape migrates by a pure map (`tool:'rect', fill, thickness:0` → `tool:'highlight'`)
and multiply blend comes with it. Not blocking for v1.

### 2.4 D4 — Ctrl+F: minimal in-app Find vs "dependency flag only"

| Option | Pros | Cons |
|---|---|---|
| **A. Minimal in-app Find bar (RECOMMENDED)** | The hotkey requirement is only meaningful with a target; the engine already ships `extractPositionedText` (pdf.js text + positions), so a pure match helper + a thin bar is small; `NavEntryKind` already reserves `'search'` (01 §4.3) — the architecture anticipated this. | New feature in a polish workstream (scoped hard: literal substring, case-insensitive, next/prev, count — no regex, no whole-word, no cross-page-boundary matches v1). |
| B. Bind Ctrl+F to a toast "Find coming soon" and flag as dependency | Tiny. | Hijacking browser find to show a stub is worse than not binding at all; fails the brief. |
| C. Don't bind Ctrl+F in the editor (browser find over the text layer) | Zero work. | Browser find over a *virtualized* page list only searches mounted pages (≤8 windows live per 01 §2.3) — it is silently broken; that is precisely the "inappropriate hijack/none" trap the brief warns about. |

**Recommendation: A.** Option C's virtualization hole is the decisive argument: in this app the
browser's own find is *already* wrong inside the editor, so claiming Ctrl+F there is correct UX,
while **not** claiming it anywhere else (Home, Pricing, Compare) leaves native find intact where
it works. Scope fence in §5.1.2.

---

## 3. Architecture & data flow

### 3.1 Recent Files (S1/S2)

```
open project ──► GET /api/projects/:id ──► projects/service.getProject()
                                             ├─ ownership check (404 semantics unchanged)
                                             ├─ SELECT … (response payload)
                                             └─ UPDATE projects SET last_opened_at = now()
                                                WHERE id = :id            ← never touches updated_at

Home mount ──► GET /api/projects?limit=100 ──► ProjectSummaryDTO[] (+ lastOpenedAt)
                     │
                     ▼  (client, pure helper — apps/web/src/features/home/recent.ts)
        sortByRecency(summaries) = sort by coalesce(lastOpenedAt, updatedAt) desc
                     │
        ┌────────────┴─────────────┐
        ▼                          ▼
  RecentFiles hero            "All projects" section
  (top 6 cards, reopen)       (existing ProjectList table, full features)
```

Package-graph flow: `shared` (DTO field) → `api` (column + touch) and → `web` (render/sort).
`pdf-engine` untouched by S1/S2. No new endpoint; no pagination change (≤100 summaries, client
sort is O(n log n) over ≤100 — foundation §5.4's "adequate at v1 scale" argument applies).

### 3.2 Highlight preset (S3)

```
AnnotateToolbar: [Select] [Pen] [Highlighter] … [Highlight] [Rect] …   ← Highlight LEFT of Rect
                                                    │
                              stores/viewer.ts  ActiveTool += 'highlight'   (web-only type)
                              stores/annotations.ts  toolStyles keyed by StyleToolId = ToolId|'highlight'
                                                    │  (own slot: color #ffe066, opacity .35)
                              rect gesture controller (existing toolGeometry drag-box path)
                                                    │ on commit
                              Annotation { tool:'rect', fill:true, thickness:0, … }  ← CANONICAL, unchanged
```

Everything downstream of commit (undo command stack, hit-test, eraser, export, server
validation) sees a plain filled rect. The `'highlight'` id **never leaves the web layer**: the
save payload contains only canonical ToolIds (guard: the commit mapper is the single exit point,
unit-tested in §6).

### 3.3 Find (S6)

```
Ctrl/Cmd+F (window listener, EditorPage only) ──► viewerStore.findOpen = true
FindBar input (debounce 200 ms)
   │
   ▼
FindController (web, thin orchestration)
   ├─ per-page text cache: Map<pageKey, PositionedItem[]>,
   │     pageKey = `${pages[i].documentId}:${pages[i].sourcePageIndex}`   ← rotation-independent,
   │     survives reorders, invalidated only on project reload            (text never changes)
   ├─ pdf-engine `findTextMatches(items, query)`  ← NEW pure helper (§5.1.1)
   └─ results: TextMatch[] = { page, rects: RectPts-like[] (PDF points, y-up) }
   │
   ▼
viewerStore { findMatches, findActiveIndex }
   ├─ Enter / Shift+Enter → step index; page jump = NavigationHistory.push({kind:'search', page})
   │     (kind 'search' already exists in NavEntryKind — no engine history change)
   └─ per-page FindOverlay (absolutely positioned divs; PDF→CSS via coords.ts)
         — ephemeral: never enters annotationsStore, never saved, cleared on Esc/close
```

Coordinate rule honored: match rects are PDF points y-up end-to-end; conversion to CSS happens
only at the drawing surface via `coords.ts` (foundation §5.2.1).

### 3.4 Styling system (S5/S8/S9)

All sizing/motion lands in `styles/global.css` as tokens, so WS2–WS4 controls inherit it free:

- New tokens: `--ctl-scale` applied as concrete bumped values (CSS has no unit-safe multiply
  across shorthands; we bump the literal values, documented next to each, +15–20%).
- New utility classes: `.btn-major` (Undo/Redo, primary landing CTAs), `.btn-attention`
  (rail Grid View/Close), `.hover-raise` behavior folded into `.btn`/`.tool-btn` hover.
- One keyframe `attention-pulse`, `animation-iteration-count: 1`, guarded by
  `@media (prefers-reduced-motion: reduce)` (pattern already established by `.shake`).

---

## 4. Contract changes (foundation amendments — all additive)

### 4.1 Postgres DDL (drizzle `apps/api/src/db/schema.ts` + generated migration)

```sql
-- migration NNNN_recent_files.sql (via pnpm run db:generate)
ALTER TABLE projects ADD COLUMN last_opened_at timestamptz;  -- NULL = never opened since deploy
```

Drizzle: `lastOpenedAt: timestamp('last_opened_at', { withTimezone: true })` (nullable, no
default). **Hard rule:** the open-touch `UPDATE` sets *only* `last_opened_at`; `updated_at`
remains exclusively the Save/optimistic-concurrency token (foundation §5.4). No new index —
recency ordering is client-side over ≤100 rows; `projects_owner_updated_idx` still serves the
list query.

### 4.2 `@pdfsuite/shared/src/project.ts`

```ts
export const ProjectSummaryDTOSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  pageCount: z.number(),
  annotationCount: z.number(),
  updatedAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  lastOpenedAt: z.string().datetime().nullable(),   // NEW — null = never opened
});
```

Server always emits the field (API and SPA deploy together; required-nullable keeps the parse
strict). `ProjectDTOSchema`, `ProjectPayloadSchema`, `AnnotationSchema`, `ToolIdSchema`:
**unchanged — zero deltas** (enumerated for the cross-WS reconciliation: WS1 adds no annotation
object types and no ToolId members).

### 4.3 Foundation §5.3 amendment — `GET /api/projects/:id` side effect

Amend the endpoint row: *"Side effect: sets `projects.last_opened_at = now()` (recency metadata
only; never `updated_at`; still 404 for non-owners with no existence leak; still RL `general`)."*
The other GETs (`/revisions*`, `/documents/:docId/content`, list) do **not** touch it.

**Recorded alternative** (if write-on-GET is rejected in review): additive
`POST /api/projects/:id/opened` — `session+csrf`, empty body, 204, RL `general` — fired
fire-and-forget by `editorLoader` after a successful project GET. Same column, same DTO. The
recommendation stands on §2.1's reasoning; either variant is a one-file API change.

### 4.4 Engine addition (new file, no existing surface changed)

`packages/pdf-engine/src/textSearch.ts` — pure, framework-free:

```ts
export interface TextMatch {
  /** Bounding rects in PDF points, y-up (one per PositionedItem the match spans). */
  rects: { x: number; y: number; width: number; height: number }[];
  /** Index of the first spanned item + char offset, for stable active-match identity. */
  itemIndex: number;
  charOffset: number;
}
/** Case-insensitive literal substring search over one page's positioned items.
 *  Items are joined with single spaces (matching visual word gaps); matches may span
 *  item boundaries; sub-item x extents are approximated by proportional width slicing. */
export function findTextMatches(items: readonly PositionedItem[], query: string): TextMatch[];
```

Exported from the engine index alongside `extractPositionedText`. (Proportional slicing is an
approximation — per-glyph metrics aren't in `PositionedItem`; the overlay is a soft focus ring,
not a legal artifact, so this is acceptable and documented. WS4's OCR work may later refine it.)

### 4.5 Cross-workstream reconciliation note (required by the context pack)

- **WS1 adds nothing to the annotation/object model.** The Highlight decision (§2.3) is a web
  UI preset over the existing `rect` + `fill` (foundation §11 A-RECT). If Opus's merged
  amendment instead adopts either (a) `objects?: DocObject[]` on `ProjectPayload` (WS2–WS4
  additions) or (b) `ToolId` extension, WS1 is compatible with both: under (b), promote the
  preset to `ToolId 'highlight'` with a pure stored-shape migration (`rect+fill+thickness:0 →
  highlight`) and delete the display-kind heuristic. WS1 deliberately does not pre-commit the
  enum so Opus merges from a clean slate.
- **Shared page-text cache:** Find's `Map<documentId:sourcePageIndex, PositionedItem[]>` is the
  same cache WS4 (OCR/text) will want. Recommend Opus hoists it to a small shared module
  (`apps/web/src/engine/pageTextCache.ts`) when WS4 lands; WS1 builds it in that file/shape from
  day one so WS4 imports rather than duplicates.
- `ProjectSummaryDTO.lastOpenedAt` is orthogonal to WS2's possible summary extensions (additive
  fields compose).
- The global sizing tokens/classes (§3.4) restyle any WS2–WS4 controls automatically **iff**
  they use `.btn`/`.btn-small`/`.tool-btn`/`.input` — note to implementers of other workstreams.

---

## 5. Work breakdown (engine / API / web)

### 5.1 Engine (`packages/pdf-engine`)

1. **5.1.1 `src/textSearch.ts`** (new, §4.4) + `src/textSearch.test.ts`. Pure; no pdf.js import
   (consumes `PositionedItem[]`), so tests are plain Node/vitest with literal fixtures.
2. **5.1.2 Nothing else.** `history.ts` (`'search'` kind), `coords.ts`, `textExtraction.ts` are
   consumed as-is.

### 5.2 API (`apps/api`)

1. Drizzle column + committed migration (§4.1).
2. `modules/projects/service.ts`: `getProject` performs the open-touch after the ownership
   check (single `UPDATE … RETURNING` or a second statement in the same request — no
   transaction needed; last-writer-wins on a timestamp is correct); `toProjectSummaryDTO` maps
   `lastOpenedAt` (`Date | null → iso | null`).
3. Tests (`modules/projects/*.test.ts`, PGlite): see §6.2.

### 5.3 Web (`apps/web`)

#### 5.3.1 Home / Recent Files (S1)

- `features/home/HomePage.tsx` (renamed evolution of `DashboardPage`; keep `features/dashboard/`
  children where they live, or move the folder — implementer's call, exports preserved):
  - **Hero: "Recent files"** — top 6 by `sortByRecency` (pure helper
    `features/home/recent.ts`: sort key `coalesce(lastOpenedAt, updatedAt)` desc, tie-break
    `updatedAt` then `id`). Card per project: document-styled card (subtle paper icon /
    top-rule, generous whitespace — the serious-legal look is achieved with the existing
    neutral palette, `--radius`, and typographic hierarchy, **not** new colors), name,
    `pageCount` pages, "Opened {relativeTime}" (falls back to "Updated {relativeTime}" when
    `lastOpenedAt` is null — reuse `relativeTime` from `sidebarFilters.ts`), whole card =
    one-click reopen (`navigate(/project/:id)`), Enter/Space accessible (`<button>` card).
    Empty state: "Documents you open will appear here." + the create form below.
  - Below the hero, **all preserved sections** in order: `CreateProjectForm` (with existing
    at-limit gating), "All projects" (`ProjectList` table — Save As/Delete/copy untouched; add
    an "Opened" column next to "Updated"), Usage card (`UsageMeters`), `SubscriptionPanel`,
    topbar with `PlanBadge`/Pricing/Logout unchanged.
- `routes.tsx`: `/` → `RequireAuth><HomePage>` (unauthed still bounces to `/login` via
  `RequireAuth`); `/dashboard` → `<Navigate to="/" replace>`; `RedirectIfAuthed` targets `/`;
  wildcard targets `/`. `NavBar.tsx` back-link `to="/dashboard"` → `to="/"` (tooltip "Back to
  your documents.").

#### 5.3.2 Highlight preset (S3)

- `stores/viewer.ts`: `export type ActiveTool = ToolId | 'select' | 'eraser' | 'highlight';`
- `stores/annotations.ts`: `type StyleToolId = ToolId | 'highlight'`; `toolStyles` gains the
  `highlight` slot — defaults `{ color:'#ffe066', thickness:0, opacity:0.35, fill:true }`.
- `AnnotateToolbar.tsx`: insert the Highlight button **immediately LEFT of Rectangle** in the
  rendered order (it is not a `TOOL_DEFS` entry — `TOOL_DEFS` stays `ToolId`-typed; render it
  explicitly like `select`/`eraser` are, via `toolButton('highlight', 'Highlight', …, 'Y')`).
  Visual distinction from Rectangle: filled-swatch icon (a solid rounded square in the current
  highlight color, rendered as a small inline `<span>` with `background: style.color` — icon
  literally shows the fill, Rectangle keeps its hollow `▭`). Mnemonic `Y` (H is taken by the
  freehand highlighter; Y is unbound in the 01 §4.2 map — enumerated there as an amendment).
  Style controls when active: color swatches + opacity only (no Width — thickness pinned 0; no
  Filled checkbox — fill pinned true).
- Gesture: reuse the existing rect drag-box controller; the commit mapper
  (`toolGeometry.ts`/layer commit path) maps active tool `'highlight'` →
  `{ tool:'rect', fill:true, thickness:0 }` + the highlight style slot. Single exit point,
  unit-tested (§6.3).
- `sidebarFilters.ts`: `displayKind(a)` per §2.3; `TOOL_LABELS` untouched; new
  `DISPLAY_KIND_LABELS = { ...TOOL_LABELS, 'highlight-area': 'Highlight (box)' }` +
  `displayKindLabel()`; `snippetFor` routes through display kind.

#### 5.3.3 Sidebar tool-TYPE filter (S4)

- `sidebarFilters.ts` (pure additions):

```ts
export type DisplayKind = Annotation['tool'] | 'highlight-area';
export function displayKind(a: Annotation): DisplayKind;
/** null = no filter (all). Set semantics: annotation passes iff its displayKind ∈ set. */
export type ToolTypeFilter = ReadonlySet<DisplayKind> | null;
export function toolFilterMatches(filter: ToolTypeFilter, a: Annotation): boolean;
/** Kinds present in the doc, first-appearance order, with counts (chip row data). */
export function distinctDisplayKinds(annots: readonly Annotation[]): { kind: DisplayKind; count: number }[];
```

- `AnnotationSidebar.tsx`: an always-visible horizontal **chip row** at the top of
  `sidebar-filters` (above the Date select — "immediately accessible", no dropdown): one chip
  per `distinctDisplayKinds` entry (icon + label + count), toggle = multi-select, leading
  "All" chip clears. Filter state is ephemeral component state like the date filter. Row filter
  becomes `toolFilterMatches(...) && dateFilterMatches(...) && authorMatches`. Chips are real
  `<button aria-pressed>` (a11y §13 pattern). Empty result keeps "No annotations match."

#### 5.3.4 Prominent Undo (S5) + hotkey hardening (S6a)

- `AnnotateToolbar.tsx`: Undo/Redo leave `btn-small` for new `.btn-major` — ≥2.4rem tall,
  icon **plus visible text label** ("↶ Undo" already has text; the change is size + weight +
  placement), grouped at the right as today but first in the group and with
  `data-testid="undo"` preserved. Disabled state stays honest (`canUndo(page)`).
- Hotkey hardening: today Ctrl/Cmd+Z is a React `onKeyDown` on `.editor-root` — it misses
  keystrokes when focus is on `document.body` (e.g. after a dialog closes). Move the §4.2
  keyboard map to a `window`-level `keydown` listener registered in an `EditorPage` effect
  (same guard: bail when `target.closest('input, textarea, select, [contenteditable="true"]')`
  or a modal is open), removed on unmount. Behavior table unchanged from 01 §4.2 (Ctrl+Z /
  Ctrl+Shift+Z on current page).

#### 5.3.5 Find bar (S6b)

- `stores/viewer.ts`: `findOpen: boolean`, `findQuery: string`, `findMatches: TextMatch&{page}`
  list, `findActiveIndex: number`, actions (`openFind/closeFind/setFindQuery/stepFind`).
- `features/viewer/FindBar.tsx`: compact bar docked under the navbar — input, "n of m"
  (`0 of 0` on no matches), prev/next buttons, close ✕. Keys inside the bar: Enter = next,
  Shift+Enter = prev, Escape = close + return focus to the viewer surface. Search runs
  debounced 200 ms over all pages via the cache + `findTextMatches` (§3.3); pages are
  processed in a chunked loop (reuse engine `yield.ts` helper) so a 2000-page doc never blocks
  the main thread.
- `features/viewer/FindOverlay.tsx` (or a block inside the page shell): absolutely positioned
  divs over each mounted page from `findMatches[page]`, PDF→CSS via `coords.ts`; active match
  gets a stronger outline; `pointer-events: none`; `aria-hidden` (results are announced via the
  bar's `role="status"` "n of m" text).
- Stepping to a match on another page = jump-class navigation
  (`push({kind:'search', page, browserSync:false})`) then scroll the match rect into view.
- **Hotkey scope fence:** the `window` listener from 5.3.4 claims Ctrl/Cmd+F **only while
  EditorPage is mounted** and no input has focus; Home/Pricing/Compare/auth pages never
  `preventDefault` it — native browser find keeps working where it is not broken (§2.4).
- Organizer/page-op interaction: results hold page indices; any `applySequenceOp` (organizer
  op) clears `findMatches` (stale indices) — the FindBar re-runs its query if open (cheap: the
  text cache is keyed by `(documentId, sourcePageIndex)` and survives reorders).

#### 5.3.6 Tooltip sweep (S7)

Pattern: native `title` (one short sentence, sentence case, period) on every interactive
control; `aria-label` where the visible content isn't self-describing (existing convention).
No custom tooltip component v1 (restraint; native titles are WCAG-neutral). Copy table
(implementer applies verbatim; controls already carrying a good title keep it):

| Control | Tooltip |
|---|---|
| Recent file card | "Reopen this document." |
| Project row name | "Open this project." |
| Save As (list + navbar) | "Save a copy under a new name." |
| Delete (list) | "Delete this project permanently." |
| Back link (navbar) | "Back to your documents." |
| Nav back / forward | "Go back to your previous location (Alt+Left)." / "Go forward again (Alt+Right)." |
| Prev / next page | "Go to the previous page (PageUp)." / "Go to the next page (PageDown)." |
| Page number input | "Type a page number and press Enter." |
| Zoom − / + / mode | "Zoom out (-)." / "Zoom in (+)." / "Choose how the page fits the window." |
| Annotations toggle | "Show or hide the annotation list." |
| Organize | "Reorder, rotate, or remove pages." |
| Export… | "Download this document as a PDF or Word file." |
| Compare | "Compare two documents for differences." |
| Save | "Save your changes (Ctrl+S reserved — click to save)." |
| Each tool button | "{Label} ({Key}){' — Premium plan required' when locked}." (existing pattern kept) |
| Highlight | "Highlight an area with a filled box (Y)." |
| Rectangle | "Draw a hollow or filled box (R)." |
| Undo / Redo | "Undo the last change on this page (Ctrl+Z)." / "Redo the change you undid (Ctrl+Shift+Z)." |
| Clear page | "Remove every annotation on this page." |
| Find input / prev / next / close | "Search the document text." / "Previous match (Shift+Enter)." / "Next match (Enter)." / "Close find (Esc)." |
| Sidebar chips | "Show only {label} annotations." ("Show all annotations." for All) |
| Sidebar edit / delete | "Edit this annotation." / "Delete this annotation (undoable)." |
| Organizer Grid view / Rail view | "Expand to the full-page grid." / "Shrink to the side rail." |
| Organizer Close | "Close the page organizer." |
| Organizer cell actions | "Rotate 90° clockwise." etc. (existing labels, add periods) |
| Usage meter | "Resets at the start of each month (UTC)." |

#### 5.3.7 Rail attention (S8)

- `ThumbnailGrid.tsx` (~L305–310): when `variant === 'rail'`, Grid View and Close render as
  `className="btn btn-attention"` (full-size, not `btn-small`); in grid variant they stay
  `btn btn-small` (a full-screen overlay's header doesn't need rescuing). Pulse trigger: the
  animation is on the class and runs **once per mount**; keying the header fragment on
  `variant` remounts the buttons exactly when the rail appears or is switched to — one pulse,
  then static. No JS timers.
- `global.css`:

```css
.btn-attention {
  padding: 0.55rem 1rem;
  font-size: 1rem;
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: #fff;                              /* ≥4.5:1 on both palettes */
  animation: attention-pulse 900ms ease-out 1;
}
@keyframes attention-pulse {
  0%   { box-shadow: 0 0 0 0 color-mix(in srgb, var(--color-primary) 55%, transparent); }
  70%  { box-shadow: 0 0 0 9px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}
@media (prefers-reduced-motion: reduce) { .btn-attention { animation: none; } }
```

  Single iteration is in the keyframe declaration itself — the "professional restraint" lock is
  enforced in CSS, not convention.

#### 5.3.8 Global sizing + hover (S9) — `styles/global.css` deltas

| Selector | Today → New (Δ) |
|---|---|
| `.btn` font / padding | `0.9rem` → `1.05rem` (+17%); `0.5rem 1rem` → `0.6rem 1.15rem` |
| `.btn-small` font / padding | `0.8rem` → `0.92rem` (+15%); `0.3rem 0.7rem` → `0.35rem 0.8rem` |
| `.tool-btn` box / font | `2rem` → `2.4rem` (+20%); font `0.95rem` → `1.1rem` |
| `.input` font | `0.95rem` → `1.05rem`; `.input-page-jump` width `3.2rem` → `3.6rem` |
| `.swatch` | `1.15rem` → `1.35rem` |
| new `.btn-major` | `min-height 2.4rem; font-size 1.05rem; font-weight 700; padding 0.5rem 1.1rem` |
| hover-scale | `.btn:hover:not(:disabled), .tool-btn:hover { transform: scale(1.04); } .btn, .tool-btn { transition: transform 120ms ease, box-shadow 120ms ease; }` + reduced-motion guard `transform: none` |
| `.annotation-sidebar` width | `320px` → `340px` (chips + larger type breathing room) |

Notes: `transform: scale` causes no layout shift (paint-only) — safe in wrapping toolbars;
disabled controls excluded; keep the existing `filter: brightness` hover in addition (depth +
motion together read as one gesture). Both toolbars already `flex-wrap: wrap`, absorbing the
larger footprint on narrow windows.

---

## 6. Testing strategy (TDD-first; pure helpers preferred)

### 6.1 Engine (Node vitest, no DOM)

- `textSearch.test.ts`: case-insensitive match; multi-match on one item; match spanning two
  items; proportional sub-item rect slicing (asserted numerically on synthetic items); empty
  query → `[]`; no-text page → `[]`; query longer than page text; unicode (é vs e — literal
  match only, documented).

### 6.2 API (PGlite per file, `makeTestApp()` + `app.inject()`)

- `GET /projects/:id` sets `last_opened_at` (list before/after shows the new `lastOpenedAt`).
- The open-touch does **not** change `updatedAt`: open project, then `PUT` with the pre-open
  `baseUpdatedAt` → 200 (no phantom 409 — this is the regression that matters most).
- `lastOpenedAt: null` for never-opened; other-user GET still 404 and does not touch the column.
- List response Zod-parses with the new field (contract test via shared schema).
- Migration applies on fresh PGlite (implicit in every test file).

### 6.3 Web pure helpers (Node vitest)

- `recent.ts`: `sortByRecency` — lastOpenedAt beats updatedAt; null falls back; deterministic
  ties.
- `sidebarFilters.test.ts` additions: `displayKind` (filled+0-thickness rect → `highlight-area`;
  filled rect with border → `rect`; hollow rect → `rect`); `toolFilterMatches` (null = all,
  set membership, interplay with date+author composition); `distinctDisplayKinds` counts/order.
- Highlight commit mapper: active tool `'highlight'` + a drag box → exact
  `{ tool:'rect', fill:true, thickness:0, opacity:0.35, color:'#ffe066', content:null }`
  (schema-parse the result with `AnnotationSchema` — proves the preset never leaks a fake tool
  id into the payload).

### 6.4 Web components (jsdom, existing patterns)

- Sidebar: clicking a chip hides non-matching rows; All restores; counts render.
- FindBar: type → "n of m"; Enter cycles and wraps; Escape closes; organizer sequence op clears
  matches; Ctrl+F opens the bar in EditorPage; a keydown dispatched on `window` with an input
  focused does nothing (scope fence).
- Toolbar: Highlight button renders left of Rectangle (DOM order assert); shows swatch icon;
  no Width/Filled controls when active; Undo has `.btn-major` and stays disabled when
  `!canUndo`.
- HomePage: recent cards render top-6 in recency order; card click navigates; all legacy
  sections still mount (smoke: CreateProjectForm, ProjectList, UsageMeters, SubscriptionPanel).
- ThumbnailGrid: rail variant renders `.btn-attention` on Grid view/Close; grid variant does
  not.

### 6.5 Not unit-tested (accepted)

Pulse visuals, hover-scale, tooltip copy rendering (title attrs are asserted where a component
test already touches the control), real-browser find behavior.

---

## 7. Staged build plan (each stage lands green: typecheck + vitest)

| Stage | Contents | Proves |
|---|---|---|
| **P1 — Contract + API** | §4.1 column + migration; §4.2 DTO field; open-touch in `getProject`; API tests §6.2. | Recency is recorded server-side; save concurrency untouched. |
| **P2 — Home / Recent Files** | `sortByRecency` helper (test-first); HomePage reorg; route changes; NavBar back-link; component tests. | New landing screen, all dashboard features preserved. |
| **P3 — Sidebar tool filter** | Pure helpers in `sidebarFilters.ts` (test-first) + chip row UI. | S4 complete, independent of P4. |
| **P4 — Highlight preset** | `ActiveTool`/`toolStyles` extension; toolbar button; commit mapper + schema-parse test; `displayKind` wired into P3's chips and snippets. | S3 complete; payloads stay canonical. |
| **P5 — Polish pass (CSS-led)** | `.btn-major` Undo/Redo; global sizing + hover-scale; `.btn-attention` + single pulse in ThumbnailGrid; tooltip sweep table §5.3.5. | S5, S7, S8, S9 — mostly `global.css` + attributes; low regression risk, one review unit. |
| **P6 — Find** | Engine `textSearch.ts` (test-first); viewer-store find state; FindBar + FindOverlay; window-level keymap move (Ctrl+Z hardening rides along) + Ctrl+F fence; jsdom tests. | S6 complete; largest stage, deliberately last — everything before it ships without it. |

Ordering rationale: P1 unblocks P2 (only cross-stage dependency); P3→P4 share
`sidebarFilters.ts`; P6 is the only stage touching the engine and the keyboard map, isolated at
the end.

---

## 8. Risks & open questions

1. **Write-on-GET (S2).** Mild REST-purity drift, mitigated in §2.1/§4.3 with a recorded
   POST-beacon alternative. Decision needed at implementation review; both variants are cheap.
2. **Highlight vs deliberate filled rectangles share a display kind.** A user who draws a
   filled, borderless rectangle sees it filtered/labelled as "Highlight (box)". Accepted:
   the heuristic classifies appearance truthfully, and the two are in fact the same mark. If
   Opus's cross-WS merge promotes `'highlight'` to a ToolId, this ambiguity disappears (§4.5).
3. **Find fidelity.** Proportional sub-item rect slicing is approximate; item-join-with-space
   can miss matches across hyphenation/kerned runs; scanned pages yield nothing until WS4 OCR.
   Empty-state copy should say "No matches in the document text" (not "no matches exist").
   Cross-WS dependency noted: WS4's OCR output should feed the same `PositionedItem[]` cache so
   Find starts working on scans with zero Find changes.
4. **Ctrl+F expectations.** Users occasionally *want* browser find inside the editor (e.g. to
   search the sidebar). Fence chosen: in-app find owns Ctrl+F only in the editor; sidebar text
   is searchable through the in-app bar's target (document text) plus the sidebar's own
   filters. Revisit if user feedback demands a pass-through (e.g. second Ctrl+F focuses browser
   find — out of scope v1).
5. **Sizing bump on dense toolbars.** +15–20% will wrap the annotate toolbar sooner on ~1024px
   windows; both toolbars wrap gracefully today (`flex-wrap`). Verify visually at 1024/1280 in
   the P5 review; escape hatch is trimming `.tool-btn` to 2.3rem.
6. **Mnemonic `Y` for Highlight** is an amendment to the 01 §4.2 key map (currently unbound).
   Alternatives (Shift+H) rejected as undiscoverable. Needs a one-line doc amendment at merge.
7. **Open question — recency retention:** should "clear recently-opened" (per-item remove from
   the recent list) exist v1? Current design: the hero shows top-6; deleting a project removes
   it naturally; no per-item "remove from recents" (would need a nullable reset endpoint).
   Recommend deferring until a user asks.
