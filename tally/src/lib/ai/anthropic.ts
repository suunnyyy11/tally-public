// Server-only: the one place Anthropic clients are built (re-exported from ingest/runtime.ts).
import Anthropic from "@anthropic-ai/sdk";

const CLIENT_OPTS = {
  recap: { timeout: 15_000, maxRetries: 1 },
  extract: { timeout: 20_000, maxRetries: 1 },
} as const;

/** The one place Anthropic clients are built, so every call has a timeout and at most one retry. */
export function newAnthropic(kind: keyof typeof CLIENT_OPTS, Ctor: typeof Anthropic = Anthropic): Anthropic {
  return new Ctor({ ...CLIENT_OPTS[kind] });
}
