/** Pure checks for scripts/schedule-jobs.ts. The app_url pattern must match public.tally_schedule_jobs (migration 0008). */

const LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?";
const PORT = "(?::(?:[1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?";
const HTTPS = new RegExp(`^https://${LABEL}(?:[.]${LABEL})*${PORT}$`);
const LOCAL_HTTP = new RegExp(`^http://(?:localhost|127[.]0[.]0[.]1)${PORT}$`);

/** Why APP_URL is unusable, or null. With prod, only https is accepted (never localhost). */
export function appUrlError(appUrl: string, prod = false): string | null {
  if (HTTPS.test(appUrl)) return null;
  if (!prod && LOCAL_HTTP.test(appUrl)) return null;
  return prod
    ? "APP_URL must be https://host with no path and no trailing slash when --prod is used."
    : "APP_URL must be https://host with no path and no trailing slash (http only for localhost or 127.0.0.1).";
}

/** The separate, explicit --prod path: any https Supabase project, never reached without the flag. */
export function prodSupabaseError(url: string, serviceKey: string): string | null {
  let protocol = "";
  try {
    protocol = new URL(url).protocol;
  } catch {
    /* handled below */
  }
  if (protocol !== "https:") return "Refusing to run with --prod: NEXT_PUBLIC_SUPABASE_URL must be an https:// URL.";
  if (!serviceKey) return "Refusing to run: SUPABASE_SERVICE_ROLE_KEY is missing.";
  return null;
}
