import { afterEach, describe, expect, it } from 'vitest';
import type { DocObject } from '@pdfsuite/shared';
import { useObjectsStore } from './objects';

function img(id: string, page = 0): DocObject {
  return {
    id,
    type: 'image',
    page,
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    rotation: 0,
    opacity: 1,
    asset: { assetId: '00000000-0000-4000-8000-000000000000', sha256: 's', mime: 'image/png', naturalWidth: 10, naturalHeight: 10 },
  };
}

afterEach(() => useObjectsStore.getState().reset());

describe('objects store', () => {
  it('adds and selects an object, marking it undoable', () => {
    const s = useObjectsStore.getState();
    s.add(img('a'));
    expect(useObjectsStore.getState().objects).toHaveLength(1);
    expect(useObjectsStore.getState().selectedId).toBe('a');
    expect(useObjectsStore.getState().canUndo()).toBe(true);
  });

  it('updates geometry and undoes/redoes the change', () => {
    const s = useObjectsStore.getState();
    s.add(img('a'));
    s.update('a', { bounds: { x: 5, y: 5, width: 20, height: 20 } });
    expect(useObjectsStore.getState().objects[0].bounds).toMatchObject({ x: 5, width: 20 });

    useObjectsStore.getState().undo();
    expect(useObjectsStore.getState().objects[0].bounds).toMatchObject({ x: 0, width: 10 });

    useObjectsStore.getState().redo();
    expect(useObjectsStore.getState().objects[0].bounds).toMatchObject({ x: 5, width: 20 });
  });

  it('removes an object and clears its selection', () => {
    const s = useObjectsStore.getState();
    s.add(img('a'));
    s.remove('a');
    expect(useObjectsStore.getState().objects).toHaveLength(0);
    expect(useObjectsStore.getState().selectedId).toBeNull();
  });

  it('byPage filters by page index', () => {
    const s = useObjectsStore.getState();
    s.add(img('a', 0));
    s.add(img('b', 1));
    expect(useObjectsStore.getState().byPage(1).map((o) => o.id)).toEqual(['b']);
  });

  it('hydrate/setFromSequence replace objects without leaving an undo entry', () => {
    useObjectsStore.getState().hydrate([img('a')]);
    expect(useObjectsStore.getState().canUndo()).toBe(false);
    useObjectsStore.getState().setFromSequence([img('b')]);
    expect(useObjectsStore.getState().objects.map((o) => o.id)).toEqual(['b']);
    expect(useObjectsStore.getState().canUndo()).toBe(false);
  });

  it('round-trips a blur region radiusPt patch through update/undo', () => {
    const blur: DocObject = { id: 'r1', type: 'blur', page: 0, bounds: { x: 0, y: 0, width: 20, height: 20 }, radiusPt: 8 };
    const s = useObjectsStore.getState();
    s.add(blur);
    s.update('r1', { radiusPt: 16 });
    const updated = useObjectsStore.getState().objects[0];
    expect(updated.type).toBe('blur');
    if (updated.type === 'blur') expect(updated.radiusPt).toBe(16);

    useObjectsStore.getState().undo();
    const reverted = useObjectsStore.getState().objects[0];
    expect(reverted.type).toBe('blur');
    if (reverted.type === 'blur') expect(reverted.radiusPt).toBe(8);
  });

  it('round-trips a redaction fill/label patch through update', () => {
    const redaction: DocObject = { id: 'r2', type: 'redaction', page: 0, bounds: { x: 0, y: 0, width: 20, height: 20 }, fill: '#000000' };
    const s = useObjectsStore.getState();
    s.add(redaction);
    s.update('r2', { fill: '#ff0000', label: 'Exempt (b)(4)' });
    const updated = useObjectsStore.getState().objects[0];
    expect(updated.type).toBe('redaction');
    if (updated.type === 'redaction') {
      expect(updated.fill).toBe('#ff0000');
      expect(updated.label).toBe('Exempt (b)(4)');
    }
  });
});
