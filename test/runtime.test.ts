import { describe, expect, it } from "vitest";
import { FifoConcurrencyLimiter, RuntimeError, throwIfAborted } from "../src/runtime.js";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("FifoConcurrencyLimiter", () => {
  it("executes queued tasks in strict FIFO order", async () => {
    const limiter = new FifoConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 10 });
    const gate = deferred();
    const order: string[] = [];

    const first = limiter.run({ timeoutMs: 2000 }, async () => {
      order.push("first-start");
      await gate.promise;
      order.push("first-end");
      return "first";
    });
    const second = limiter.run({ timeoutMs: 2000 }, async () => {
      order.push("second");
      return "second";
    });
    const third = limiter.run({ timeoutMs: 2000 }, async () => {
      order.push("third");
      return "third";
    });

    expect(limiter.activeCount).toBe(1);
    expect(limiter.queuedCount).toBe(2);

    gate.resolve();
    expect(await Promise.all([first, second, third])).toEqual(["first", "second", "third"]);
    expect(order).toEqual(["first-start", "first-end", "second", "third"]);
    expect(limiter.activeCount).toBe(0);
    expect(limiter.queuedCount).toBe(0);
  });

  it("removes aborted waiters from the queue without executing them", async () => {
    const limiter = new FifoConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 5 });
    const gate = deferred();
    let cancelledTaskRan = false;
    const ac = new AbortController();

    const blocker = limiter.run({ timeoutMs: 2000 }, async () => {
      await gate.promise;
      return "ok";
    });

    const queued = limiter.run({ signal: ac.signal, timeoutMs: 2000 }, async () => {
      cancelledTaskRan = true;
      return "never";
    });

    expect(limiter.queuedCount).toBe(1);
    ac.abort();

    await expect(queued).rejects.toMatchObject({ code: "cancelled" });
    expect(limiter.queuedCount).toBe(0);

    gate.resolve();
    await blocker;
    expect(cancelledTaskRan).toBe(false);
  });

  it("rejects immediately with overloaded when queue is full", async () => {
    const limiter = new FifoConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 1 });
    const gate = deferred();

    const p1 = limiter.run({ timeoutMs: 2000 }, async () => {
      await gate.promise;
    });
    const p2 = limiter.run({ timeoutMs: 2000 }, async () => {});
    const p3 = limiter.run({ timeoutMs: 2000 }, async () => {});

    await expect(p3).rejects.toBeInstanceOf(RuntimeError);
    await expect(p3).rejects.toMatchObject({ code: "overloaded" });

    gate.resolve();
    await Promise.all([p1, p2]);
  });

  it("distinguishes timeout from client cancellation", async () => {
    const limiter = new FifoConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 2 });

    const timedOut = limiter.run({ timeoutMs: 40 }, async (signal, isTimedOut) => {
      await new Promise((resolve) => setTimeout(resolve, 90));
      throwIfAborted(signal, isTimedOut);
      return "late";
    });

    await expect(timedOut).rejects.toMatchObject({ code: "timeout" });
  });
});
