import type { LlmConfig } from "@/lib/ai/config";

const READ_ONLY = "That text is sent to it only to read it.";
const CLAUDE_TERMS = "Anthropic's API terms say they don't train on it by default.";
const OWN_AI = "an AI model run by the person who runs Tally";

export const HOSTING_COPY = "Your data is stored with Supabase (Mumbai, India) and the app runs on Vercel.";
const TUNNEL = "It reaches that computer through an encrypted Cloudflare tunnel.";

function isLocalUrl(u: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(u).hostname);
  } catch {
    return true;
  }
}

/**
 * One short paragraph, for users, about which AI reads the text of each money email or SMS.
 * Built from the resolved provider; claims only what the configuration shows. Null = config not usable.
 */
export function aiDescription(cfg: LlmConfig | null): string {
  const lead = "Tally's AI reads the text of each money email or SMS to pull out the amount, shop and date.";
  if (!cfg) return `${lead} That text is sent to the AI only to read it.`;
  if (cfg.provider === "anthropic") return `${lead} Right now it uses Claude, made by Anthropic. ${READ_ONLY} ${CLAUDE_TERMS}`;
  const tunnel = isLocalUrl(cfg.ollama.baseUrl) ? "" : ` ${TUNNEL}`;
  if (cfg.provider === "ollama") return `${lead} Right now it uses ${OWN_AI}.${tunnel} ${READ_ONLY}`;
  return `${lead} Right now it uses Claude, made by Anthropic, with ${OWN_AI} as a backup when Claude isn't available.${tunnel} ${READ_ONLY} For Claude, ${CLAUDE_TERMS}`;
}

/** "What Tally reads" and "What Tally never does" bullets. */
export const READS_COPY = [
  "Tally searches your mail for bank, shopping, bill and subscription messages. A few other messages can match that search; Tally reads those too, then skips them.",
  "Gmail access is read-only. Tally never sends, deletes or changes any email.",
  "UPI bank texts that you choose to forward to Tally.",
];

export const NEVER_COPY = ["It does not sell your data."];

/** "What Tally stores" bullets. */
export const STORES_COPY = [
  "Your transactions: amount, shop, date, category.",
  "A link to the email each one came from. No part of the email's text is kept.",
  "The sender and subject line of each email it looked at, including ones it skipped.",
  "Your Gmail access key, stored encrypted.",
  "A forwarded text that cannot be read straight away waits in a queue, and is removed once it has been processed.",
];

/** Sentence under "Where the text goes". */
export const RECAP_COPY =
  "Summaries of your spending (totals, categories, subscription names and amounts) are also sent to the same AI, to word your weekly and monthly recap.";
