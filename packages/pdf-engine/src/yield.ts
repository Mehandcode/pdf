// yield.ts — cooperative yielding contract (02-export-compare.md §0.4).
// Keeps long-running loops (page copy, annotation draw, text extraction, diff, pixel scan) from
// freezing the main thread: checked at least once per page (export), per page-pair (diff), per
// 64k-pixel chunk (raster).
import { ExportError } from './errors';

export interface YieldState {
  last: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function createYieldState(): YieldState {
  return { last: nowMs() };
}

export async function maybeYield(state: YieldState, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new ExportError('CANCELLED');
  const now = nowMs();
  if (now - state.last > 16) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    state.last = nowMs();
  }
}
