# PDFSuite Expansion — Architecture Overview & Reconciliation

**Date:** 2026-07-06 · **Status:** IMPLEMENTED (WS1–WS4 all shipped as of 2026-07-09). The open
decisions below were resolved by `docs/architecture/03-editor-expansion.md` (CANONICAL amendment,
2026-07-08) — read that document for the resolutions and for anywhere it supersedes this one;
this file remains the record of the original cross-spec reconciliation rationale.

This document ties together the four workstream specs written today. Read it first; it records
the **shared spine**, the **cross-spec reconciliation decisions**, the **consolidated additive
contract changes**, and the **recommended build order**. Per-workstream detail lives in each spec's
own §4 (Contract changes).

## Provenance
| # | Spec file | Author |
|---|-----------|--------|
| WS1 | `2026-07-06-recent-files-and-ux-polish-design.md` | Fable (written just before its credit cap) |
| WS2 | `2026-07-06-image-documents-and-insertion-design.md` | Opus |
| WS3 | `2026-07-06-image-editing-and-compression-design.md` | Opus |
| WS4 | `2026-07-06-ocr-editable-text-design.md` | Opus |

Plan was "architect everything with Fable"; Fable hit a hard Fable-5 credit cap after producing
WS1, so the user redirected the remaining three to Opus (same context pack, same spine).

## The shared spine (canonical across all four specs)
1. **New objects model.** `ProjectPayloadSchema.objects?: DocObject[]` (defaults `[]`, additive,
   backward-compatible). `DocObject` is a discriminated union: `image` (WS2), `text` (WS4),
   `blur` (WS3), `redaction` (WS3). Every variant carries a `page` index into `pages[]` and its
   geometry in **PDF points, lower-left origin** (canonical §5.2.1). The pinned `AnnotationSchema`
   is **left untouched**.
2. **Pinned-schema policy.** `ToolIdSchema` and `AnnotationSchema` stay frozen. New tools are
   **web-only `ActiveTool`s**, not new `ToolId`s: Highlight *commits* to a canonical
   `rect { fill:true, thickness:0 }` annotation; blur/redaction/text/image *commit* to `DocObject`s.
3. **Asset storage.** Image bytes (and rasterized output) live in a new **`project_assets`** table,
   referenced by `{assetId, sha256, mime, naturalW/H}` — never inline in the save payload (would
   breach `maxSavePayloadBytes`/413). New additive assets API.
4. **Page-sequence remap.** `object.page` must be remapped by every page op exactly like
   `annotation.page` today. WS2 owns generalizing `pageSequence.ts`; omitting it corrupts placements.
5. **Object undo.** A shared per-page object timeline (`ObjectOps`, mirroring `AnnotationOps`),
   wired to Ctrl+Z. **OPEN ITEM** — WS4 proposes command-based; WS3 prefers snapshot-based for
   region tools. Resolution (recommended): command-based `ObjectOps` for discrete `image`/`text`
   edits; snapshot acceptable for `blur`/`redaction` region edits; both surface under one Undo.
6. **Entitlements.** Consolidate the additive metering into ONE change: `ConsumeMetric +=`
   `'ocr'` (WS4) and `'compress'` (WS3); `PLAN_LIMITS +=` `ocrPagesPerMonth` and compression caps;
   a single `premiumFeatures` gate enum for the new object-tools (referenced by WS2/WS3/WS4).
   **No `schemaVersion` bump** — all additions are defaulted fields (consistent with `settings`/`docMetadata`).

## Reconciliation decisions (resolving cross-spec divergences)
- **Highlight tool.** Adopt Fable's **rect-preset** (not a promoted `ToolId`). It stores as
  `rect { fill:true, thickness:0 }`, zero schema change, with a migration path to a real `ToolId`
  if ever wanted. *Consequence:* the new annotation type-filter (WS1) must **heuristically label**
  a filled zero-thickness rect as "Highlight". Accepted.
- **True redaction.** WS3's **page-flatten** path is canonical: compose the output page → rasterize
  (~200 DPI) → overwrite masked pixels → swap the page for a flat single-image page. This is
  provably unrecoverable (no `/Font`, nothing under the mark in `getTextContent()` or a byte-grep)
  and it also destroys our own overlays — satisfying WS4's "redaction must destroy `text` objects"
  dependency. *Consequence:* **a redacted page loses its selectable text layer entirely** (the
  whole page becomes an image). Only redacted pages are flattened; all others stay vector/selectable.
  Accepted — this is standard, correct behavior for legal redaction.
- **Blur ≠ redaction.** Enforced in code *and* in tests: a blur test **asserts the underlying text
  still survives**, so blur can never be mistaken for secure redaction. Labelled honestly in the UI.
- **PDF compression honesty.** Two modes: *Tidy* (pdf-lib re-save + strip metadata; keeps text;
  modest) and *Aggressive* (rasterize→JPEG; 60–90% on scans; **warns text becomes non-selectable**).
  The tempting "downsample embedded images but keep vector text" was explicitly rejected as not
  achievable with pdf-lib rather than over-promised.

## Consolidated additive contract changes (details in each spec's §4)
- **`@pdfsuite/shared`:** `ProjectPayloadSchema.objects[]`; `DocObjectSchema` union
  (`image`/`text`/`blur`/`redaction`); `DocumentRefDTO.sourceType: 'pdf' | 'image'`;
  `ProjectSummaryDTO.lastOpenedAt`; `ConsumeMetric += 'ocr' | 'compress'`; `PLAN_LIMITS` additions
  (`ocrPagesPerMonth`, compression caps, `premiumFeatures`).
- **`@pdfsuite/api`:** `project_assets` table + migration; `POST/GET /projects/:id/assets`;
  image-aware upload validation (`loadImageMeta`); `checkObjectsValid` (referential/binding checks
  for `objects[].page` and asset refs); `lastOpenedAt` tracking.
- **`@pdfsuite/pdf-engine`:** `wrapImageAsPdf`; `DocSourceRegistry` image load; pure
  `objectGeometry` + `objectHitTest`; `ObjectOps`; export `draw-objects` phase (`embedPng`/`embedJpg`
  /`drawImage`/`drawText` + fontkit embedding); redaction flatten path; compression helpers;
  Tesseract.js worker + local asset bundling.
- **`@pdfsuite/web`:** Recent Files landing; polish pass (Highlight, sidebar type-filter, prominent
  Undo, Ctrl+Z/Ctrl+F + Find UI, tooltips, rail-view attention pulse, +15–20% sizing); image
  document + insertion UI; image edit/compress/redact UI; OCR/editable-text layer.

## Recommended implementation order
Each cycle = architecture (done) → implement → verify green (repo TDD norms), one workstream at a time.

1. **WS1 — Recent Files + UX polish.** Independent, low-risk, high-visibility, mostly web. Ships
   day-one usability wins and touches no new engine subsystems.
2. **WS2 — Image documents + insertion.** Establishes the load-bearing foundation the rest needs:
   the `objects[]` union scaffold, `project_assets`, the `pageSequence` object remap, and `ObjectOps`.
3. **WS3 — Image editing + compression + redaction.** Builds on WS2's `image` object and the union;
   delivers the legally-critical true-redaction path.
4. **WS4 — OCR + editable text.** Largest; its own multi-stage sub-cycle. Build **manual text
   objects first**, then layer Tesseract OCR on top.

## Open decisions for the user (all non-blocking) — RESOLVED, see `03-editor-expansion.md` §2
- Highlight as rect-preset (recommended) vs promoted `ToolId`. **Resolved: rect-preset**, as
  recommended. Shipped in WS1.
- Object-undo model: command-based vs snapshot (recommended: hybrid per spine #5). **Resolved:
  snapshot-based only**, in `useObjectsStore`, for every `DocObject` variant including text edits —
  simpler than the hybrid this document floated, and sufficient once a text edit commits as a single
  `update()` call. No command-based `ObjectOps` engine class was built.
- Aggressive PDF compression makes text non-selectable — acceptable as an explicit, warned option?
  **Resolved: yes**, shipped exactly as recommended (`CompressPdfDialog`'s Aggressive mode warns
  before running).
- Redacted pages lose their text layer — acceptable? **Resolved: yes**, shipped exactly as
  recommended (the whole-page-flatten redaction bake in `exportPdf`).
