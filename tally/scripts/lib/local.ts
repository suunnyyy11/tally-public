/** Shared guard for scripts that write to Supabase: local Supabase only (127.0.0.1 or localhost). */

/** Why the script must not run, or null when the URL is local and a service key is present. */
export function localSupabaseError(url: string, serviceKey: string): string | null {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    /* handled below */
  }
  if (host !== "127.0.0.1" && host !== "localhost") {
    return `Refusing to run: NEXT_PUBLIC_SUPABASE_URL host is "${host || url}". This script only runs against local Supabase (127.0.0.1 or localhost).`;
  }
  if (!serviceKey) return "Refusing to run: SUPABASE_SERVICE_ROLE_KEY is missing from .env.local.";
  return null;
}

/** Loads .env.local (shell values win), checks the guard, exits 1 on refusal. Returns the URL and key. */
export function requireLocalSupabase(): { url: string; serviceKey: string } {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    // optional: values may come from the shell
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  const err = localSupabaseError(url, serviceKey);
  if (err) {
    console.error(err);
    process.exit(1);
  }
  return { url, serviceKey };
}
