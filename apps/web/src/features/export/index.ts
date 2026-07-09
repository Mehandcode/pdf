// Export feature (Stage 5, docs/architecture/02-export-compare.md): export dialog, print, share,
// gated by `consume('export')` (foundation §5.3 entitlements).
export { ExportDialog, type ExportDialogProps } from './ExportDialog';
export { downloadBlob, printPdfBlob, shareBlob, canShareFile, sanitizeFilename } from './deliver';
export { collectImageAssets } from './collectAssets';
