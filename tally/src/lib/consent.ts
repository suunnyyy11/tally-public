import type { SupabaseClient } from "@supabase/supabase-js";
import { formatDayMon, toISTDate } from "./money/dates";

/** Bump this whenever the privacy page changes in a way people should agree to again. */
export const CONSENT_VERSION = "2026-12-10";

/** Set when someone ticks the box on the login page; read (and cleared) by the auth callback. */
export const CONSENT_COOKIE = "tally_consent";

type Env = Record<string, string | undefined>;

export function consentCookieOptions(env: Env = process.env) {
  return { httpOnly: true, secure: env.NODE_ENV === "production", sameSite: "lax" as const, maxAge: 600, path: "/" };
}

/** Where to send someone who has not agreed yet. `next` must already be a safe path. */
export function consentPath(next = "/settings", gmail = false): string {
  return `/consent?next=${next}${gmail ? "&gmail=1" : ""}`;
}

/** The stored consent, whatever its version. Null when never given. */
export async function getConsent(
  sb: SupabaseClient,
  userId: string,
): Promise<{ version: string; consentedAt: string; current: boolean } | null> {
  const { data, error } = await sb.from("user_consents").select("version, consented_at").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return { version: data.version, consentedAt: data.consented_at, current: data.version === CONSENT_VERSION };
}

/** True when the user agreed to the current version. A database error throws: never guess. */
export async function hasConsent(sb: SupabaseClient, userId: string): Promise<boolean> {
  return (await getConsent(sb, userId))?.current === true;
}

/** Records (or renews) consent to the current version. Run with the user's own client (row-level security). */
export async function recordConsent(sb: SupabaseClient, userId: string): Promise<void> {
  const { error } = await sb
    .from("user_consents")
    .upsert({ user_id: userId, version: CONSENT_VERSION, consented_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) throw error;
}

/** "10 Dec 2026", in IST. */
export function formatConsentDate(iso: string): string {
  const d = toISTDate(new Date(iso));
  return `${formatDayMon(d)} ${d.slice(0, 4)}`;
}
