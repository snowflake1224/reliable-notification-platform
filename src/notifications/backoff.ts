/**
 * Exponential backoff with jitter: 1s, 2s, 4s, ... capped at `maxMs`, and each delay is
 * randomised between 50% and 100% so many failed emails do not all retry at the same moment.
 */
export function retryDelayMs(attempt: number, baseMs = 1000, maxMs = 60_000, random = Math.random): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}
