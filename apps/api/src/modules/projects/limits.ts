// Server-side PDF validation + every plan-limit enforcement point (foundation §6.7, §7.2).
// The client is untrusted: every limit here is re-derived/re-measured server-side. Uses
// pdf-lib directly (NOT pdf-engine — the server never processes PDFs beyond this validation,
// foundation §3).
import { PDFDocument } from 'pdf-lib';
import type { Annotation, PageRef, PlanLimits } from '@pdfsuite/shared';
import { ApiError } from '../../plugins/errors';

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
