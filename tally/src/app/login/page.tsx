"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { sendMagicLink, signInWithGoogleAction, type LoginState } from "./actions";
import { BrandMark } from "@/components/BrandMark";
import { Mascot } from "@/components/Mascot";

function LoginForm() {
  const [state, action, pending] = useActionState<LoginState, FormData>(sendMagicLink, { status: "idle" });
  const params = useSearchParams();
  const linkFailed = params.get("error") === "link";
  const googleFailed = params.get("error") === "google";
  const consentMissing = params.get("error") === "consent";
  const [agreed, setAgreed] = useState(false);
  const showGoogle = process.env.NEXT_PUBLIC_GOOGLE_SIGNIN === "true";
  // With Google sign-in on, the email link is hidden unless asked for: it sends from Supabase's test mailer
  // (a few emails an hour) and only works in the browser that asked for it. Google is also the Gmail connect.
  const showEmail = !showGoogle || process.env.NEXT_PUBLIC_EMAIL_SIGNIN === "true";
  return (
    <div className="blk login">
      <h1>Sign in to Tally</h1>
      {showGoogle && (
        <form action={signInWithGoogleAction}>
          <label className="agree">
            <input type="checkbox" name="agree" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />{" "}
            I&apos;ve read <Link href="/privacy" target="_blank" rel="noreferrer">how Tally uses my data</Link>
          </label>
          <button className="go" type="submit" disabled={!agreed}>Continue with Google</button>
        </form>
      )}
      {showEmail && (
        <>
          <p className="sub">{showGoogle ? "Or we email you a one-time link. No password." : "We email you a one-time link. No password."}</p>
          <form action={action}>
            <label className="lab" htmlFor="email">Email</label>
            <input className="field" id="email" name="email" type="email" autoComplete="email" required />
            <button className="go" type="submit" disabled={pending}>{pending ? "Sending…" : "Email me a link"}</button>
          </form>
        </>
      )}
      {state.message && (
        <p className={state.status === "error" ? "flag" : "sub"} role="status">{state.message}</p>
      )}
      {linkFailed && state.status === "idle" && (
        <p className="flag" role="status">That link did not work or has expired. Ask for a new one.</p>
      )}
      {googleFailed && (
        <p className="flag" role="status">Google sign-in did not work. Please try again.</p>
      )}
      {consentMissing && (
        <p className="flag" role="status">Please tick the box to say you have read how Tally uses your data.</p>
      )}
      <p className="sub">
        Tally searches your mail for bank, shopping, bill and subscription messages and skips anything else it finds.
        It keeps the amount, merchant, date and how you paid, never the email itself.{" "}
        <Link href="/privacy">How Tally uses your data</Link>
      </p>
    </div>
  );
}

export default function LoginPage() {
  return (
    <main className="wrap login-wrap">
      <div className="brand"><BrandMark />Tally</div>
      <Mascot mood="happy" size={72} />
      <Suspense>
        <LoginForm />
      </Suspense>
    </main>
  );
}
