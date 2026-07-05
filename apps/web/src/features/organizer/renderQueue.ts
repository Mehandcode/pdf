// Bounded-concurrency task queue (01-frontend-pdf-engine.md §11.2 "Render queue: 2 concurrent").
// Framework/DOM-free so the concurrency mechanics are directly unit-testable; the tasks it runs
// (thumbnail rendering) are supplied by the caller.
export class ConcurrencyQueue {
  private running = 0;
  private readonly waiters: (() => void)[] = [];

  constructor(private readonly max: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.running++;
    try {
      return await task();
    } finally {
      this.running--;
      const next = this.waiters.shift();
      if (next) next();
    }
  }

  get activeCount(): number {
    return this.running;
  }

  get pendingCount(): number {
    return this.waiters.length;
  }
}
