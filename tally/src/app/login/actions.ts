"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { startGoogleOAuth } from "@/lib/auth/google";
import { CONSENT_COOKIE, CONSENT_VERSION, consentCookieOptions, consentPath, hasConsent } from "@/lib/consent";

export type LoginState = { status: "idle" | "sent" | "error"; message?: string };

export async function sendMagicLink(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) {
    return { status: "error", message: "Enter a valid email address." };
  }
  const origin = (await headers()).get("origin") ?? "http://localhost:3000";
  const supabase = await createServerSupabase();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: `${origin}/auth/callback` },
  });
  if (error) return { status: "error", message: "Could not send the link. Try again in a minute." };
  return { status: "sent", message: `Link sent to ${email}. Open it on this device.` };
}

/**
 * Google sign-in that also asks for read-only Gmail access (and a refresh token). Used by login and Settings.
 * Signed out (login page): the "I've read how Tally uses my data" box must be ticked; a short-lived cookie carries
 * that to the callback, which records it. Signed in (Settings): consent must already be on file.
 */
export async function signInWithGoogleAction(formData?: FormData): Promise<void> {
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (data.user) {
    if (!(await hasConsent(supabase, data.user.id))) redirect(consentPath("/settings", true));
  } else {
    if (formData?.get("agree") !== "on") redirect("/login?error=consent");
    (await cookies()).set(CONSENT_COOKIE, CONSENT_VERSION, consentCookieOptions());
  }
  await startGoogleOAuth();
}
