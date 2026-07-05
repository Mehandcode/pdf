// A minimal single blank-page PDF (US Letter, 612x792pt by default), built with exact xref
// offsets computed here (not hand-copied) so it parses cleanly in both pdf.js and pdf-lib. Used
// by the organizer's "Insert blank page" action (01-frontend-pdf-engine.md §11.1 "Insert
// pages…"): it is uploaded through the SAME `POST /api/projects/:id/documents` + `insertMerged`
// path as any other merge-inserted document (features/organizer/InsertPagesDialog.tsx) — no new
// pdf-engine algorithm, just a synthetic source document.
//
// Built with plain ASCII char codes (not `TextEncoder`) so the returned `Uint8Array` is
// constructed against THIS module's ambient `Uint8Array` global — under jsdom, `TextEncoder`'s
// internal encoder can hand back a `Uint8Array` from a different realm than the ambient global,
// which fails `instanceof Uint8Array` checks (e.g. pdf-lib's input validation) even though the
// bytes themselves are identical.
function asciiBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function buildBlankPagePdf(width = 612, height = 792): Uint8Array {
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << >> /Contents 4 0 R >>`,
    '<< /Length 0 >>\nstream\n\nendstream',
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0]; // index 0 is the free-list head, unused
  objects.forEach((obj, i) => {
    offsets.push(body.length); // ASCII-only body => string length === byte length
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefOffset = body.length;

  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  return asciiBytes(body);
}

let cached: Uint8Array | null = null;
/** Cached singleton bytes — the shape is deterministic, no need to rebuild per call. */
export function blankPageBytes(): Uint8Array {
  if (!cached) cached = buildBlankPagePdf();
  return cached;
}
