import { setTimeout as sleep } from 'node:timers/promises';

/** An error that a retry cannot fix, such as a 404 or a blocked address. */
export class PermanentError extends Error {}

/** Runs fn over items with at most `limit` in flight. Stops handing out work once aborted. */
export async function forEachLimit(items, limit, signal, fn) {
  const queue = items.values();
  const worker = async () => {
    for (const item of queue) {
      signal?.throwIfAborted();
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Retries with exponential backoff. An error may ask for a longer wait through retryAfterMs. */
export async function retry(fn, { attempts, baseMs = 500, maxMs = 30_000, signal }) {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await fn(attempt);
    } catch (error) {
      if (error instanceof PermanentError || attempt >= attempts || signal?.aborted) throw error;
      const wait = Math.max(baseMs * 2 ** (attempt - 1), error.retryAfterMs ?? 0);
      await sleep(Math.min(wait, maxMs), undefined, { signal });
    }
  }
}

/** Returns a function that resolves no more often than once every `delayMs`, across all callers. */
export function createPacer(delayMs, signal) {
  let next = 0;
  return async () => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + delayMs;
    if (at > now) await sleep(at - now, undefined, { signal });
  };
}
