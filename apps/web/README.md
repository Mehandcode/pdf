# @pdfsuite/web

The PDFSuite React SPA (viewer, annotate, organize, export/compare, edit). See the repo root
[`CLAUDE.md`](../../CLAUDE.md) for the full architecture and monorepo conventions, and
[`docs/architecture/`](../../docs/architecture/) for the canonical data model and contracts —
this README covers day-to-day app usage and the newer editing tools only.

## Running locally

From the repo root (this app proxies `/api` to the API server on `:3000`):

```bash
DATABASE_URL='pglite://memory' STRIPE_FAKE='true' pnpm --filter @pdfsuite/api run dev   # :3000
pnpm --filter @pdfsuite/web run dev                                                      # :5173
```

```bash
pnpm --filter @pdfsuite/web run test       # vitest
pnpm --filter @pdfsuite/web run test:e2e   # Playwright — needs `pnpm -r build` first and browsers installed (`pnpm exec playwright install`)
pnpm --filter @pdfsuite/web run build      # production build (apps/web/dist)
```

## Editing tools

Beyond annotate/organize/export/compare, the editor has an object-model layer for page content
that isn't an annotation mark (`docs/architecture/03-editor-expansion.md` is the canonical spec):

- **Insert image** — upload a PNG/JPEG and place it on the page; move/resize like any other
  object. **Compress image** (shown when an image object is selected) re-encodes it to JPEG at a
  chosen quality/max-dimension and shows a before/after byte-size readout — non-destructive, the
  original stays until you Apply, and Revert restores it.
- **Blur** — softens a region on the page. This is cosmetic, not secure redaction — the underlying
  content is not removed, only visually obscured, and is trivially recoverable from the original
  file. The toolbar says so every time the tool is active.
- **Redaction** — permanently destroys a region's content when you export. Unlike blur, the whole
  page gets rasterized and swapped for a flat image (no font, no text layer, no recoverable
  source bytes) — which also means a redacted page loses its selectable text entirely. Both
  Export and Compress ask for explicit confirmation before spending a redaction on a run, because
  it cannot be undone in the output.
- **Compress PDF** — two honest modes, no in-between promised and not delivered:
  - *Tidy* (default, free, unmetered) — re-serializes the PDF and strips metadata bloat. Lossless;
    text stays selectable; savings are modest.
  - *Aggressive* (metered — spends one of your plan's monthly compressions) — rasterizes every
    page to a JPEG at a chosen DPI/quality. Can shrink scanned or image-heavy PDFs a lot, but the
    dialog warns up front: **text is no longer selectable** afterward. There is no mode that
    downsamples embedded images while leaving vector text intact — that combination isn't
    achievable with this pipeline and isn't offered as if it were.
- **Add OCR text / Run OCR** — adds editable text objects to a page. Clicking a page with the
  text tool creates an empty box you can type into directly (free). "Run OCR" additionally
  recognizes text on scanned pages: born-digital pages (real underlying text layer) import instantly
  and don't spend a credit; scanned pages are rasterized and run through Tesseract, which spends
  monthly OCR-page credits. Low-confidence OCR text gets a dotted underline so you know to check it.
  User-facing copy always says "OCR", even where the object model just calls it `text`.

### OCR runs entirely client-side, with vendored assets

OCR uses `tesseract.js` in-browser — nothing is uploaded to run recognition. The Tesseract
worker script, its WASM core, and the English trained-data file are **committed under
`public/ocr/`** and served same-origin (no CDN fetch, ever); they're only downloaded by the
browser the first time you actually click "Run OCR" on a project — the ~17 MB of assets never
touch the app's own JS bundle. If you're vendoring a language pack update, replace the files in
`public/ocr/` and see the header comment in `src/features/text/ocrAssets.ts` for why the worker,
core, and wasm files must stay co-located in one directory (a documented Emscripten
worker-relative-path requirement, not an arbitrary choice).
