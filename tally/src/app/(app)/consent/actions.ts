"use server";

import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { startGoogleOAuth } from "@/lib/auth/google";
import { recordConsent } from "@/lib/consent";
import { safeFrom } from "@/lib/nav";

/** "I agree": records consent for the signed-in user. With gmail=1 it then starts the Google connect again so the token gets saved. */
export async function giveConsent(formData: FormData): Promise<void> {
  const sb = await createServerSupabase();
  const { data } = await sb.auth.getUser();
  if (!data.user) redirect("/login");
  try {
    await recordConsent(sb, data.user.id);
  } catch (e) {
    console.error("recording consent failed", e);
    redirect("/consent?error=1");
  }
  if (formData.get("gmail") === "1" && process.env.NEXT_PUBLIC_GOOGLE_SIGNIN === "true") await startGoogleOAuth();
  redirect(safeFrom(formData.get("next")) ?? "/settings");
}
