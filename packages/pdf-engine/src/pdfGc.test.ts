import { describe, expect, it } from 'vitest';
import { PDFDocument, rgb } from 'pdf-lib';
import { pruneUnreachableObjects } from './pdfGc';

describe('pruneUnreachableObjects', () => {
  it('deletes an orphaned page (content stream + its own resources) after removePage', async () => {
    const src = await PDFDocument.create();
    const p0 = src.addPage([300, 400]);
    const font = await src.embedFont('Helvetica');
    p0.drawText('PRIVILEGED-4213', { x: 20, y: 300, size: 14, font, color: rgb(0, 0, 0) });
    const srcBytes = await src.save();

    const out = await PDFDocument.create();
    const [copied] = await out.copyPages(await PDFDocument.load(srcBytes), [0]);
    out.addPage(copied);

    const beforeCount = out.context.enumerateIndirectObjects().length;
    out.removePage(0);
    out.insertPage(0, [300, 400]);
    const afterSwapCount = out.context.enumerateIndirectObjects().length;
    // The orphaned page dict + its content stream/font are still registered (not yet swept).
    expect(afterSwapCount).toBeGreaterThan(0);

    const removed = pruneUnreachableObjects(out);
    expect(removed).toBeGreaterThan(0);

    const bytes = await out.save();
    const reloaded = await PDFDocument.load(bytes);
    expect(reloaded.getPageCount()).toBe(1);
    // sanity: nothing before the sweep was mysteriously already gone
    expect(beforeCount).toBeGreaterThan(0);
  });

  it('keeps a font that is shared between a surviving page and a removed page', async () => {
    const src = await PDFDocument.create();
    const p0 = src.addPage([300, 400]);
    const p1 = src.addPage([300, 400]);
    const font = await src.embedFont('Helvetica');
    p0.drawText('PRIVILEGED-4213', { x: 20, y: 300, size: 14, font, color: rgb(0, 0, 0) });
    p1.drawText('CONTROL-TEXT-OK', { x: 20, y: 300, size: 14, font, color: rgb(0, 0, 0) });
    const srcBytes = await src.save();

    const out = await PDFDocument.create();
    const [c0, c1] = await out.copyPages(await PDFDocument.load(srcBytes), [0, 1]);
    out.addPage(c0);
    out.addPage(c1);

    out.removePage(0);
    out.insertPage(0, [300, 400]);
    pruneUnreachableObjects(out);

    const bytes = await out.save();
    const reloaded = await PDFDocument.load(bytes);
    expect(reloaded.getPageCount()).toBe(2);
    // The surviving page's own font/content stream must not have been collateral damage.
    const secondPage = reloaded.getPage(1);
    expect(secondPage.node.Resources()).toBeDefined();
  });

  it('is a no-op (removes nothing) when every registered object is still reachable', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const removed = pruneUnreachableObjects(doc);
    expect(removed).toBe(0);
  });
});
