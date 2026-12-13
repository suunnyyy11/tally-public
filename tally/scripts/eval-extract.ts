/**
 * Runs the configured extractor (TALLY_LLM: Claude Haiku, the local Ollama model, or auto) over the fixture
 * emails and prints how well it matches. Claude costs a few cents and needs ANTHROPIC_API_KEY; the local model
 * is free. Run with: npm run eval:extract   (or TALLY_LLM=ollama npm run eval:extract)
 */
import { newAnthropic } from "../src/lib/ai/anthropic";
import { llmConfig } from "../src/lib/ai/config";
import { autoExtractor, claudeBreaker, classifyClaudeError, memoryPauseStore } from "../src/lib/ai/fallback";
import { ollamaExtractor } from "../src/lib/ai/ollama";
import { cleanBody } from "../src/lib/ingest/clean";
import { CLAUDE_EXTRACT_MODEL, claudeExtractor, scoreExtraction, type Extractor } from "../src/lib/ingest/extract";
import { loadFixtures } from "../tests/fixtures/emails";

try {
  process.loadEnvFile(".env.local");
} catch {
  // .env.local is optional; the key may come from the shell
}

let cfg: ReturnType<typeof llmConfig>;
try {
  cfg = llmConfig();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}

function buildEvalExtractor(): { extractor: Extractor; label: string } {
  if (cfg.provider === "anthropic") return { extractor: claudeExtractor(newAnthropic("extract")), label: `anthropic (${CLAUDE_EXTRACT_MODEL})` };
  const local = ollamaExtractor(cfg.ollama);
  if (cfg.provider === "ollama") return { extractor: local, label: `ollama (${cfg.ollama.model} at ${cfg.ollama.baseUrl})` };
  // The breaker lives in memory here: an eval run never touches the database.
  const claude = claudeExtractor(newAnthropic("extract"), { escalate: (e) => classifyClaudeError(e) !== null });
  return {
    extractor: autoExtractor({ claude, local, breaker: claudeBreaker(memoryPauseStore()) }),
    label: `auto (${CLAUDE_EXTRACT_MODEL}, local backup ${cfg.ollama.model})`,
  };
}

const CATEGORIES = ["Food delivery", "Groceries", "Transport", "Shopping", "Going out", "Bills", "Subscriptions", "People", "Other", "Income"];

async function main() {
  const { extractor, label } = buildEvalExtractor();
  console.log(`Provider: ${label}
`);
  const totals = { kind: 0, amount: 0, merchant: 0, category: 0, order_ref: 0 };
  const fixtures = loadFixtures();
  for (const { raw, expected } of fixtures) {
    let actual = null;
    try {
      actual = await extractor.extract(raw, cleanBody(raw), CATEGORIES);
    } catch (e) {
      console.log(`${raw.gmailId}  ERROR ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const s = scoreExtraction(expected, actual);
    for (const k of Object.keys(totals) as (keyof typeof totals)[]) if (s[k]) totals[k]++;
    const mark = (b: boolean) => (b ? "ok" : "XX");
    const by = cfg.provider === "auto" ? `  [${extractor.lastModel?.() ?? "?"}]` : "";
    console.log(
      `${raw.gmailId}${by}  kind ${mark(s.kind)}  amount ${mark(s.amount)}  merchant ${mark(s.merchant)}  category ${mark(s.category)}  order_ref ${mark(s.order_ref)}  ${raw.subject.slice(0, 40)}`,
    );
  }
  const n = fixtures.length;
  console.log(`\nTotal over ${n} emails: kind ${totals.kind}/${n}, amount ${totals.amount}/${n}, merchant ${totals.merchant}/${n}, category ${totals.category}/${n}, order_ref ${totals.order_ref}/${n}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
