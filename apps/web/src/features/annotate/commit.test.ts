import { describe, expect, it } from 'vitest';
import { AnnotationSchema } from '@pdfsuite/shared';
import type { ToolStyle } from '../../stores/annotations';
import { buildAnnotation, committedTool } from './commit';

const meta = {
  id: '11111111-1111-4111-8111-111111111111',
  page: 0,
  author: 'Alice',
  timestamp: '2026-07-06T10:00:00.000Z',
};
const bounds = { type: 'bounds', x: 10, y: 20, width: 30, height: 40 } as const;

describe('committedTool', () => {
  it('maps the web-only highlight tool to a canonical rect', () => {
    expect(committedTool('highlight')).toBe('rect');
  });

  it('passes canonical tools through unchanged', () => {
    expect(committedTool('rect')).toBe('rect');
    expect(committedTool('pen')).toBe('pen');
    expect(committedTool('signature')).toBe('signature');
  });
});

describe('buildAnnotation — Highlight preset', () => {
  const highlightStyle: ToolStyle = { color: '#ffe066', thickness: 0, opacity: 0.35, fill: true };

  it('commits a highlight as a canonical filled, border-less rect', () => {
    const a = buildAnnotation('highlight', highlightStyle, bounds, meta);
    expect(a.tool).toBe('rect');
    expect(a.fill).toBe(true);
    expect(a.thickness).toBe(0);
    expect(a.opacity).toBe(0.35);
    expect(a.color).toBe('#ffe066');
    expect(a.content).toBeNull();
  });

  it('produces a payload that parses against the canonical AnnotationSchema', () => {
    const a = buildAnnotation('highlight', highlightStyle, bounds, meta);
    const parsed = AnnotationSchema.parse(a);
    // The stored tool is a real ToolId — no 'highlight' leaks into the payload.
    expect(parsed.tool).toBe('rect');
  });
});

describe('buildAnnotation — other tools', () => {
  it('a hollow rect carries fill:false', () => {
    const a = buildAnnotation('rect', { color: '#2f6fed', thickness: 2, opacity: 1, fill: false }, bounds, meta);
    expect(a.tool).toBe('rect');
    expect(a.fill).toBe(false);
  });

  it('non-rect tools do not carry a fill flag', () => {
    const a = buildAnnotation(
      'pen',
      { color: '#1a1a1e', thickness: 2, opacity: 1 },
      { type: 'points', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
      meta,
    );
    expect(a.tool).toBe('pen');
    expect('fill' in a).toBe(false);
  });
});
