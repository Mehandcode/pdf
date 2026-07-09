// ImageCompressPanel.tsx (WS3 — Task 4): shown when the selected page object is an image. Lets the
// user re-encode the image's ORIGINAL asset bytes (never a previously-processed derivative, so
// repeated compresses don't compound quality loss) at a lower quality and/or a capped longest-edge
// dimension, with a before/after byte-size readout, and stores the result as a NEW project asset
// referenced by `processedAssetId` — the original asset is left untouched, so Apply is
// non-destructive and Revert can always restore it.
//
// Format is fixed to JPEG here (no UI choice): pdf-lib (packages/pdf-engine/exportPdf.ts,
// `drawImageObject`) cannot embed WebP, and every object this panel targets is embedded via pdf-lib
// on export. `ImageCompressionSchema` (packages/shared/src/objects.ts) keeps `'webp'` as a valid
// value for the separate image-document flow (WS2, opening a raw image as a document), which does
// not go through pdf-lib embedding — this panel simply never offers it.
import { useEffect, useRef, useState } from 'react';
import { reencodeImage } from '@pdfsuite/pdf-engine';
import type { ImageObject } from '@pdfsuite/shared';
import { ApiError, projectsApi } from '../../api/client';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';

const MAX_DIM_OPTIONS = [
  { label: 'Original size', value: 'none' },
  { label: '2048 px', value: '2048' },
  { label: '1024 px', value: '1024' },
] as const;

const DEFAULT_QUALITY = 0.8;

/** "812 B" / "128 KB" / "1.4 MB" — used for the before/after readout. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export interface ImageCompressPanelProps {
  object: ImageObject;
}

export function ImageCompressPanel({ object }: ImageCompressPanelProps): JSX.Element | null {
  const projectId = useProjectStore((s) => s.current?.id ?? null);
  const [quality, setQuality] = useState(object.compression?.quality ?? DEFAULT_QUALITY);
  const [maxDim, setMaxDim] = useState<string>(object.compression?.maxDim ? String(object.compression.maxDim) : 'none');
  const [originalBytes, setOriginalBytes] = useState<Uint8Array | null>(null);
  const [previewSize, setPreviewSize] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Latest re-encoded preview bytes PLUS the settings they were computed for. Apply may only
  // reuse them when those settings still match the current ones — while a newer preview is in
  // flight this ref still holds bytes for the PREVIOUS settings, and persisting those against a
  // `compression` record of the new settings would silently mismatch bytes vs metadata.
  const previewRef = useRef<{ bytes: Uint8Array; quality: number; maxDim: number | undefined } | null>(null);
  const previewTokenRef = useRef(0);

  // Fetch the untouched original once per selected object.
  useEffect(() => {
    let cancelled = false;
    setOriginalBytes(null);
    setPreviewSize(null);
    previewRef.current = null;
    setError(null);
    if (!projectId) return;
    void projectsApi.getAssetContent(projectId, object.asset.assetId).then(
      (buf) => {
        if (!cancelled) setOriginalBytes(new Uint8Array(buf));
      },
      () => {
        if (!cancelled) setError('Could not load the original image.');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, object.asset.assetId]);

  // Live preview re-encode whenever the original bytes or the settings change.
  useEffect(() => {
    if (!originalBytes) return;
    const token = ++previewTokenRef.current;
    const maxDimNum = maxDim === 'none' ? undefined : Number(maxDim);
    void reencodeImage(originalBytes, object.asset.mime, { format: 'jpeg', quality, maxDim: maxDimNum }).then(
      (result) => {
        if (previewTokenRef.current !== token) return; // superseded by a newer setting change
        previewRef.current = { bytes: result.bytes, quality, maxDim: maxDimNum };
        setPreviewSize(result.bytes.length);
      },
      () => {
        if (previewTokenRef.current === token) setError('Could not preview this image.');
      },
    );
  }, [originalBytes, quality, maxDim, object.asset.mime]);

  if (!projectId) return null;

  const beforeSize = originalBytes ? originalBytes.length : null;
  const readout =
    beforeSize !== null && previewSize !== null ? `${formatBytes(beforeSize)} → ${formatBytes(previewSize)}` : 'Calculating…';

  async function apply(): Promise<void> {
    if (!projectId || !originalBytes) return;
    setBusy(true);
    setError(null);
    try {
      const maxDimNum = maxDim === 'none' ? undefined : Number(maxDim);
      // Reuse the cached preview only when it was computed for EXACTLY the current settings —
      // otherwise (a newer preview still in flight, or none yet) re-encode fresh so the persisted
      // bytes always correspond to the `compression` settings recorded alongside them.
      const cached = previewRef.current;
      const bytes =
        cached && cached.quality === quality && cached.maxDim === maxDimNum
          ? cached.bytes
          : (await reencodeImage(originalBytes, object.asset.mime, { format: 'jpeg', quality, maxDim: maxDimNum })).bytes;
      const file = new File([bytes] as BlobPart[], 'compressed.jpg', { type: 'image/jpeg' });
      const { asset } = await projectsApi.uploadAsset(projectId, file);
      useObjectsStore.getState().update(object.id, {
        processedAssetId: asset.id,
        compression: { format: 'jpeg', quality, maxDim: maxDimNum },
      });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Compression failed.');
    } finally {
      setBusy(false);
    }
  }

  function revert(): void {
    useObjectsStore.getState().update(object.id, { processedAssetId: undefined, compression: undefined });
  }

  return (
    <aside className="image-compress-panel" aria-label="Compress image" data-testid="image-compress-panel">
      <h3>Compress image</h3>
      <label className="toolbar-field">
        <span>Quality</span>
        <input
          type="range"
          min={0.1}
          max={1}
          step={0.05}
          value={quality}
          onChange={(e) => setQuality(Number(e.target.value))}
          aria-label="Quality"
          title="Lower quality shrinks the file more but loses more image detail."
        />
        <span className="muted">{Math.round(quality * 100)}%</span>
      </label>
      <label className="toolbar-field">
        <span>Max dimension</span>
        <select
          className="input"
          value={maxDim}
          onChange={(e) => setMaxDim(e.target.value)}
          aria-label="Max dimension"
          title="Caps the image's longest edge in pixels — a smaller cap shrinks the file further."
        >
          {MAX_DIM_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <div className="muted" data-testid="image-compress-readout">
        {readout}
      </div>
      {error && (
        <p className="alert-error" role="alert">
          {error}
        </p>
      )}
      <div className="navbar-group">
        <button
          type="button"
          className="btn btn-small"
          onClick={revert}
          disabled={!object.processedAssetId && !object.compression}
          title="Discard the compressed copy and use the original image again."
          data-testid="image-compress-revert"
        >
          Revert
        </button>
        <span className="navbar-spacer" />
        <button
          type="button"
          className="btn btn-small btn-primary"
          onClick={() => void apply()}
          disabled={busy || !originalBytes}
          title="Re-encode the image at these settings and use it in place of the original on export."
          data-testid="image-compress-apply"
        >
          {busy ? 'Compressing…' : 'Apply'}
        </button>
      </div>
    </aside>
  );
}
