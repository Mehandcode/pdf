// imageDoc.ts (WS2) — wrap a raster image into a synthetic single-page PDF so an opened image file
// flows through the PDF-only pipeline (viewer 3-canvas render, text layer, annotation layer,
// exportPdf) completely unchanged. Pure pdf-lib; Node-unit-testable. Default mapping is 1px = 1pt
// (72 dpi); the page box equals the image's pixel dimensions.
import { PDFDocument } from 'pdf-lib';

export type ImageMime = 'image/png' | 'image/jpeg';

export async function wrapImageAsPdf(bytes: Uint8Array, mime: ImageMime): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const img = mime === 'image/png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  const page = doc.addPage([img.width, img.height]);
  page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
  return doc.save();
}
