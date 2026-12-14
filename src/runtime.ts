// Bounded FIFO concurrency limiter and AbortSignal + timeout runner.

export type RuntimeErrorCode = "cancelled" | "timeout" | "overloaded";

export class RuntimeError extends Error {
  readonly code: RuntimeErrorCode;

  constructor(code: RuntimeErrorCode, message: string) {
    super(message);
    this.name = "RuntimeError";
    this.code = code;
  }
}

export type ComposedSignal = {
  signal: AbortSignal;
  isTimedOut: () => boolean;
  cleanup: () => void;
};

export function composeSignal(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number,
): ComposedSignal {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = (): void => {
    if (!controller.signal.aborted) {
      controller.abort(externalSignal?.reason ?? new RuntimeError("cancelled", "Request was cancelled."));
    }
  };

  if (externalSignal?.aborted) {
    onExternalAbort();
  } else if (externalSignal) {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      timedOut = true;
      controller.abort(new RuntimeError("timeout", `Request exceeded ${timeoutMs}ms timeout.`));
    }
  }, timeoutMs);
  timer.unref();

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

export function throwIfAborted(signal: AbortSignal, isTimedOut: () => boolean): void {
  if (!signal.aborted) return;
  if (isTimedOut()) {
    throw new RuntimeError("timeout", "Request timed out.");
  }
  throw new RuntimeError("cancelled", "Request was cancelled.");
}

export function defaultYield(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

type QueueWaiter = {
  resolve: () => void;
  reject: (error: Error) => void;
  cleanup: () => void;
};

export type LimiterOptions = {
  maxConcurrent?: number;
  maxQueue?: number;
};

export class FifoConcurrencyLimiter {
  readonly maxConcurrent: number;
  readonly maxQueue: number;
  private active = 0;
  private readonly queue: QueueWaiter[] = [];

  constructor(options?: LimiterOptions) {
    this.maxConcurrent = options?.maxConcurrent ?? 4;
    this.maxQueue = options?.maxQueue ?? 32;
    if (!Number.isInteger(this.maxConcurrent) || this.maxConcurrent < 1) {
      throw new RangeError("maxConcurrent must be an integer of at least 1.");
    }
    if (!Number.isInteger(this.maxQueue) || this.maxQueue < 0) {
      throw new RangeError("maxQueue must be a nonnegative integer.");
    }
  }

  get activeCount(): number {
    return this.active;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  async run<T>(
    options: { signal?: AbortSignal; timeoutMs: number },
    task: (signal: AbortSignal, isTimedOut: () => boolean) => Promise<T>,
  ): Promise<T> {
    const composed = composeSignal(options.signal, options.timeoutMs);
    try {
      throwIfAborted(composed.signal, composed.isTimedOut);
      await this.acquire(composed.signal, composed.isTimedOut);
      try {
        throwIfAborted(composed.signal, composed.isTimedOut);
        return await task(composed.signal, composed.isTimedOut);
      } finally {
        this.release();
      }
    } finally {
      composed.cleanup();
    }
  }

  private acquire(signal: AbortSignal, isTimedOut: () => boolean): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    if (this.queue.length >= this.maxQueue) {
      return Promise.reject(
        new RuntimeError("overloaded", "Server is busy; retry shortly."),
      );
    }

    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const index = this.queue.indexOf(waiter);
        if (index !== -1) {
          this.queue.splice(index, 1);
        }
        waiter.cleanup();
        reject(
          isTimedOut()
            ? new RuntimeError("timeout", "Request timed out while queued.")
            : new RuntimeError("cancelled", "Request was cancelled while queued."),
        );
      };

      const waiter: QueueWaiter = {
        resolve: () => {
          waiter.cleanup();
          resolve();
        },
        reject: (error: Error) => {
          waiter.cleanup();
          reject(error);
        },
        cleanup: () => {
          signal.removeEventListener("abort", onAbort);
        },
      };

      signal.addEventListener("abort", onAbort, { once: true });
      this.queue.push(waiter);
    });
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) {
      next.resolve();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }
}
