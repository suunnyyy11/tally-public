// Server-only: builds the extractor and recap writer for the configured provider. No Next.js imports, so the
// local runner scripts use it too.
import type { SupabaseClient } from "@supabase/supabase-js";
import { claudeExtractor, type Extractor } from "@/lib/ingest/extract";
import { claudeRecapWriter, logFallback, type RecapWriter } from "@/lib/recap/writer";
import { newAnthropic } from "./anthropic";
import { llmConfig, type LlmConfig } from "./config";
import {
  allUserIds, autoExtractor, autoRecapWriter, claudeBreaker, classifyClaudeError, dbPauseStore, notifyPause, type Breaker,
} from "./fallback";
import { ollamaExtractor, ollamaRecapWriter } from "./ollama";

const escalate = (e: unknown) => classifyClaudeError(e) !== null;

/** The shared breaker: pause stored in app_state; a credit/auth pause notifies every user once. */
export function dbBreaker(admin: SupabaseClient): Breaker {
  return claudeBreaker(dbPauseStore(admin), {
    onPause: async (p, variant) => {
      await notifyPause(admin, p, variant, await allUserIds(admin));
    },
  });
}

export function buildExtractor(admin: SupabaseClient, cfg: LlmConfig = llmConfig()): Extractor {
  if (cfg.provider === "anthropic") return claudeExtractor(newAnthropic("extract"));
  const local = ollamaExtractor(cfg.ollama);
  if (cfg.provider === "ollama") return local;
  return autoExtractor({ claude: claudeExtractor(newAnthropic("extract"), { escalate }), local, breaker: dbBreaker(admin) });
}

export function buildRecapWriter(admin: SupabaseClient, cfg: LlmConfig = llmConfig()): RecapWriter {
  if (cfg.provider === "anthropic") return claudeRecapWriter(newAnthropic("recap"));
  const local = ollamaRecapWriter(cfg.ollama);
  if (cfg.provider === "ollama") return local;
  return autoRecapWriter({ claude: claudeRecapWriter(newAnthropic("recap"), logFallback, { escalate }), local, breaker: dbBreaker(admin) });
}
