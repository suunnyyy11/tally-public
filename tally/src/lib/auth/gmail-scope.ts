export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

/** Asks Google which scopes an access token was granted. False on any failure (fail closed). */
export async function hasGmailScope(accessToken: string | null | undefined, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!accessToken) return false;
  try {
    const res = await fetchImpl(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { scope?: string };
    return (body.scope ?? "").split(/\s+/).includes(GMAIL_SCOPE);
  } catch {
    return false;
  }
}
