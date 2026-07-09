// color.ts — shared hex-color parsing for the pdf-lib draw paths (exportPdf, exportText).
// Returns 0–1 channel floats matching pdf-lib's `rgb()`. NOTE: pixelOps.ts keeps its own private
// tuple/0–255 variant — different contract (raw bitmap bytes), deliberately not unified.

/** Parse '#rrggbb' into 0–1 channel floats (pdf-lib rgb() convention). Throws on malformed input. */
export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex);
  if (!m) throw new Error(`Invalid color: ${hex}`);
  return { r: parseInt(m[1], 16) / 255, g: parseInt(m[2], 16) / 255, b: parseInt(m[3], 16) / 255 };
}
