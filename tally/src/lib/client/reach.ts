/**
 * Calls a server action from a button and returns null if the call never comes back (the phone switched apps,
 * lost signal or the server failed), instead of throwing. A throw inside a React transition would replace the
 * whole page with the error screen. Next.js redirects are passed through so navigation still works.
 */
export async function reach<T>(call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch (e) {
    const digest = (e as { digest?: unknown } | null)?.digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) throw e;
    return null;
  }
}

export const LOST_CONNECTION = "Could not reach Tally. Check your connection and try again.";
export const SYNC_CONTINUES =
  "Your phone lost the connection, but the sync carries on in the background. Check back in a few minutes.";
