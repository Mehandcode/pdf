import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { PremiumFeature } from '@pdfsuite/shared';
import { useViewerStore } from '../../stores/viewer';
import { useAnnotationsStore } from '../../stores/annotations';
import { AnnotateToolbar, type AnnotateToolbarProps } from './AnnotateToolbar';

afterEach(() => {
  cleanup();
  useViewerStore.getState().reset();
  useAnnotationsStore.getState().reset();
});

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
