import { describe, expect, it } from "vitest";
import { aiDescription, HOSTING_COPY, READS_COPY, RECAP_COPY, STORES_COPY } from "@/lib/privacy-copy";
import { llmConfig } from "@/lib/ai/config";

const cfg = (env: Record<string, string | undefined>) => llmConfig(env);

describe("privacy page: AI wording comes from the configured provider", () => {
  it("claude only: names Anthropic, says text is sent only to be read, quotes the API terms note", () => {
    const t = aiDescription(cfg({ TALLY_LLM: "anthropic", ANTHROPIC_API_KEY: "k" }));
    expect(t).toMatch(/Claude/);
    expect(t).toMatch(/Anthropic/);
    expect(t).toMatch(/only to read it/);
    expect(t).toContain("Anthropic's API terms say they don't train on it by default");
  });

  it("local only: says it is run by the organiser and makes no claim about Anthropic", () => {
    const t = aiDescription(cfg({ TALLY_LLM: "ollama" }));
    expect(t).toMatch(/person who runs Tally/);
    expect(t).toMatch(/only to read it/);
    expect(t).not.toMatch(/Anthropic|Claude/);
  });

  it("auto: says Claude first and the organiser's own AI as backup", () => {
    const t = aiDescription(cfg({ TALLY_LLM: "auto", ANTHROPIC_API_KEY: "k" }));
    expect(t).toMatch(/Claude/);
    expect(t).toMatch(/backup/);
    expect(t).toContain("don't train on it by default");
  });

  it("never promises that no provider keeps or trains on the text", () => {
    for (const env of <Record<string, string>[]>[{ TALLY_LLM: "ollama" }, { TALLY_LLM: "anthropic", ANTHROPIC_API_KEY: "k" }, { TALLY_LLM: "auto", ANTHROPIC_API_KEY: "k" }]) {
      const t = aiDescription(cfg(env));
      expect(t).not.toMatch(/never (keep|train)|neither is allowed|not allowed to keep/i);
    }
  });

  it("does not leak the key or the base URL", () => {
    const t = aiDescription(cfg({ TALLY_LLM: "auto", ANTHROPIC_API_KEY: "sk-secret-123", OLLAMA_BASE_URL: "https://llm.example.com" }));
    expect(t).not.toMatch(/sk-secret|llm\.example/);
  });

  it("a missing config falls back to a plain sentence without claims", () => {
    const t = aiDescription(null);
    expect(t).toMatch(/AI/);
    expect(t).not.toMatch(/Anthropic|Claude/);
  });
});

describe("privacy page: what Tally reads, stores and sends", () => {
  it("says it searches for bank, shopping, bill and subscription mail and reads then skips stray matches", () => {
    expect(READS_COPY.join(" ")).toContain(
      "Tally searches your mail for bank, shopping, bill and subscription messages. A few other messages can match that search; Tally reads those too, then skips them.",
    );
  });
  it("no longer claims money emails only or that it does not look at other mail", () => {
    const all = [...READS_COPY, ...STORES_COPY].join(" ");
    expect(all).not.toMatch(/money emails only|does not look at other mail/i);
  });
  it("keeps read-only and never sends email", () => {
    const all = READS_COPY.join(" ");
    expect(all).toMatch(/read-only/);
    expect(all).toMatch(/never sends/i);
  });
  it("stores the sender and subject of every email looked at, including skipped ones", () => {
    expect(STORES_COPY).toContain("The sender and subject line of each email it looked at, including ones it skipped.");
  });
  it("says spending summaries go to the same AI for the recaps", () => {
    expect(RECAP_COPY).toMatch(/totals, categories, subscription names and amounts/);
    expect(RECAP_COPY).toMatch(/same AI/);
    expect(RECAP_COPY).toMatch(/weekly and monthly recap/);
  });
});

describe("privacy page: hosting and tunnel", () => {
  it("says where data is stored and the app runs", () => {
    expect(HOSTING_COPY).toBe("Your data is stored with Supabase (Mumbai, India) and the app runs on Vercel.");
  });
  it("mentions the tunnel only when the Ollama address is not local", () => {
    const tun = "It reaches that computer through an encrypted Cloudflare tunnel.";
    expect(aiDescription(cfg({ TALLY_LLM: "ollama", OLLAMA_BASE_URL: "https://ollama.example.com" }))).toContain(tun);
    expect(aiDescription(cfg({ TALLY_LLM: "auto", ANTHROPIC_API_KEY: "k", OLLAMA_BASE_URL: "https://ollama.example.com" }))).toContain(tun);
    expect(aiDescription(cfg({ TALLY_LLM: "ollama" }))).not.toContain("Cloudflare");
    expect(aiDescription(cfg({ TALLY_LLM: "anthropic", ANTHROPIC_API_KEY: "k", OLLAMA_BASE_URL: "https://ollama.example.com" }))).not.toContain("Cloudflare");
  });
});
