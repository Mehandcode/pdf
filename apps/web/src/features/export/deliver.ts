// Delivery: download, print, share (02-export-compare.md §3). All three consume the SAME
// already-generated Blob (§4 two-step dialog — delivery never re-runs the engines and never
// re-consumes the entitlements meter).

/** Anchor download — universal baseline (§3.1). */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function onceLoaded(iframe: HTMLIFrameElement, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('print iframe load timeout')), timeoutMs);
    iframe.addEventListener(
      'load',
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** Print — hidden iframe of the exported PDF blob (§3.2). Print always operates on the exported
 * flattened PDF (annotations vector-drawn, rotation applied) — never the live canvas. */
export async function printPdfBlob(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  iframe.src = url;
  document.body.appendChild(iframe);

  const cleanup = (): void => {
    iframe.remove();
    URL.revokeObjectURL(url);
  };
  window.addEventListener('afterprint', cleanup, { once: true });
  window.setTimeout(cleanup, 60_000);

  try {
    await onceLoaded(iframe, 10_000);
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
  } catch {
    // Fallback: viewerless browsers (PDF plugin disabled, some Firefox configs) — open a tab and
    // let the user print from there.
    window.open(url, '_blank');
  }
}

/** Feature-detection order (pinned, §3.3): (1) navigator.share exists -> (2) navigator.canShare
 * exists -> (3) canShare({files}) true for THIS file. */
export function canShareFile(file: File): boolean {
  const nav = navigator as Navigator & {
    share?: (data: ShareData) => Promise<void>;
    canShare?: (data: ShareData) => boolean;
  };
  return typeof nav.share === 'function' && typeof nav.canShare === 'function' && nav.canShare({ files: [file] });
}

/** Web Share, falling back to anchor download when unsupported/denied (§3.3). */
export async function shareBlob(blob: Blob, filename: string, title: string): Promise<'shared' | 'fallback'> {
  const file = new File([blob], filename, { type: blob.type });
  if (!canShareFile(file)) {
    downloadBlob(blob, filename);
    return 'fallback';
  }
  const nav = navigator as Navigator & { share: (data: ShareData) => Promise<void> };
  try {
    await nav.share({ files: [file], title });
    return 'shared';
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') return 'shared'; // user dismissed the sheet
    downloadBlob(blob, filename);
    return 'fallback';
  }
}

/** Sanitizes a project/document name into a filesystem-safe base filename (no extension). */
export function sanitizeFilename(name: string): string {
  const cleaned = name.trim().replace(/[/\\?%*:|"<>]/g, '-').replace(/\s+/g, ' ');
  return cleaned.length > 0 ? cleaned.slice(0, 150) : 'document';
}
