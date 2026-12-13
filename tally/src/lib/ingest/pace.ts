/**
 * Spaces out the starts of calls that run side by side, so a burst stays under a provider's requests-per-minute
 * limit. Each call to the returned function waits its turn, then resolves; calls are served in the order made.
 */
export function startGate(
  minGapMs: number,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): () => Promise<void> {
  let next = 0;
  return async () => {
    if (minGapMs <= 0) return;
    const t = now();
    const at = Math.max(t, next);
    next = at + minGapMs;
    if (at > t) await sleep(at - t);
  };
}

/** The least a cron run gives one user while there is time for one at all. */
export const CRON_USER_FLOOR_MS = 30_000;

/**
 * How long the cron gives the next user: an even share of what is left (less the worst-case email it holds back)
 * between the users still waiting, at least the floor, never more than is left. A lone user gets nearly all of it.
 */
export function cronUserBudgetMs(leftMs: number, minUserMs: number, usersLeft: number): number {
  const usable = leftMs - minUserMs;
  const share = Math.floor(usable / Math.max(1, usersLeft));
  return Math.min(usable, Math.max(CRON_USER_FLOOR_MS, share));
}
