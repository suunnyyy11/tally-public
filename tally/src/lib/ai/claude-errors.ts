// Leaf module (imports only the SDK): how Claude API failures are classed. Used by the Claude extractor and auto mode.
import Anthropic from '@anthropic-ai/sdk';

export type PauseReason = 'credit' | 'auth' | 'outage';

export const BILLING_WORDS = /credit balance|billing|payment|purchase credits|plans & billing/i;

/**
 * credit: out of credit / billing (400 or 403 mentioning credit balance or billing, 402).
 * auth: the key or account cannot use the model (401; a 403 that is not billing; 404 model not available).
 * outage: 429, 408, 5xx, 529, timeout, connection error (after the SDK's own retry).
 * null: everything else (refusals, a 400 about the request, 422, parse failures, our own bugs).
 */
export function classifyClaudeError(e: unknown): PauseReason | null {
  if (e instanceof Anthropic.APIConnectionError) return 'outage'; // includes APIConnectionTimeoutError
  if (!(e instanceof Anthropic.APIError)) return null;
  const status = e.status;
  const text = `${e.message} ${JSON.stringify(e.error ?? '')}`;
  if (status === 402) return 'credit';
  if ((status === 400 || status === 403) && BILLING_WORDS.test(text)) return 'credit';
  if (status === 401 || status === 403 || status === 404) return 'auth';
  if (status === 429 || status === 408 || (status !== undefined && status >= 500)) return 'outage';
  return null;
}
