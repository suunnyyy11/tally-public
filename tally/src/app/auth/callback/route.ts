import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { saveGmailConnection } from "@/lib/data/gmail";
import { hasGmailScope } from "@/lib/auth/gmail-scope";
import { CONSENT_COOKIE, CONSENT_VERSION, consentCookieOptions, consentPath, hasConsent, recordConsent } from "@/lib/consent";

export async function GET(request: NextRequest) {
  // Redirect back to the host the browser actually used, so the session cookie stays on it.
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? request.nextUrl.host;
  const proto = request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "");
  const origin = `${proto}://${host}`;
  const code = request.nextUrl.searchParams.get("code");
  const wantsGmail = request.nextUrl.searchParams.get("gmail") === "1";
  // The login page's tick box leaves this short-lived cookie; it is spent here, whatever happens next.
  const ticked = request.cookies.get(CONSENT_COOKIE)?.value;
  const go = (path: string) => {
    const res = NextResponse.redirect(`${origin}${path}`);
    if (ticked !== undefined) res.cookies.set(CONSENT_COOKIE, "", { ...consentCookieOptions(), maxAge: 0 });
    return res;
  };
  if (code) {
    const supabase = await createServerSupabase();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      const refreshToken = data.session?.provider_refresh_token;
      const user = data.session?.user ?? data.user;
      if ((refreshToken || wantsGmail) && user) {
        // The token is saved only when the user has agreed to the current privacy version.
        let consented = false;
        try {
          if (ticked === CONSENT_VERSION) await recordConsent(supabase, user.id);
          consented = await hasConsent(supabase, user.id);
        } catch (e) {
          console.error("recording or checking consent failed", e);
        }
        if (!consented) return go(consentPath("/settings", true));
      }
      if (refreshToken && user) {
        // Google lets people untick the Gmail permission on the consent screen: only save when it was granted.
        if (!(await hasGmailScope(data.session?.provider_token))) return go("/settings?gmail=missing");
        try {
          await saveGmailConnection(createAdminSupabase(), user.id, refreshToken, user.email ?? "");
          return go("/settings?gmail=connected");
        } catch (e) {
          console.error("saving the Gmail connection failed", e);
          return go("/settings?gmail=error");
        }
      }
      if (wantsGmail) return go("/settings?gmail=missing");
      return go("/");
    }
  }
  return go("/login?error=link");
}
