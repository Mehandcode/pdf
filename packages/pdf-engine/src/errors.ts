// errors.ts — typed export/compare errors (02-export-compare.md §0.3, pinned codes).
// Kept as its own module (implementer's choice per the spec) so exportPdf.ts, exportDocx.ts,
// textDiff.ts and rasterCompare.ts all throw the same class/codes instead of duplicating one.
export type ExportErrorCode =
  | 'SOURCE_ENCRYPTED' // pdf-lib refused an encrypted source
  | 'SOURCE_PARSE_FAILED' // pdf-lib could not parse source bytes
  | 'BAD_SELECTION'
  | 'UNKNOWN_DOCUMENT' // PageRef.documentId not in registry
  | 'UNKNOWN_ASSET' // WS2: image object references an asset with no bytes resolvable
  | 'CANCELLED' // AbortSignal fired
  | 'EMPTY_TEXT' // DOCX: zero extractable text across the whole selection
  | 'RASTERIZER_REQUIRED' // WS3: blur/redaction objects in scope but no PageRasterizer was injected
  | 'REDACTION_UNSUPPORTED'; // DOCX: redaction objects in scope — DOCX cannot honor redaction destruction

export class ExportError extends Error {
  public readonly code: ExportErrorCode;

  constructor(code: ExportErrorCode, message?: string) {
    super(message ?? code);
    this.code = code;
    this.name = 'ExportError';
  }
}
