// ObjectLayer (WS3) — region-tool (blur/redaction) creation, and region rendering. Pointer-drag
// coverage for the image tool already lives in the Playwright e2e suite (CLAUDE.md); this file
// covers the store-visible math (normalized PDF bounds, min size) and the region render branches
// that are new in this generalization.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ViewportLike } from '@pdfsuite/pdf-engine';
import type { ProjectDTO } from '@pdfsuite/shared';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import { useViewerStore } from '../../stores/viewer';
import { ObjectLayer } from './ObjectLayer';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const PAGE_ID = '33333333-3333-4333-8333-333333333333';

// jsdom has no PointerEvent constructor, so React Testing Library's fireEvent.pointer* falls back
// to a bare `Event` with clientX/clientY/button/pointerId all undefined — silently defeating any
// pointer-driven component. Polyfill it as a MouseEvent (which jsdom fully supports) plus
// `pointerId`, and stub the pointer-capture API ObjectLayer calls on drag start/end (also
// unimplemented in jsdom). No existing test in this repo drives pointer events on a layer
// component yet; this is the first.
class PointerEventPolyfill extends MouseEvent {
  public readonly pointerId: number;
  constructor(type: string, params: MouseEventInit & { pointerId?: number } = {}) {
    super(type, params);
    this.pointerId = params.pointerId ?? 0;
  }
}

beforeAll(() => {
  globalThis.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
});

function dto(): ProjectDTO {
  return {
    id: PROJECT_ID,
    name: 'Test project',
    pages: [{ id: PAGE_ID, documentId: DOC_ID, sourcePageIndex: 0, rotation: 0 }],
    annotations: [],
    objects: [],
    settings: {},
    docMetadata: {},
    schemaVersion: 1,
    documents: [{ id: DOC_ID, role: 'primary', filename: 'a.pdf', sizeBytes: 10, pageCount: 1, sha256: 'x', sourceType: 'pdf' }],
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  };
}

/** Identity-scale, unrotated viewport: PDF is lower-left/y-up, viewport is top-left/y-down. */
function makeViewport(pageWidth: number, pageHeight: number, scale = 1): ViewportLike {
  return {
    width: pageWidth * scale,
    height: pageHeight * scale,
    scale,
    rotation: 0,
    convertToPdfPoint: (vx, vy) => [vx / scale, pageHeight - vy / scale],
    convertToViewportPoint: (px, py) => [px * scale, pageHeight - py * scale],
  };
}

const PAGE_SIZE = { width: 600, height: 800, intrinsicRotation: 0 as const };

afterEach(() => {
  cleanup();
  useObjectsStore.getState().reset();
  useViewerStore.getState().reset();
  useProjectStore.getState().reset();
});

function renderLayer(interactive: boolean) {
  useProjectStore.getState().setCurrent(dto());
  const viewport = makeViewport(PAGE_SIZE.width, PAGE_SIZE.height);
  render(
    <ObjectLayer
      pageIndex={0}
      pageSize={PAGE_SIZE}
      viewport={viewport}
      cssWidth={PAGE_SIZE.width}
      cssHeight={PAGE_SIZE.height}
      interactive={interactive}
    />,
  );
  return screen.getByTestId('object-layer-0');
}

describe('ObjectLayer region creation (blur/redaction, WS3)', () => {
  it('dragging on empty space with the Blur tool active creates a blur object with normalized PDF bounds', () => {
    useViewerStore.getState().setActiveTool('blur');
    const layer = renderLayer(true);

    // Drag from viewport (300,100) to (250,180) — i.e. up-and-left on screen — bounds must still
    // normalize to a positive-width/height rect anchored at the min corner, not a negative one.
    fireEvent.pointerDown(layer, { clientX: 300, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 250, clientY: 180, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 250, clientY: 180, pointerId: 1 });

    const objects = useObjectsStore.getState().objects;
    expect(objects).toHaveLength(1);
    const obj = objects[0];
    expect(obj.type).toBe('blur');
    expect(obj.page).toBe(0);
    if (obj.type !== 'blur') throw new Error('expected blur');
    expect(obj.radiusPt).toBe(8);
    // convertToPdfPoint(300,100) = (300, 700); convertToPdfPoint(250,180) = (250, 620).
    expect(obj.bounds).toEqual({ x: 250, y: 620, width: 50, height: 80 });
  });

  it('dragging with the Redaction tool active creates a redaction object defaulting to black fill', () => {
    useViewerStore.getState().setActiveTool('redaction');
    const layer = renderLayer(true);

    fireEvent.pointerDown(layer, { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 200, clientY: 220, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 200, clientY: 220, pointerId: 1 });

    const objects = useObjectsStore.getState().objects;
    expect(objects).toHaveLength(1);
    const obj = objects[0];
    expect(obj.type).toBe('redaction');
    if (obj.type !== 'redaction') throw new Error('expected redaction');
    expect(obj.fill).toBe('#000000');
    expect(obj.bounds).toEqual({ x: 100, y: 580, width: 100, height: 120 });
  });

  it('clamps a tiny drag up to the ~6pt minimum region size', () => {
    useViewerStore.getState().setActiveTool('blur');
    const layer = renderLayer(true);

    fireEvent.pointerDown(layer, { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 101, clientY: 101, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 101, clientY: 101, pointerId: 1 });

    const objects = useObjectsStore.getState().objects;
    expect(objects).toHaveLength(1);
    expect(objects[0].bounds.width).toBeGreaterThanOrEqual(6);
    expect(objects[0].bounds.height).toBeGreaterThanOrEqual(6);
  });

  it('does not create a region on a plain click with no movement (drag required)', () => {
    useViewerStore.getState().setActiveTool('blur');
    const layer = renderLayer(true);

    fireEvent.pointerDown(layer, { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 100, clientY: 100, pointerId: 1 });

    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });

  it('is a no-op when not interactive (a different tool is active)', () => {
    useViewerStore.getState().setActiveTool('select');
    const layer = renderLayer(false);

    fireEvent.pointerDown(layer, { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 200, clientY: 200, pointerId: 1 });

    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });
});

describe('ObjectLayer region rendering (blur/redaction, WS3)', () => {
  it('renders a redaction region with its label centered', () => {
    useObjectsStore.getState().hydrate([
      { id: 'r1', type: 'redaction', page: 0, bounds: { x: 10, y: 10, width: 100, height: 40 }, fill: '#111111', label: 'Exempt (b)(4)' },
    ]);
    renderLayer(false);
    expect(screen.getByText('Exempt (b)(4)')).toBeTruthy();
  });

  it('renders a redaction region with no label text when unset', () => {
    useObjectsStore.getState().hydrate([
      { id: 'r2', type: 'redaction', page: 0, bounds: { x: 10, y: 10, width: 100, height: 40 }, fill: '#000000' },
    ]);
    const layer = renderLayer(false);
    expect(layer.textContent).toBe('');
  });

  it('renders a blur region with a backdrop-filter blur style', () => {
    useObjectsStore.getState().hydrate([
      { id: 'b1', type: 'blur', page: 0, bounds: { x: 10, y: 10, width: 100, height: 40 }, radiusPt: 8 },
    ]);
    renderLayer(false);
    const region = screen.getByTestId('region-blur-b1');
    expect(region.style.backdropFilter).toContain('blur(');
  });
});
