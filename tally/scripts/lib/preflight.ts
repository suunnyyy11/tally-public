/** Pure production-environment checks for scripts/check-prod-env.ts. Results carry NAMES and fixed text only, never values. */
import { llmConfig } from "../../src/lib/ai/config";
import { appUrlError } from "./schedule";

export type Check = { name: string; ok: boolean; note: string; warn?: boolean };
type Env = Record<string, string | undefined>;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"]);
const val = (env: Env, name: string) => (env[name] ?? "").trim();

function httpsPublic(raw: string): { ok: boolean; why: string } {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, why: "is not a valid URL" };
  }
  if (u.protocol !== "https:") return { ok: false, why: "must start with https://" };
  const h = u.hostname.toLowerCase();
  if (LOCAL_HOSTS.has(h) || h.endsWith(".localhost") || /^(10|127|192\.168|169\.254)\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) || /^\[?f[cd][0-9a-f]{0,2}:/.test(h)) {
    return { ok: false, why: "must not be a local or private address" };
  }
  return { ok: true, why: "" };
}

/** Strict base64 that decodes to exactly 32 bytes. */
function isKey32(raw: string): boolean {
  // base64 or base64url, padded or not (what src/lib/crypto/token.ts accepts).
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) return false;
  const bare = raw.replace(/=+$/, "");
  if (bare.length % 4 === 1) return false;
  return Buffer.from(bare, "base64").length === 32;
}

export function checkProdEnv(input: Env): Check[] {
  const out: Check[] = [];
  const add = (name: string, ok: boolean, okNote: string, failNote: string) => out.push({ name, ok, note: ok ? okNote : failNote });

  const supaUrl = val(input, "NEXT_PUBLIC_SUPABASE_URL");
  const u = supaUrl ? httpsPublic(supaUrl) : { ok: false, why: "is missing" };
  add("NEXT_PUBLIC_SUPABASE_URL", u.ok, "https and not local", u.why);

  const anon = val(input, "NEXT_PUBLIC_SUPABASE_ANON_KEY");
  const service = val(input, "SUPABASE_SERVICE_ROLE_KEY");
  add("NEXT_PUBLIC_SUPABASE_ANON_KEY", anon !== "", "set", "is missing");
  add("SUPABASE_SERVICE_ROLE_KEY", service !== "" && service !== anon, "set and different from the anon key", service === "" ? "is missing" : "is the same as the anon key (use the service_role key)");

  const tk = val(input, "TALLY_TOKEN_KEY");
  add("TALLY_TOKEN_KEY", isKey32(tk), "base64 for 32 bytes", tk === "" ? "is missing" : "must be base64 that decodes to exactly 32 bytes");

  const cron = val(input, "CRON_SECRET");
  add("CRON_SECRET", cron.length >= 32, "at least 32 characters", cron === "" ? "is missing" : "must be at least 32 characters");

  if (val(input, "NEXT_PUBLIC_GOOGLE_SIGNIN") !== "true") {
    out.push({ name: "NEXT_PUBLIC_GOOGLE_SIGNIN", ok: true, warn: true, note: 'is not "true", so "Continue with Google" will not show' });
  } else {
    add("GOOGLE_CLIENT_ID", val(input, "GOOGLE_CLIENT_ID") !== "", "set", "is missing (Google sign-in is on)");
    add("GOOGLE_CLIENT_SECRET", val(input, "GOOGLE_CLIENT_SECRET") !== "", "set", "is missing (Google sign-in is on)");
  }

  // Resolve the AI provider as it will resolve on Vercel (VERCEL is set there, so an unset TALLY_LLM does not assume a local Ollama).
  let provider: string | null = null;
  try {
    provider = llmConfig({ ...input, VERCEL: "1" }).provider;
    add("TALLY_LLM", true, `resolves to ${provider}`, "");
  } catch (e) {
    const m = e instanceof Error ? e.message : "";
    if (m.startsWith("OLLAMA_HEADERS")) add("OLLAMA_HEADERS", false, "", "is not a valid JSON object of up to 8 text headers");
    else if (m.startsWith("OLLAMA_BASE_URL")) add("OLLAMA_BASE_URL", false, "", "is not a valid https address (no username or password)");
    else if (m.includes("needs ANTHROPIC_API_KEY")) add("TALLY_LLM", false, "", "needs ANTHROPIC_API_KEY (or set TALLY_LLM=ollama)");
    else add("TALLY_LLM", false, "", 'must be "ollama", "anthropic" or "auto"');
  }
  if (provider === "ollama" || provider === "auto") {
    const base = val(input, "OLLAMA_BASE_URL");
    const b = base ? httpsPublic(base) : { ok: false, why: "is missing (Vercel cannot reach a local Ollama; use the tunnel address)" };
    add("OLLAMA_BASE_URL", b.ok, "https and not local", b.why);
    if (b.ok) {
      let names: string[] = [];
      try {
        names = Object.keys(llmConfig({ ...input, VERCEL: "1" }).ollama.headers).map((k) => k.toLowerCase());
      } catch {
        // already reported above
      }
      const has = names.includes("cf-access-client-id") && names.includes("cf-access-client-secret");
      add("OLLAMA_HEADERS", has, "has the Cloudflare Access headers", "must include CF-Access-Client-Id and CF-Access-Client-Secret (a tunnel without Access is open to anyone)");
    }
  }

  const app = val(input, "APP_URL");
  add("APP_URL", app !== "" && appUrlError(app, true) === null, "https://host, no path", app === "" ? "is missing" : "must be https://host with no path and no trailing slash");

  return out;
}

export function formatChecks(checks: Check[]): string {
  const width = Math.max(...checks.map((c) => c.name.length));
  const lines = checks.map((c) => `${c.warn ? "WARN" : c.ok ? "PASS" : "FAIL"}  ${c.name.padEnd(width)}  ${c.note}`);
  const bad = checks.filter((c) => !c.ok).length;
  lines.push("", bad ? `${bad} check(s) failed. Fix them before deploying.` : "All checks passed.");
  return lines.join("\n");
}
