// annotationOps.ts — Command model + per-page undo/redo (01-frontend-pdf-engine.md §8.3, §9).
// A command is one user-perceived gesture (never a raw store delta) and carries full annotation
// copies on both sides so undo works even after later commands changed neighbors.
import type { Annotation } from '@pdfsuite/shared';

export type Command =
  | { kind: 'add'; page: number; annotations: Annotation[] } // composite-capable (drawn signature)
  | { kind: 'delete'; page: number; annotations: Annotation[] } // full copies for undo
  | { kind: 'modify'; page: number; before: Annotation[]; after: Annotation[] } // index-aligned
  | { kind: 'erase'; page: number; removed: Annotation[]; added: Annotation[] }
  | { kind: 'clearPage'; page: number; removed: Annotation[] };

const STACK_LIMIT = 100;

interface PageStacks {
  undo: Command[];
  redo: Command[];
}

type Direction = 'forward' | 'inverse';

export class AnnotationOps {
  private stacks = new Map<number, PageStacks>();

  constructor(
    private readonly read: () => Annotation[],
    private readonly write: (next: Annotation[]) => void,
  ) {}

  private stacksFor(page: number): PageStacks {
    let s = this.stacks.get(page);
    if (!s) {
      s = { undo: [], redo: [] };
      this.stacks.set(page, s);
    }
    return s;
  }

  private mutate(cmd: Command, direction: Direction): void {
    const current = this.read();
    switch (cmd.kind) {
      case 'add': {
        if (direction === 'forward') {
          this.write([...current, ...cmd.annotations]);
        } else {
          const ids = new Set(cmd.annotations.map((a) => a.id));
          this.write(current.filter((a) => !ids.has(a.id)));
        }
        return;
      }
      case 'delete': {
        if (direction === 'forward') {
          const ids = new Set(cmd.annotations.map((a) => a.id));
          this.write(current.filter((a) => !ids.has(a.id)));
        } else {
          // re-insert; original array position not preserved (re-append) — accepted (§9.2)
          this.write([...current, ...cmd.annotations]);
        }
        return;
      }
      case 'modify': {
        const to = direction === 'forward' ? cmd.after : cmd.before;
        const byId = new Map(to.map((a) => [a.id, a]));
        this.write(current.map((a) => byId.get(a.id) ?? a));
        return;
      }
      case 'erase': {
        if (direction === 'forward') {
          const removeIds = new Set(cmd.removed.map((a) => a.id));
          this.write([...current.filter((a) => !removeIds.has(a.id)), ...cmd.added]);
        } else {
          const removeIds = new Set(cmd.added.map((a) => a.id));
          this.write([...current.filter((a) => !removeIds.has(a.id)), ...cmd.removed]);
        }
        return;
      }
      case 'clearPage': {
        if (direction === 'forward') {
          this.write(current.filter((a) => a.page !== cmd.page));
        } else {
          this.write([...current, ...cmd.removed]);
        }
        return;
      }
    }
  }

  /** Mutate + push on the page's undo stack, clear its redo stack. */
  apply(cmd: Command): void {
    this.mutate(cmd, 'forward');
    const s = this.stacksFor(cmd.page);
    s.undo.push(cmd);
    if (s.undo.length > STACK_LIMIT) s.undo.shift();
    s.redo = []; // branch truncation
  }

  undo(page: number): boolean {
    const s = this.stacksFor(page);
    const cmd = s.undo.pop();
    if (!cmd) return false;
    this.mutate(cmd, 'inverse');
    s.redo.push(cmd);
    return true;
  }

  redo(page: number): boolean {
    const s = this.stacksFor(page);
    const cmd = s.redo.pop();
    if (!cmd) return false;
    this.mutate(cmd, 'forward');
    s.undo.push(cmd);
    return true;
  }

  canUndo(page: number): boolean {
    return this.stacksFor(page).undo.length > 0;
  }

  canRedo(page: number): boolean {
    return this.stacksFor(page).redo.length > 0;
  }

  /** Builds + applies a clearPage command (undoable). */
  clearPage(page: number): void {
    const removed = this.read().filter((a) => a.page === page);
    this.apply({ kind: 'clearPage', page, removed });
  }

  /** Called after any pageSequence operation (§9.4) and project load. */
  resetAllStacks(): void {
    this.stacks.clear();
  }
}
