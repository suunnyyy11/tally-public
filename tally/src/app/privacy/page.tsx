import type { Metadata } from "next";
import Link from "next/link";
import { llmConfig, type LlmConfig } from "@/lib/ai/config";
import { CONSENT_VERSION } from "@/lib/consent";
import { aiDescription, HOSTING_COPY, NEVER_COPY, READS_COPY, RECAP_COPY, STORES_COPY } from "@/lib/privacy-copy";
import { BrandMark } from "@/components/BrandMark";

export const metadata: Metadata = { title: "How Tally uses your data" };
// The AI wording is read from the server's settings, so never build it once and cache it.
export const dynamic = "force-dynamic";

export default function PrivacyPage() {
  let cfg: LlmConfig | null = null;
  try {
    cfg = llmConfig();
  } catch {
    cfg = null;
  }
  const contact = (process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "").trim();
  return (
    <main className="privacy">
      <div className="brand"><BrandMark />Tally</div>
      <h1>How Tally uses your data</h1>
      <p className="sub">Version {CONSENT_VERSION}</p>

      <h2>What Tally reads</h2>
      <ul>
        {READS_COPY.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>

      <h2>What Tally never does</h2>
      <ul>
        {NEVER_COPY.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>

      <h2>Where the text goes</h2>
      <p>{aiDescription(cfg)}</p>
      <p>{RECAP_COPY}</p>
      <p>{HOSTING_COPY}</p>

      <h2>What Tally stores</h2>
      <ul>
        {STORES_COPY.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>

      <h2>How to stop</h2>
      <ul>
        <li>In Settings, Disconnect Gmail stops Tally reading your email and deletes the stored access key.</li>
        <li>In Settings, Delete account deletes your account and everything stored about you.</li>
        <li>You can also remove Tally&apos;s access at myaccount.google.com/permissions.</li>
      </ul>

      <h2>Questions</h2>
      <p>
        {contact ? (
          <>Write to <a href={`mailto:${contact}`}>{contact}</a>.</>
        ) : (
          "Ask the person who invited you."
        )}
      </p>
      <p>
        <Link href="/">Back to Tally</Link>
      </p>
    </main>
  );
}
