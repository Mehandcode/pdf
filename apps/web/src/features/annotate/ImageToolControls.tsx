// Insert-Image controls (WS2), shown in the annotate toolbar while the Image tool is active. Upload
// a PNG/JPEG as a project asset, then click the page to place it (ObjectLayer handles placement).
import { useRef, useState } from 'react';
import { ApiError, projectsApi } from '../../api/client';
import { useProjectStore } from '../../stores/project';
import { useViewerStore } from '../../stores/viewer';

export function ImageToolControls(): JSX.Element {
  const projectId = useProjectStore((s) => s.current?.id ?? null);
  const pending = useViewerStore((s) => s.pendingImageAsset);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onFile(file: File): Promise<void> {
    if (!projectId) return;
    setBusy(true);
    setError(null);
    try {
      const { asset } = await projectsApi.uploadAsset(projectId, file);
      useViewerStore.getState().setPendingImageAsset(asset);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Upload failed.');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  return (
    <span className="toolbar-field" role="group" aria-label="Insert image">
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void onFile(f);
        }}
      />
      <button
        type="button"
        className="btn btn-small"
        disabled={busy}
        title="Upload a PNG or JPEG image to place on the page."
        onClick={() => inputRef.current?.click()}
        data-testid="upload-image"
      >
        {busy ? 'Uploading…' : 'Upload image…'}
      </button>
      <span className="muted">{error ?? (pending ? 'Click the page to place it.' : 'Then click the page.')}</span>
    </span>
  );
}
