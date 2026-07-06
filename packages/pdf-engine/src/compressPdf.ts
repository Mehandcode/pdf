// compressPdf.ts (WS3) — shrink a PDF while preserving legal readability.
//
// Tidy (lossless) mode lives here: reload + strip metadata bloat + re-serialize with object
// streams. It keeps all text selectable. The Aggressive (rasterize-to-JPEG) mode is browser-only
// (pdf.js render) and lives in the web layer / rasterizePage; this module is the pure, Node-
// testable half. Honest by design: pdf-lib cannot generically downsample already-embedded images,
// so Tidy is modest — the big wins come from Aggressive on scanned/image-heavy PDFs.
import { PDFDocument } from 'pdf-lib';

export interface CompressResult {
  bytes: Uint8Array;
  beforeBytes: number;
  afterBytes: number;
}

/** Lossless "tidy" compress: strip metadata + re-serialize with object streams. Text preserved. */
export async function compressPdfTidy(input: Uint8Array): Promise<CompressResult> {
  const doc = await PDFDocument.load(input, { updateMetadata: false });
  // Strip metadata bloat (some producers embed large XMP / producer strings).
  doc.setTitle('');
  doc.setAuthor('');
  doc.setSubject('');
  doc.setKeywords([]);
  doc.setProducer('');
  doc.setCreator('');
  const bytes = await doc.save({ useObjectStreams: true });
  return { bytes, beforeBytes: input.length, afterBytes: bytes.length };
}
