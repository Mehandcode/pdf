// pdfGc.ts (WS3) — mark-and-sweep purge of indirect PDF objects unreachable from the trailer root.
//
// Load-bearing for TRUE redaction (exportPdf.ts bake-redaction). pdf-lib's `PDFDocument.removePage`
// only unlinks a page from the /Pages tree's Kids array — the removed page's own content stream,
// fonts, and image XObjects remain registered in the `PDFContext` and `save()` serializes EVERY
// registered indirect object (`context.enumerateIndirectObjects()`), not just reachable ones.
// Verified empirically: without this pass, an orphaned page's content stream (with the sensitive
// text hex-encoded inside its Tj operators) survives byte-for-byte in the exported file even after
// the page has been "redacted" and swapped for a flattened image — a real data leak, not merely a
// cosmetic one. This does a proper graph walk from the trailer (Root/Info/Encrypt) so objects still
// referenced by a SURVIVING page (e.g. a font shared across pages copied in one `copyPages` batch)
// are correctly retained; only objects with NO surviving path from the trailer are deleted.
import { PDFArray, PDFDict, PDFRef, PDFStream, type PDFDocument, type PDFObject } from 'pdf-lib';

function refKey(ref: PDFRef): string {
  return `${ref.objectNumber}_${ref.generationNumber}`;
}

function collectReachable(context: PDFDocument['context']): Set<string> {
  const reachableRefs = new Set<string>();
  const visitedObjs = new Set<PDFObject>();
  const stack: (PDFObject | undefined)[] = [];
  if (context.trailerInfo.Root) stack.push(context.trailerInfo.Root);
  if (context.trailerInfo.Info) stack.push(context.trailerInfo.Info);
  if (context.trailerInfo.Encrypt) stack.push(context.trailerInfo.Encrypt);

  while (stack.length > 0) {
    const obj = stack.pop();
    if (obj === undefined) continue;
    if (obj instanceof PDFRef) {
      const key = refKey(obj);
      if (reachableRefs.has(key)) continue;
      reachableRefs.add(key);
      stack.push(context.lookup(obj));
      continue;
    }
    if (visitedObjs.has(obj)) continue; // guard against shared-but-unref'd re-walks / cycles
    visitedObjs.add(obj);
    if (obj instanceof PDFStream) {
      for (const [, v] of obj.dict.entries()) stack.push(v);
    } else if (obj instanceof PDFDict) {
      for (const [, v] of obj.entries()) stack.push(v);
    } else if (obj instanceof PDFArray) {
      for (const v of obj.asArray()) stack.push(v);
    }
  }
  return reachableRefs;
}

/**
 * Delete every indirect object not reachable from the trailer. Returns the number removed. Call
 * ONCE, after all page mutations for this export are complete, right before the final `save()`.
 */
export function pruneUnreachableObjects(doc: PDFDocument): number {
  const { context } = doc;
  const reachable = collectReachable(context);
  let removed = 0;
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reachable.has(refKey(ref))) {
      context.delete(ref);
      removed += 1;
    }
  }
  return removed;
}
