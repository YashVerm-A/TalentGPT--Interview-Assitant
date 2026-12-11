/**
 * Bounded FIFO request queue used when every chat worker is busy.
 *
 * The SSE route emits queue positions while waiting, so a user on a public
 * deployment sees "queued at position 3" instead of an opaque hang.
 */
export class QueueFullError extends Error {
  constructor(max) {
    super(`The coach is handling a full batch of requests (${max} waiting). Please try again in a minute.`);
    this.name = 'QueueFullError';
    this.code = 'QUEUE_FULL';
  }
}

export class QueueTimeoutError extends Error {
  constructor(ms) {
    super(`The coach is still busy after ${Math.round(ms / 1000)} seconds. Please try again shortly.`);
    this.name = 'QueueTimeoutError';
    this.code = 'QUEUE_TIMEOUT';
  }
}

export class RequestQueue {
  constructor({ concurrency = 2, maxQueue = 12, timeoutMs = 45_000 } = {}) {
    this.concurrency = Math.max(1, concurrency);
    this.maxQueue = Math.max(0, maxQueue);
    this.timeoutMs = Math.max(0, timeoutMs);
    this.active = 0;
    this.waiting = [];
    this.totalServed = 0;
  }

  #notifyPositions() {
    this.waiting.forEach((entry, index) => {
      entry.onPosition?.(index + 1);
    });
  }

  #drain() {
    while (this.active < this.concurrency && this.waiting.length > 0) {
      const entry = this.waiting.shift();
      clearTimeout(entry.timer);
      this.active += 1;
      entry.resolve(this.#releaseOnce());
    }
    this.#notifyPositions();
  }

  #releaseOnce() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.totalServed += 1;
      this.#drain();
    };
  }

  stats() {
    return {
      active: this.active,
      waiting: this.waiting.length,
      concurrency: this.concurrency,
      max_queue: this.maxQueue
    };
  }

  async acquire({ signal, onPosition } = {}) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    if (this.active < this.concurrency && this.waiting.length === 0) {
      this.active += 1;
      return this.#releaseOnce();
    }

    if (this.waiting.length >= this.maxQueue) throw new QueueFullError(this.maxQueue);

    return new Promise((resolve, reject) => {
      const entry = {
        resolve,
        reject,
        onPosition,
        timer: null
      };

      const cleanup = () => {
        const index = this.waiting.indexOf(entry);
        if (index !== -1) this.waiting.splice(index, 1);
        signal?.removeEventListener('abort', onAbort);
        this.#notifyPositions();
      };

      const onAbort = () => {
        clearTimeout(entry.timer);
        cleanup();
        reject(signal.reason || new DOMException('Aborted', 'AbortError'));
      };

      if (this.timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          cleanup();
          reject(new QueueTimeoutError(this.timeoutMs));
        }, this.timeoutMs);
      }

      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(entry);
      this.#notifyPositions();
    });
  }
}
