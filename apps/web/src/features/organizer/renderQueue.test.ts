import { describe, expect, it } from 'vitest';
import { ConcurrencyQueue } from './renderQueue';

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('ConcurrencyQueue', () => {
  it('runs up to `max` tasks concurrently and queues the rest', async () => {
    const queue = new ConcurrencyQueue(2);
    const d1 = deferred<number>();
    const d2 = deferred<number>();
    const d3 = deferred<number>();

    const r1 = queue.run(() => d1.promise);
    const r2 = queue.run(() => d2.promise);
    const r3 = queue.run(() => d3.promise);

    // Let microtasks settle so `run` has entered its bodies.
    await Promise.resolve();
    await Promise.resolve();
    expect(queue.activeCount).toBe(2);
    expect(queue.pendingCount).toBe(1);

    d1.resolve(1);
    await r1;
    await Promise.resolve();
    expect(queue.activeCount).toBe(2); // task 3 picked up the freed slot

    d2.resolve(2);
    d3.resolve(3);
    expect(await r2).toBe(2);
    expect(await r3).toBe(3);
    expect(queue.activeCount).toBe(0);
  });

  it('propagates task rejection without leaking the slot', async () => {
    const queue = new ConcurrencyQueue(1);
    await expect(
      queue.run(() => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    expect(queue.activeCount).toBe(0);
    expect(await queue.run(() => Promise.resolve('ok'))).toBe('ok');
  });
});
