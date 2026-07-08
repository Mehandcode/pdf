// Server-side PDF validation + every plan-limit enforcement point (foundation §6.7, §7.2).
// The client is untrusted: every limit here is re-derived/re-measured server-side. Uses
// pdf-lib directly (NOT pdf-engine — the server never processes PDFs beyond this validation,
// foundation §3).
import { PDFDocument } from 'pdf-lib';
import type { Annotation, DocObject, PageRef, PlanLimits } from '@pdfsuite/shared';
import { ApiError } from '../../plugins/errors';

// WS2 — inserted-image asset caps (server-enforced; not plan-specific for v1).
export const MAX_ASSET_BYTES = 10 * 1024 * 1024;
export const MAX_ASSETS_PER_PROJECT = 100;

export interface PdfMeta {
  pageCount: number;
}

/** Loads a PDF server-side to re-derive its page count. Rejects encrypted/unparseable files. */
export async function loadPdfMeta(bytes: Buffer): Promise<PdfMeta> {
  let pageCount: number;
  try {
    // Some malformed-but-not-obviously-invalid inputs parse "successfully" in `load()` but
    // throw later once the page tree is actually walked (e.g. a missing/undefined Pages
    // catalog) — both stages must be inside this try/catch, not just `load()` itself.
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: false, throwOnInvalidObject: false });
    pageCount = doc.getPageCount();
  } catch (err) {
    // pdf-lib's own `EncryptedPDFError` class fails `instanceof` checks across some
    // CJS/ESM interop boundaries, so we match on message content instead (verified against
    // pdf-lib@1.17.1's actual thrown message for encrypted input).
    const message = err instanceof Error ? err.message : String(err);
    if (/encrypted/i.test(message)) {
      throw new ApiError('INVALID_PDF', 'Encrypted PDFs are not supported.');
    }
    throw new ApiError('INVALID_PDF', 'The uploaded file is not a valid PDF.');
  }
  if (pageCount <= 0) {
    throw new ApiError('INVALID_PDF', 'The uploaded PDF has no pages.');
  }
  return { pageCount };
}

export function checkPdfByteSize(sizeBytes: number, limits: PlanLimits): void {
  if (sizeBytes > limits.maxPdfBytes) {
    throw new ApiError('LIMIT_EXCEEDED', 'This file exceeds the plan size limit.', {
      limit: limits.maxPdfBytes,
      current: sizeBytes,
    });
  }
}

export function checkTotalPages(totalPages: number, limits: PlanLimits): void {
  if (totalPages > limits.maxPages) {
    throw new ApiError('LIMIT_EXCEEDED', 'This project exceeds the plan page limit.', {
      limit: limits.maxPages,
      current: totalPages,
    });
  }
}

export function checkProjectCount(currentCount: number, limits: PlanLimits): void {
  if (currentCount >= limits.maxProjects) {
    throw new ApiError('LIMIT_EXCEEDED', 'You have reached your saved-project limit.', {
      limit: limits.maxProjects,
      current: currentCount,
    });
  }
}

export function checkAnnotationCount(annotations: Annotation[], limits: PlanLimits): void {
  if (annotations.length > limits.maxAnnotationsPerProject) {
    throw new ApiError('LIMIT_EXCEEDED', 'This project exceeds the plan annotation limit.', {
      limit: limits.maxAnnotationsPerProject,
      current: annotations.length,
    });
  }
}

/** JSON payload byte cap (§5.4: JSON routes 5MB / plan-specific `maxSavePayloadBytes`). */
export function checkSavePayloadBytes(payload: unknown, limits: PlanLimits): void {
  const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  if (bytes > limits.maxSavePayloadBytes) {
    throw new ApiError('PAYLOAD_TOO_LARGE', 'Save payload exceeds the plan size limit.', {
      limit: limits.maxSavePayloadBytes,
      current: bytes,
    });
  }
}

/** §7.2: reject payloads using a tool the plan doesn't allow. */
export function checkAllowedTools(annotations: Annotation[], limits: PlanLimits): void {
  const allowed = new Set(limits.allowedTools);
  for (const a of annotations) {
    if (!allowed.has(a.tool)) {
      throw new ApiError('FORBIDDEN', `Tool "${a.tool}" is not available on this plan.`, {
        tool: a.tool,
      });
    }
  }
}

/**
 * §4.5 referential validation: every `PageRef.documentId` must be a document linked to this
 * project, and `sourcePageIndex` must be within that document's page count.
 */
export function checkPageRefsValid(
  pages: PageRef[],
  documentPageCounts: Map<string, number>,
): void {
  for (const page of pages) {
    const pageCount = documentPageCounts.get(page.documentId);
    if (pageCount === undefined) {
      throw new ApiError('VALIDATION', 'Page references an unknown document.', {
        documentId: page.documentId,
      });
    }
    if (page.sourcePageIndex >= pageCount) {
      throw new ApiError('VALIDATION', 'Page references an out-of-range source page.', {
        documentId: page.documentId,
        sourcePageIndex: page.sourcePageIndex,
      });
    }
  }
}

/** §4.6 canonical binding rule: every annotation.page must index into the current pages[]. */
export function checkAnnotationPageBinding(annotations: Annotation[], pageCount: number): void {
  for (const a of annotations) {
    if (a.page >= pageCount) {
      throw new ApiError('VALIDATION', 'Annotation references an out-of-range page.', {
        annotationId: a.id,
        page: a.page,
      });
    }
  }
}

// ============ WS2 — image assets + object validation ============

export interface ImageMeta {
  mime: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
}

/**
 * Validate an uploaded image and read its dimensions from the file header only (no server-side
 * rastering). Supports PNG (IHDR) and JPEG (SOFn). Throws VALIDATION on anything else.
 */
export function loadImageMeta(bytes: Buffer): ImageMeta {
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A; IHDR width/height are big-endian at offsets 16/20.
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width > 0 && height > 0) return { mime: 'image/png', width, height };
    throw new ApiError('VALIDATION', 'Invalid PNG dimensions.');
  }

  // JPEG: starts FF D8 FF; scan segments for a Start-Of-Frame marker.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = bytes[i + 1];
      // SOF0..SOF15 (frame headers) except DHT(C4), JPG(C8), DAC(CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = bytes.readUInt16BE(i + 5);
        const width = bytes.readUInt16BE(i + 7);
        if (width > 0 && height > 0) return { mime: 'image/jpeg', width, height };
        throw new ApiError('VALIDATION', 'Invalid JPEG dimensions.');
      }
      // Standalone markers (no length): SOI/EOI/RSTn.
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      i += 2 + bytes.readUInt16BE(i + 2); // skip this segment
    }
    throw new ApiError('VALIDATION', 'Could not read JPEG dimensions.');
  }

  throw new ApiError('VALIDATION', 'Only PNG or JPEG images are supported.');
}

/** Classify an uploaded file by magic bytes so create can take the PDF or image path. */
export function sniffSourceType(bytes: Buffer): 'pdf' | 'image' {
  const isPng = bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return isPng || isJpeg ? 'image' : 'pdf';
}

export function checkAssetByteSize(sizeBytes: number): void {
  if (sizeBytes > MAX_ASSET_BYTES) {
    throw new ApiError('LIMIT_EXCEEDED', 'This image exceeds the maximum asset size.', {
      limit: MAX_ASSET_BYTES,
      current: sizeBytes,
    });
  }
}

export function checkAssetCount(currentCount: number): void {
  if (currentCount >= MAX_ASSETS_PER_PROJECT) {
    throw new ApiError('LIMIT_EXCEEDED', 'You have reached the maximum number of images for this project.', {
      limit: MAX_ASSETS_PER_PROJECT,
    });
  }
}

/**
 * WS3 §4.1 — reject a save whose objects[] uses a premium-gated feature (blur/redaction) the
 * user's plan doesn't grant. The server is the enforcement point; client gating is cosmetic.
 */
export function checkPremiumFeatures(objects: DocObject[], limits: PlanLimits): void {
  for (const o of objects) {
    if ((o.type === 'blur' || o.type === 'redaction') && !limits.premiumFeatures.includes(o.type)) {
      throw new ApiError('PLAN_REQUIRED', `The "${o.type}" feature requires a premium plan.`, {
        feature: o.type,
      });
    }
  }
}

/**
 * §4.6 binding rule for page objects: every object.page must index into pages[], and every image
 * object's asset (and processed derivative) must reference an asset linked to this project.
 */
export function checkObjectsValid(objects: DocObject[], pageCount: number, assetIds: Set<string>): void {
  for (const o of objects) {
    if (o.page < 0 || o.page >= pageCount) {
      throw new ApiError('VALIDATION', 'Object references an out-of-range page.', { objectId: o.id, page: o.page });
    }
    if (o.type === 'image') {
      if (!assetIds.has(o.asset.assetId)) {
        throw new ApiError('VALIDATION', 'Object references an unknown asset.', {
          objectId: o.id,
          assetId: o.asset.assetId,
        });
      }
      if (o.processedAssetId && !assetIds.has(o.processedAssetId)) {
        throw new ApiError('VALIDATION', 'Object references an unknown processed asset.', { objectId: o.id });
      }
    }
  }
}
