// Signature capture dialog (01-frontend-pdf-engine.md §6 signature): Upload PNG or Draw on a
// 3:1 pad. Both paths call `viewerStore.setPendingSignature(...)`; the AnnotationLayer stamps the
// pending signature on the next click with the signature tool active.
import { useEffect, useRef, useState } from 'react';
import type { Pt } from '@pdfsuite/shared';
import { useViewerStore } from '../../stores/viewer';

// AnnotationSchema caps `content` at 20 000 chars, so the data URI must fit under that (the
// server rejects larger payloads on save). Oversized uploads are downscaled client-side.
const MAX_DATA_URI_CHARS = 20_000;
const PAD_W = 480;
const PAD_H = 160;
/** Pad CSS px -> PDF points (a full-width pad stroke becomes 240 pt wide). */
const PAD_TO_PT = 0.5;

export interface SignatureDialogProps {
  onClose(): void;
}

async function fileToScaledDataUri(file: File): Promise<{ dataUri: string; width: number; height: number } | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the image.'));
      el.src = url;
    });
    let w = img.naturalWidth;
    let h = img.naturalHeight;
    for (let attempt = 0; attempt < 8; attempt++) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w));
      canvas.height = Math.max(1, Math.round(h));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUri = canvas.toDataURL('image/png');
      if (dataUri.length <= MAX_DATA_URI_CHARS) {
        return { dataUri, width: canvas.width, height: canvas.height };
      }
      w /= 1.6;
      h /= 1.6;
      if (w < 24 || h < 12) break;
    }
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function SignatureDialog({ onClose }: SignatureDialogProps): JSX.Element {
  const [mode, setMode] = useState<'draw' | 'upload'>('draw');
  const [error, setError] = useState<string | null>(null);
  const [strokes, setStrokes] = useState<Pt[][]>([]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef<Pt[] | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const setPendingSignature = useViewerStore((s) => s.setPendingSignature);
  const setActiveTool = useViewerStore((s) => s.setActiveTool);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Redraw the pad whenever strokes change.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = PAD_W * dpr;
    canvas.height = PAD_H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, PAD_W, PAD_H);
    ctx.strokeStyle = '#1a1a1e';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const stroke of strokes) {
      if (stroke.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(stroke[0].x, stroke[0].y);
      for (let i = 1; i < stroke.length; i++) ctx.lineTo(stroke[i].x, stroke[i].y);
      ctx.stroke();
    }
    const live = drawingRef.current;
    if (live && live.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(live[0].x, live[0].y);
      for (let i = 1; i < live.length; i++) ctx.lineTo(live[i].x, live[i].y);
      ctx.stroke();
    }
  }, [strokes, mode]);

  const padPoint = (e: React.PointerEvent): Pt => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const acceptDrawn = (): void => {
    const usable = strokes.filter((s) => s.length >= 2);
    if (usable.length === 0) {
      setError('Draw your signature first.');
      return;
    }
    // Pad space (CSS px, y-down) -> PDF-point-relative space (y-up).
    const converted = usable.map((stroke) =>
      stroke.map((p) => ({ x: p.x * PAD_TO_PT, y: (PAD_H - p.y) * PAD_TO_PT })),
    );
    setPendingSignature({ source: 'draw', strokes: converted });
    setActiveTool('signature');
    onClose();
  };

  const onFile = async (file: File | undefined): Promise<void> => {
    setError(null);
    if (!file) return;
    if (file.type !== 'image/png') {
      setError('Please choose a PNG image.');
      return;
    }
    try {
      const result = await fileToScaledDataUri(file);
      if (!result) {
        setError('Image is too complex to fit the signature size limit. Try a simpler/smaller PNG.');
        return;
      }
      setPendingSignature({
        source: 'upload',
        dataUri: result.dataUri,
        naturalWidth: result.width,
        naturalHeight: result.height,
      });
      setActiveTool('signature');
      onClose();
    } catch {
      setError('Could not read the image.');
    }
  };

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Add signature"
        tabIndex={-1}
      >
        <h2>Add signature</h2>
        <div className="navbar-group" role="tablist" aria-label="Signature source">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'draw'}
            className={`btn btn-small${mode === 'draw' ? ' btn-primary' : ''}`}
            onClick={() => setMode('draw')}
          >
            Draw
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'upload'}
            className={`btn btn-small${mode === 'upload' ? ' btn-primary' : ''}`}
            onClick={() => setMode('upload')}
            data-testid="signature-upload-tab"
          >
            Upload PNG
          </button>
        </div>

        {mode === 'draw' ? (
          <>
            <canvas
              ref={canvasRef}
              className="signature-pad"
              style={{ width: PAD_W, height: PAD_H, touchAction: 'none' }}
              aria-label="Signature pad"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drawingRef.current = [padPoint(e)];
              }}
              onPointerMove={(e) => {
                if (!drawingRef.current) return;
                drawingRef.current.push(padPoint(e));
                setStrokes((s) => [...s]); // trigger redraw of the live stroke
              }}
              onPointerUp={() => {
                const live = drawingRef.current;
                drawingRef.current = null;
                if (live && live.length >= 2) setStrokes((s) => [...s, live]);
              }}
              onPointerCancel={() => {
                drawingRef.current = null;
              }}
            />
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={() => setStrokes([])} disabled={strokes.length === 0}>
                Clear
              </button>
              <span className="navbar-spacer" />
              <button type="button" className="btn btn-small" onClick={onClose}>
                Cancel
              </button>
              <button type="button" className="btn btn-small btn-primary" onClick={acceptDrawn} data-testid="signature-accept">
                Accept — then click the page to place
              </button>
            </div>
          </>
        ) : (
          <>
            <label className="field">
              <span>PNG image (transparent background works best)</span>
              <input
                type="file"
                accept="image/png"
                onChange={(e) => void onFile(e.target.files?.[0])}
                data-testid="signature-file"
              />
            </label>
            <div className="navbar-group">
              <span className="navbar-spacer" />
              <button type="button" className="btn btn-small" onClick={onClose}>
                Cancel
              </button>
            </div>
          </>
        )}
        {error && (
          <p className="alert-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
