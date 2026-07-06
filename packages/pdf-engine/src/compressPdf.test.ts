import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { compressPdfTidy } from './compressPdf';

async function makePdfWithMetadata(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 400]);
  doc.addPage([300, 400]);
  doc.setTitle('Confidential Draft — Internal Only');
  doc.setAuthor('Some Author');
  doc.setProducer('SomeProducer 9.9.9 with a long identifying string');
  return doc.save();
}

describe('compressPdfTidy', () => {
  it('re-parses, preserves the page count, and reports before/after sizes', async () => {
    const input = await makePdfWithMetadata();
    const { bytes, beforeBytes, afterBytes } = await compressPdfTidy(input);
    const out = await PDFDocument.load(bytes);
    expect(out.getPageCount()).toBe(2);
    expect(beforeBytes).toBe(input.length);
    expect(afterBytes).toBe(bytes.length);
  });

  it('strips metadata (title/author cleared)', async () => {
    const input = await makePdfWithMetadata();
    const { bytes } = await compressPdfTidy(input);
    const out = await PDFDocument.load(bytes);
    expect(out.getTitle() ?? '').toBe('');
    expect(out.getAuthor() ?? '').toBe('');
  });
});
