import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkProdEnv, formatChecks, type Check } from "../../scripts/lib/preflight";

const KEY32 = Buffer.alloc(32, 7).toString("base64");
const good: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key-value",
  SUPABASE_SERVICE_ROLE_KEY: "service-key-value",
  TALLY_TOKEN_KEY: KEY32,
  CRON_SECRET: "c".repeat(40),
  APP_URL: "https://tally.example.com",
  TALLY_LLM: "anthropic",
  ANTHROPIC_API_KEY: "sk-test",
};
const CF = JSON.stringify({ "CF-Access-Client-Id": "a", "CF-Access-Client-Secret": "b" });
const run = (over: Record<string, string | undefined> = {}) => {
  const env = { ...good, ...over };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  return checkProdEnv(env as Record<string, string>);
};
const failed = (cs: Check[]) => cs.filter((c) => !c.ok).map((c) => c.name);

describe("checkProdEnv", () => {
  it("passes a complete anthropic setup", () => expect(failed(run())).toEqual([]));

  it.each(["http://abc.supabase.co", "http://127.0.0.1:54321", "https://localhost:54321", "https://127.0.0.1", "nonsense", ""])(
    "rejects Supabase URL %j",
    (u) => expect(failed(run({ NEXT_PUBLIC_SUPABASE_URL: u }))).toContain("NEXT_PUBLIC_SUPABASE_URL"),
  );
  it("needs both keys and they must differ", () => {
    expect(failed(run({ NEXT_PUBLIC_SUPABASE_ANON_KEY: undefined }))).toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    expect(failed(run({ SUPABASE_SERVICE_ROLE_KEY: undefined }))).toContain("SUPABASE_SERVICE_ROLE_KEY");
    const same = failed(run({ SUPABASE_SERVICE_ROLE_KEY: good.NEXT_PUBLIC_SUPABASE_ANON_KEY }));
    expect(same).toContain("SUPABASE_SERVICE_ROLE_KEY");
  });
  it.each([
    ["missing", undefined],
    ["not base64", "!!!not-base64!!!"],
    ["16 bytes", Buffer.alloc(16, 1).toString("base64")],
    ["33 bytes", Buffer.alloc(33, 1).toString("base64")],
  ])("rejects TALLY_TOKEN_KEY (%s)", (_n, v) => expect(failed(run({ TALLY_TOKEN_KEY: v }))).toContain("TALLY_TOKEN_KEY"));
  it("CRON_SECRET needs at least 32 characters", () => {
    expect(failed(run({ CRON_SECRET: "c".repeat(31) }))).toContain("CRON_SECRET");
    expect(failed(run({ CRON_SECRET: "c".repeat(32) }))).not.toContain("CRON_SECRET");
    expect(failed(run({ CRON_SECRET: undefined }))).toContain("CRON_SECRET");
  });
  it("Google keys are needed only when Google sign-in is on", () => {
    expect(failed(run({ NEXT_PUBLIC_GOOGLE_SIGNIN: "false" }))).toEqual([]);
    const f = failed(run({ NEXT_PUBLIC_GOOGLE_SIGNIN: "true" }));
    expect(f).toEqual(expect.arrayContaining(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]));
    expect(failed(run({ NEXT_PUBLIC_GOOGLE_SIGNIN: "true", GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b" }))).toEqual([]);
  });
  it.each(["", "http://tally.example.com", "https://tally.example.com/", "https://tally.example.com/x", "http://localhost:3000"])(
    "rejects APP_URL %j",
    (u) => expect(failed(run({ APP_URL: u }))).toContain("APP_URL"),
  );

  describe("AI provider", () => {
    it("anthropic without a key fails", () => expect(failed(run({ ANTHROPIC_API_KEY: undefined }))).toContain("TALLY_LLM"));
    it("ollama needs an https, non-local OLLAMA_BASE_URL", () => {
      const base = { TALLY_LLM: "ollama", ANTHROPIC_API_KEY: undefined };
      expect(failed(run({ ...base }))).toContain("OLLAMA_BASE_URL");
      for (const u of ["http://127.0.0.1:11434", "https://localhost", "https://127.0.0.1:11434", "http://ollama.example.com", "https://[::1]"]) {
        expect(failed(run({ ...base, OLLAMA_BASE_URL: u }))).toContain("OLLAMA_BASE_URL");
      }
      expect(failed(run({ ...base, OLLAMA_BASE_URL: "https://ollama.example.com", OLLAMA_HEADERS: CF }))).toEqual([]);
    });
    it("auto checks Ollama too", () => {
      expect(failed(run({ TALLY_LLM: "auto" }))).toContain("OLLAMA_BASE_URL");
      expect(failed(run({ TALLY_LLM: "auto", OLLAMA_BASE_URL: "https://o.example.com", OLLAMA_HEADERS: CF }))).toEqual([]);
    });
    it("anthropic does not need Ollama", () => expect(failed(run({ TALLY_LLM: "anthropic" }))).toEqual([]));
    it("unset TALLY_LLM resolves as on Vercel (never needs a local Ollama when a key is set)", () => {
      expect(failed(run({ TALLY_LLM: undefined }))).toEqual([]);
    });
    it("a bad TALLY_LLM or bad OLLAMA_HEADERS fails", () => {
      expect(failed(run({ TALLY_LLM: "gpt" }))).toContain("TALLY_LLM");
      expect(failed(run({ TALLY_LLM: "auto", OLLAMA_BASE_URL: "https://o.example.com", OLLAMA_HEADERS: "[1]" }))).toContain("OLLAMA_HEADERS");
    });
  });

  it("never puts a value in the output", () => {
    const secrets = { ...good, CRON_SECRET: "SECRET-CRON-VALUE-0123456789-0123456789", SUPABASE_SERVICE_ROLE_KEY: "SECRET-SERVICE", OLLAMA_HEADERS: '{"A":"SECRET-HDR"}', OLLAMA_BASE_URL: "http://SECRET-HOST.example.com" };
    const out = formatChecks(checkProdEnv({ ...secrets, TALLY_LLM: "auto", NEXT_PUBLIC_SUPABASE_URL: "http://SECRET-URL" }));
    for (const s of ["SECRET-CRON", "SECRET-SERVICE", "SECRET-HDR", "SECRET-HOST", "SECRET-URL", KEY32, "sk-test"]) expect(out).not.toContain(s);
  });
});

describe("check-prod-env script", () => {
  const exec = (args: string[], env: Record<string, string | undefined>) =>
    spawnSync(process.execPath, ["--import", "tsx", "scripts/check-prod-env.ts", ...args], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000 });
  const dir = mkdtempSync(join(tmpdir(), "tally-pre-"));
  const file = (body: string) => {
    const p = join(dir, `e${Math.random().toString(36).slice(2)}.env`);
    writeFileSync(p, body);
    return p;
  };

  it("passes with a good env file, exit 0, names only", () => {
    const p = file(Object.entries(good).map(([k, v]) => `${k}=${v}`).join("\n"));
    const r = exec([p], {});
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("CRON_SECRET");
    expect(r.stdout).not.toContain(good.CRON_SECRET);
    expect(r.stdout).not.toContain(KEY32);
  }, 60_000);
  it("exits 1 when a check fails", () => {
    const p = file(Object.entries({ ...good, CRON_SECRET: "short" }).map(([k, v]) => `${k}=${v}`).join("\n"));
    const r = exec([p], {});
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/FAIL\s+CRON_SECRET/);
    expect(r.stdout).not.toContain("short");
  }, 60_000);
  it("uses process env when no file is given", () => {
    expect(exec([], good).status).toBe(0);
    expect(exec([], {}).status).toBe(1);
  }, 60_000);
  it("exits 1 for a missing file without echoing its content", () => {
    const r = exec([join(dir, "nope.env")], {});
    expect(r.status).toBe(1);
  }, 60_000);
  it("cleanup", () => rmSync(dir, { recursive: true, force: true }));
});

import { parseEnvFile } from "../../scripts/lib/envfile";

describe("parseEnvFile", () => {
  it("strips a UTF-8 BOM so the first name survives", () => {
    expect(parseEnvFile("\uFEFFAPP_URL=https://a.example.com\nB=2").APP_URL).toBe("https://a.example.com");
  });
  it("handles CRLF line endings", () => {
    const e = parseEnvFile("A=1\r\nB=two\r\n");
    expect(e.A).toBe("1");
    expect(e.B).toBe("two");
  });
  it("handles quoted values, inline comments and = inside a value", () => {
    const e = parseEnvFile(`A="hello world"\nB='x y'\nC=plain # a comment\nD=abc==\nE="a=b=c"`);
    expect(e).toMatchObject({ A: "hello world", B: "x y", C: "plain", D: "abc==", E: "a=b=c" });
  });
});

describe("preflight text and files", () => {
  it("maps AI config errors to fixed text with no host", () => {
    const cs = checkProdEnv({ ...good, TALLY_LLM: "auto", OLLAMA_BASE_URL: "http://secret-host.example.com:1234" });
    const out = formatChecks(cs);
    expect(failed(cs)).toContain("OLLAMA_BASE_URL");
    expect(out).not.toMatch(/secret-host|1234/);
  });
  it("refuses a UTF-16 env file with fixed text", () => {
    const d = mkdtempSync(join(tmpdir(), "tally-u16-"));
    const p = join(d, "e.env");
    writeFileSync(p, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("A=1", "utf16le")]));
    const r = spawnSync(process.execPath, ["--import", "tsx", "scripts/check-prod-env.ts", p], { encoding: "utf8", timeout: 60_000 });
    rmSync(d, { recursive: true, force: true });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain("save the file as UTF-8");
  }, 60_000);
});

describe("schedule-jobs --env", () => {
  it("reads the given file and does not fall back to .env.local", () => {
    const d = mkdtempSync(join(tmpdir(), "tally-sj-"));
    const p = join(d, "e.env");
    writeFileSync(p, "NEXT_PUBLIC_SUPABASE_URL=http://not-https.example.com\nSUPABASE_SERVICE_ROLE_KEY=k\nCRON_SECRET=" + "c".repeat(40) + "\nAPP_URL=https://tally.example.com\n");
    const run = (a: string[]) => spawnSync(process.execPath, ["--import", "tsx", "scripts/schedule-jobs.ts", ...a], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } as unknown as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000 });
    const r = run(["--prod", "--env", p]);
    const missing = run(["--prod", "--env", join(d, "nope.env")]);
    rmSync(d, { recursive: true, force: true });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/must be an https/);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/Could not read/);
  }, 60_000);
});

describe("review additions", () => {
  const tunnel = { TALLY_LLM: "auto", OLLAMA_BASE_URL: "https://o.example.com" };
  const hdr = (o: object) => JSON.stringify(o);
  it("a tunnelled Ollama needs both Cloudflare Access headers (case-insensitive)", () => {
    expect(failed(run(tunnel))).toContain("OLLAMA_HEADERS");
    expect(failed(run({ ...tunnel, OLLAMA_HEADERS: hdr({ "CF-Access-Client-Id": "a" }) }))).toContain("OLLAMA_HEADERS");
    expect(failed(run({ ...tunnel, OLLAMA_HEADERS: hdr({ "cf-access-client-id": "a", "CF-ACCESS-CLIENT-SECRET": "b" }) }))).toEqual([]);
  });
  it("the headers message names only the two headers", () => {
    const out = formatChecks(run({ ...tunnel, OLLAMA_HEADERS: hdr({ "X-Secret-Name": "SECRETVAL" }) }));
    expect(out).toContain("CF-Access-Client-Id");
    expect(out).toContain("CF-Access-Client-Secret");
    expect(out).not.toMatch(/X-Secret-Name|SECRETVAL/);
  });
  it("warns, without failing, when Google sign-in is not on", () => {
    const cs = run({ NEXT_PUBLIC_GOOGLE_SIGNIN: undefined });
    expect(cs.find((c) => c.name === "NEXT_PUBLIC_GOOGLE_SIGNIN")).toMatchObject({ ok: true, warn: true });
    expect(formatChecks(cs)).toMatch(/WARN\s+NEXT_PUBLIC_GOOGLE_SIGNIN/);
    expect(failed(cs)).toEqual([]);
  });
  it.each(["https://169.254.169.254", "https://100.64.0.1", "https://100.127.1.1", "https://[fc00::1]", "https://[fd12::1]"])("treats %s as non-public", (u) => {
    expect(failed(run({ NEXT_PUBLIC_SUPABASE_URL: u }))).toContain("NEXT_PUBLIC_SUPABASE_URL");
  });
  it("accepts base64url and unpadded TALLY_TOKEN_KEY", () => {
    const raw = Buffer.from(Array.from({ length: 32 }, (_, i) => 250 - i));
    for (const k of [raw.toString("base64"), raw.toString("base64url"), raw.toString("base64").replace(/=+$/, "")]) {
      expect(failed(run({ TALLY_TOKEN_KEY: k }))).not.toContain("TALLY_TOKEN_KEY");
    }
  });
});
