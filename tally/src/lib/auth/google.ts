import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";

/** Starts Google sign-in with read-only Gmail access (and a refresh token), returning to /auth/callback?gmail=1. */
export async function startGoogleOAuth(): Promise<never> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? "http";
  const origin = h.get("origin") ?? (host ? `${proto}://${host}` : "http://localhost:3000");
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${origin}/auth/callback?gmail=1`,
      scopes: "https://www.googleapis.com/auth/gmail.readonly",
      queryParams: { access_type: "offline", prompt: "consent" },
    },
  });
  if (error || !data.url) redirect("/login?error=google");
  redirect(data.url);
}
