// PDF test fixtures (foundation §9.2): small deterministic PDFs built with pdf-lib at test
// time, plus a committed pre-encrypted PDF (pdf-lib cannot author encrypted PDFs itself).
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Builds a minimal valid PDF with `pageCount` blank pages. */
export async function makePdf(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([200, 200]);
    page.drawText(`page ${i + 1}`, { x: 20, y: 100 });
  }
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

/**
 * Builds a valid, parseable single-page PDF whose byte size is at least `minBytes` — used to
 * exercise the plan file-size cap. Padding uses random (incompressible) bytes attached as a
 * file so pdf-lib's stream compression doesn't shrink it back down.
 */
export async function makeOversizedPdf(minBytes: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.drawText('oversized fixture', { x: 20, y: 100 });
  const padding = randomBytes(minBytes + 64 * 1024);
  await doc.attach(padding, 'filler.bin', { mimeType: 'application/octet-stream' });
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

/** A real, pre-encrypted PDF (128-bit RC4/AES via Ghostscript) — pdf-lib has no PDF-authoring
 * support for encryption, so this is a small committed binary fixture rather than generated. */
export function loadEncryptedPdfFixture(): Buffer {
  return readFileSync(path.join(here, 'pdf', 'encrypted.pdf'));
}

export function corruptPdfBytes(): Buffer {
  return Buffer.from('%PDF-1.7\nnot actually a pdf body\n%%EOF');
}
