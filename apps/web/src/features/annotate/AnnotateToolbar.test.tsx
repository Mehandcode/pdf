import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { PremiumFeature, TextObject } from '@pdfsuite/shared';
import { useViewerStore } from '../../stores/viewer';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { AnnotateToolbar, type AnnotateToolbarProps } from './AnnotateToolbar';

afterEach(() => {
  cleanup();
  useViewerStore.getState().reset();
  useAnnotationsStore.getState().reset();
  useObjectsStore.getState().reset();
});

function textObj(over: Partial<TextObject> = {}): TextObject {
  return {
    id: 'txt1',
    type: 'text',
    page: 0,
    bounds: { x: 0, y: 0, width: 160, height: 20 },
    content: 'hi',
    fontFamily: 'sans',
    fontSize: 14,
    bold: false,
    italic: false,
    color: '#111111',
    align: 'left',
    lineHeight: 1.2,
    opacity: 1,
    source: 'manual',
    ...over,
  };
}

function renderToolbar(overrides: Partial<AnnotateToolbarProps> = {}): void {
  render(
    <AnnotateToolbar
      allowedTools={null}
      onLockedTool={vi.fn()}
      premiumFeatures={null}
      onLockedFeature={vi.fn()}
      onSignatureTool={vi.fn()}
      {...overrides}
    />,
  );
}

describe('AnnotateToolbar Highlight tool', () => {
  it('renders the Highlight button immediately left of Rectangle', () => {
    renderToolbar();
    const hi = screen.getByTestId('tool-highlight');
    const rect = screen.getByTestId('tool-rect');
    // Highlight precedes Rectangle in DOM order.
    expect(hi.compareDocumentPosition(rect) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows color + opacity but NO Width or Filled control when Highlight is active', () => {
    useViewerStore.getState().setActiveTool('highlight');
    renderToolbar();
    expect(screen.queryByText('Opacity')).toBeTruthy();
    expect(screen.queryByText('Width')).toBeNull();
    expect(screen.queryByText('Filled')).toBeNull();
  });

  it('shows Width and Filled for the Rectangle tool', () => {
    useViewerStore.getState().setActiveTool('rect');
    renderToolbar();
    expect(screen.queryByText('Width')).toBeTruthy();
    expect(screen.queryByText('Filled')).toBeTruthy();
  });

  it('renders Undo/Redo as prominent (btn-major) buttons (WS1 S5)', () => {
    renderToolbar();
    expect(screen.getByTestId('undo').className).toContain('btn-major');
    expect(screen.getByTestId('redo').className).toContain('btn-major');
  });
});

describe('AnnotateToolbar Regions (blur/redaction, WS3)', () => {
  it('renders Blur and Redaction buttons unlocked when premiumFeatures is null (loading, optimistic)', () => {
    renderToolbar({ premiumFeatures: null });
    expect(screen.getByTestId('tool-blur').className).not.toContain('tool-btn-locked');
    expect(screen.getByTestId('tool-redaction').className).not.toContain('tool-btn-locked');
  });

  it('shows both region tools locked on the free plan (premiumFeatures: [])', () => {
    renderToolbar({ premiumFeatures: [] });
    expect(screen.getByTestId('tool-blur').className).toContain('tool-btn-locked');
    expect(screen.getByTestId('tool-redaction').className).toContain('tool-btn-locked');
  });

  it('shows both region tools unlocked on premium (premiumFeatures: [blur, redaction])', () => {
    renderToolbar({ premiumFeatures: ['blur', 'redaction'] });
    expect(screen.getByTestId('tool-blur').className).not.toContain('tool-btn-locked');
    expect(screen.getByTestId('tool-redaction').className).not.toContain('tool-btn-locked');
  });

  it('calls onLockedFeature instead of activating the tool when locked', () => {
    const onLockedFeature = vi.fn();
    renderToolbar({ premiumFeatures: [], onLockedFeature });
    screen.getByTestId('tool-blur').click();
    expect(onLockedFeature).toHaveBeenCalledWith('blur');
    expect(useViewerStore.getState().activeTool).not.toBe('blur');
  });

  it('activates the tool directly (no upsell) when the feature is entitled', () => {
    const onLockedFeature = vi.fn();
    renderToolbar({ premiumFeatures: ['blur', 'redaction'] satisfies PremiumFeature[], onLockedFeature });
    screen.getByTestId('tool-redaction').click();
    expect(onLockedFeature).not.toHaveBeenCalled();
    expect(useViewerStore.getState().activeTool).toBe('redaction');
  });

  it('shows a persistent hint while blur is active, distinct from redaction', () => {
    useViewerStore.getState().setActiveTool('blur');
    renderToolbar({ premiumFeatures: ['blur', 'redaction'] });
    expect(screen.getByTestId('region-tool-hint').textContent).toBe('Blur is cosmetic — not secure redaction');
  });

  it('shows a persistent hint while redaction is active', () => {
    useViewerStore.getState().setActiveTool('redaction');
    renderToolbar({ premiumFeatures: ['blur', 'redaction'] });
    expect(screen.getByTestId('region-tool-hint').textContent).toBe('Redaction is permanent and applied on export');
  });

  it('shows no region hint when a different tool is active', () => {
    useViewerStore.getState().setActiveTool('pen');
    renderToolbar({ premiumFeatures: ['blur', 'redaction'] });
    expect(screen.queryByTestId('region-tool-hint')).toBeNull();
  });
});

describe('AnnotateToolbar text tool (Task 7)', () => {
  it('activates the text tool directly — free-plan, never gated', () => {
    renderToolbar({ allowedTools: [] }); // even with an empty allow-list, text isn't a ToolId to gate
    screen.getByTestId('tool-text').click();
    expect(useViewerStore.getState().activeTool).toBe('text');
    expect(screen.getByTestId('tool-text').className).not.toContain('tool-btn-locked');
  });

  it('shows no per-tool style controls (Width/Opacity) while the text tool is active', () => {
    useViewerStore.getState().setActiveTool('text');
    renderToolbar();
    expect(screen.queryByText('Width')).toBeNull();
    expect(screen.queryByText('Opacity')).toBeNull();
  });

  it('shows the text properties panel when a text object is selected, regardless of active tool', () => {
    useObjectsStore.getState().hydrate([textObj()]);
    useObjectsStore.getState().select('txt1');
    useViewerStore.getState().setActiveTool('pen');
    renderToolbar();
    expect(screen.getByTestId('text-properties-panel')).toBeTruthy();
  });

  it('hides the text properties panel when nothing is selected', () => {
    useObjectsStore.getState().hydrate([textObj()]);
    renderToolbar();
    expect(screen.queryByTestId('text-properties-panel')).toBeNull();
  });

  it('hides the text properties panel when the selected object is not a text object', () => {
    useObjectsStore.getState().hydrate([
      {
        id: 'img1',
        type: 'image',
        page: 0,
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        rotation: 0,
        opacity: 1,
        asset: { assetId: '00000000-0000-4000-8000-000000000000', sha256: 's', mime: 'image/png', naturalWidth: 10, naturalHeight: 10 },
      },
    ]);
    useObjectsStore.getState().select('img1');
    renderToolbar();
    expect(screen.queryByTestId('text-properties-panel')).toBeNull();
  });
});

describe('AnnotateToolbar Undo/Redo routing (object tools vs annotations)', () => {
  it('routes Undo to the OBJECTS store while an object tool is active (same routing as Ctrl+Z)', () => {
    useObjectsStore.getState().add(textObj()); // one undoable objects op
    useViewerStore.getState().setActiveTool('text');
    renderToolbar();
    expect(useObjectsStore.getState().objects).toHaveLength(1);

    const undoBtn = screen.getByTestId('undo');
    expect(undoBtn.hasAttribute('disabled')).toBe(false); // enabled off the objects stack
    fireEvent.click(undoBtn);

    expect(useObjectsStore.getState().objects).toHaveLength(0); // objects undo fired
    expect(useObjectsStore.getState().canRedo()).toBe(true);
  });

  it('routes Redo to the OBJECTS store while an object tool is active', () => {
    useObjectsStore.getState().add(textObj());
    useObjectsStore.getState().undo();
    useViewerStore.getState().setActiveTool('image'); // any object tool
    renderToolbar();

    const redoBtn = screen.getByTestId('redo');
    expect(redoBtn.hasAttribute('disabled')).toBe(false);
    fireEvent.click(redoBtn);

    expect(useObjectsStore.getState().objects).toHaveLength(1); // objects redo fired
  });

  it('keeps routing Undo to the ANNOTATIONS store for non-object tools, even with objects history present', () => {
    useObjectsStore.getState().add(textObj()); // objects stack non-empty...
    useViewerStore.getState().setActiveTool('pen'); // ...but an annotation tool is active
    renderToolbar();

    // No annotation history on the current page -> the button is disabled (annotation routing),
    // NOT enabled off the objects stack.
    expect(screen.getByTestId('undo').hasAttribute('disabled')).toBe(true);
    expect(useObjectsStore.getState().objects).toHaveLength(1); // untouched
  });
});
