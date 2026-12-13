// Server-only: this module uses the service-role key and must never be imported from client code.
// (The `server-only` package is not installed; keep imports to route handlers, server actions and jobs.)
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export function createAdminSupabase(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url) throw new Error("NEXT_PUBLIC_SUPABASE_URL is not set");
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return createClient(url, key, { auth: { persistSession: false } });
}
