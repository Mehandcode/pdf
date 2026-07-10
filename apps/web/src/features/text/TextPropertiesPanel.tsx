// TextPropertiesPanel.tsx (Task 7) — family/size/color/bold/italic/align controls for the selected
// text object. Mirrors the toolbar's per-tool style-control pattern (AnnotateToolbar's `styleTool`
// block) but is keyed off object SELECTION rather than the active tool (03-editor-expansion.md
// §4.4) — shown whenever a text object is selected, whichever tool happens to be active. Each
// control writes exactly one store `update` (no local draft state — text properties are simple
// scalar fields), EXCEPT font size: typing there fires a change per keystroke, so it uses the same
// working-copy commit dance as TextBox (draft state, commit once on blur/Enter) — one undo entry
// per adjustment instead of one per keystroke — and clamps to the schema's legal range.
import { useEffect, useState } from 'react';
import type { FontFamily, TextObject } from '@pdfsuite/shared';
import { useObjectsStore, type ObjectPatch } from '../../stores/objects';

// TextObjectSchema.fontSize bounds (packages/shared/src/objects.ts): .min(1).max(1600).
const FONT_SIZE_MIN = 1;
const FONT_SIZE_MAX = 1600;

const FAMILIES: { id: FontFamily; label: string }[] = [
  { id: 'sans', label: 'Sans' },
  { id: 'serif', label: 'Serif' },
  { id: 'mono', label: 'Mono' },
];

const ALIGNS: { id: TextObject['align']; label: string; icon: string }[] = [
  { id: 'left', label: 'Left', icon: '⟸' },
  { id: 'center', label: 'Center', icon: '↔' },
  { id: 'right', label: 'Right', icon: '⟹' },
];

export interface TextPropertiesPanelProps {
  object: TextObject;
}

export function TextPropertiesPanel({ object }: TextPropertiesPanelProps): JSX.Element {
  const patch = (p: ObjectPatch): void => useObjectsStore.getState().update(object.id, p);

  // Font-size draft: committed once on blur/Enter, not per keystroke. Kept in sync when the
  // object's own value changes underneath (undo, selecting a different object).
  const [sizeDraft, setSizeDraft] = useState(String(object.fontSize));
  useEffect(() => {
    setSizeDraft(String(object.fontSize));
  }, [object.id, object.fontSize]);

  const commitFontSize = (): void => {
    const trimmed = sizeDraft.trim();
    const n = trimmed === '' ? Number.NaN : Number(trimmed); // Number('') is 0 — treat empty as unparseable
    if (!Number.isFinite(n)) {
      setSizeDraft(String(object.fontSize)); // unparseable — revert, no store write
      return;
    }
    const clamped = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, n));
    setSizeDraft(String(clamped));
    if (clamped !== object.fontSize) patch({ fontSize: clamped }); // ONE undo entry per adjustment
  };

  return (
    <span className="toolbar-field" role="group" aria-label="Text properties" data-testid="text-properties-panel">
      <select
        aria-label="Font family"
        title="Change the font family of this text."
        value={object.fontFamily}
        onChange={(e) => patch({ fontFamily: e.target.value as FontFamily })}
      >
        {FAMILIES.map((f) => (
          <option key={f.id} value={f.id}>
            {f.label}
          </option>
        ))}
      </select>
      <input
        type="number"
        aria-label="Font size"
        title="Change the font size (in points) of this text."
        min={FONT_SIZE_MIN}
        max={FONT_SIZE_MAX}
        value={sizeDraft}
        onChange={(e) => setSizeDraft(e.target.value)}
        onBlur={commitFontSize}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitFontSize();
          }
        }}
        style={{ width: 56 }}
      />
      <input
        type="color"
        aria-label="Text color"
        title="Change the text color."
        value={object.color}
        onChange={(e) => patch({ color: e.target.value })}
      />
      <button
        type="button"
        className={`tool-btn${object.bold ? ' tool-btn-active' : ''}`}
        aria-pressed={object.bold}
        aria-label="Bold"
        title="Toggle bold."
        onClick={() => patch({ bold: !object.bold })}
      >
        B
      </button>
      <button
        type="button"
        className={`tool-btn${object.italic ? ' tool-btn-active' : ''}`}
        aria-pressed={object.italic}
        aria-label="Italic"
        title="Toggle italic."
        onClick={() => patch({ italic: !object.italic })}
      >
        I
      </button>
      {ALIGNS.map((a) => (
        <button
          key={a.id}
          type="button"
          className={`tool-btn${object.align === a.id ? ' tool-btn-active' : ''}`}
          aria-pressed={object.align === a.id}
          aria-label={`Align ${a.label.toLowerCase()}`}
          title={`Align text ${a.label.toLowerCase()}.`}
          onClick={() => patch({ align: a.id })}
        >
          {a.icon}
        </button>
      ))}
    </span>
  );
}
