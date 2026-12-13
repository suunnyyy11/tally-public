// Server-only: auto mode. Claude first; when Claude is out of credit, its key stopped working or it is down,
// the same call goes once to the local model, and a breaker skips Claude for a while.
import type { SupabaseClient } from '@supabase/supabase-js';
import { CLAUDE_EXTRACT_MODEL, type Extraction, type Extractor } from '@/lib/ingest/extract';
import { CLAUDE_RECAP_MODEL, type RecapWriter } from '@/lib/recap/writer';
import { classifyClaudeError, type PauseReason } from './claude-errors';

export { BILLING_WORDS, classifyClaudeError, type PauseReason } from './claude-errors';

/** `since`: start of this pause episode (kept while Claude never recovered). `at`: the latest trip. */
export type ClaudePause = { reason: PauseReason; since: string; until: string; at?: string };

/** credit/auth: 6 hours; outage: 10 minutes. After that Claude is tried again by itself. */
export const PAUSE_MS: Record<PauseReason, number> = { credit: 6 * 3600_000, auth: 6 * 3600_000, outage: 10 * 60_000 };

/** While paused for credit/auth with the local model down too, Claude is probed at most this often. */
export const PROBE_MS = 10 * 60_000;

/** Which notice a pause gets: "using your local AI" (local answered) or "email reading resumes when…" (it did not). */
export type NoticeVariant = 'local' | 'down';

export interface PauseStore {
  get(): Promise<ClaudePause | null>;
  /**
   * Atomically records a trip and returns the stored pause. The episode start (`since`) is kept when the stored
   * pause has the same non-outage reason (no recovery happened in between: a recovery deletes the row).
   */
  trip(reason: PauseReason, nowIso: string, untilIso: string): Promise<ClaudePause>;
  /** Deletes the pause only if it is still the episode that started at `since`. */
  clear(since: string): Promise<void>;
}

/** In-memory store for tests and scripts without a database. */
export function memoryPauseStore(): PauseStore & { value: ClaudePause | null } {
  const s = {
    value: null as ClaudePause | null,
    async get() { return s.value; },
    async trip(reason: PauseReason, nowIso: string, untilIso: string) {
      const keep = s.value !== null && s.value.reason === reason && reason !== 'outage';
      s.value = { reason, since: keep ? s.value!.since : nowIso, until: untilIso, at: nowIso };
      return s.value;
    },
    async clear(since: string) { if (s.value?.since === since) s.value = null; },
  };
  return s;
}

export const PAUSE_KEY = 'claude_paused_until';

function toPause(v: unknown): ClaudePause | null {
  const p = v as Partial<ClaudePause> | null;
  if (!p || typeof p.until !== 'string' || typeof p.since !== 'string') return null;
  if (p.reason !== 'credit' && p.reason !== 'auth' && p.reason !== 'outage') return null;
  return { reason: p.reason, since: p.since, until: p.until, ...(typeof p.at === 'string' ? { at: p.at } : {}) };
}

/**
 * The pause lives in public.app_state (service role only), so every server instance and script shares it.
 * `key` is for tests only (each test file its own row).
 */
export function dbPauseStore(admin: SupabaseClient, key = PAUSE_KEY): PauseStore {
  return {
    async get() {
      const { data, error } = await admin.from('app_state').select('value').eq('key', key).maybeSingle();
      if (error) throw error;
      return data ? toPause(data.value) : null;
    },
    async trip(reason, nowIso, untilIso) {
      const { data, error } = await admin.rpc('claude_pause_trip', { p_key: key, p_reason: reason, p_now: nowIso, p_until: untilIso });
      if (error) throw error;
      const p = toPause(data);
      if (!p) throw new Error('claude_pause_trip returned an unexpected value');
      return p;
    },
    async clear(since) {
      const { error } = await admin.from('app_state').delete().eq('key', key).eq('value->>since', since);
      if (error) throw error;
    },
  };
}

export interface Breaker {
  /** The pause in force now, or null when Claude may be called. */
  active(): Promise<ClaudePause | null>;
  /** Records a fallback-worthy failure; returns the pause now in force. */
  trip(reason: PauseReason): Promise<ClaudePause>;
  /** Claude answered: forget the stored pause, so the next credit failure is a new pause (and a new notice). */
  recovered(): Promise<void>;
  /** True when a credit/auth pause's last trip is at least PROBE_MS old (Claude may be tried once). */
  probeDue(p: ClaudePause): boolean;
  /** Sends the pause notice for this variant once (credit/auth only; never for an outage). */
  notify(p: ClaudePause, variant: NoticeVariant): Promise<void>;
}

export type BreakerOpts = {
  now?: () => Date;
  /** Sends a credit/auth pause notice; called at most once per pause episode and variant by this breaker. */
  onPause?: (p: ClaudePause, variant: NoticeVariant) => Promise<void>;
  log?: (msg: string, e?: unknown) => void;
};

export function claudeBreaker(store: PauseStore, opts: BreakerOpts = {}): Breaker {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? ((msg, e) => console.error(msg, e));
  /** The last record read or written (expired or not); null = none seen. */
  let seen: ClaudePause | null = null;
  const notified = new Set<string>();

  return {
    async active() {
      try {
        seen = await store.get();
      } catch (e) {
        // Cannot read the pause: try Claude (a dead key just falls back again).
        log('reading the Claude pause failed', e);
        seen = null;
        return null;
      }
      return seen && Date.parse(seen.until) > now().getTime() ? seen : null;
    },
    async trip(reason) {
      const at = now();
      const nowIso = at.toISOString();
      const untilIso = new Date(at.getTime() + PAUSE_MS[reason]).toISOString();
      try {
        seen = await store.trip(reason, nowIso, untilIso);
      } catch (e) {
        log('saving the Claude pause failed', e);
        const keep = seen !== null && seen.reason === reason && reason !== 'outage';
        seen = { reason, since: keep ? seen!.since : nowIso, until: untilIso, at: nowIso };
      }
      return seen;
    },
    async recovered() {
      if (!seen) return;
      const since = seen.since;
      seen = null;
      try {
        await store.clear(since);
      } catch (e) {
        log('clearing the Claude pause failed', e);
      }
    },
    probeDue(p) {
      if (p.reason === 'outage') return false;
      return now().getTime() - Date.parse(p.at ?? p.since) >= PROBE_MS;
    },
    async notify(p, variant) {
      if (p.reason === 'outage' || !opts.onPause) return;
      const key = `${p.since}:${variant}`;
      if (notified.has(key)) return;
      notified.add(key);
      try {
        await opts.onPause(p, variant);
      } catch (e) {
        log('the Claude pause notice failed', e);
      }
    },
  };
}

type AutoDeps<T> = { claude: T; local: T; breaker: Breaker };

/**
 * Claude first (its extractor must rethrow fallback-worthy errors: build it with `escalate`); on such a failure
 * the breaker trips and the same call goes once to the local model. If that throws too (Ollama down), the error
 * propagates: the transient path (email retried, sync point held, SMS queued). While Claude is paused for
 * credit/auth and the local model is down, Claude is probed at most every PROBE_MS, so a top-up resumes quickly.
 */
export function autoExtractor({ claude, local, breaker }: AutoDeps<Extractor>): Extractor {
  let last: string | null = null;
  const askClaude = async (email: Parameters<Extractor['extract']>[0], body: string, cats: string[]) => {
    const x = await claude.extract(email, body, cats);
    last = claude.lastModel?.() ?? CLAUDE_EXTRACT_MODEL;
    await breaker.recovered();
    return x;
  };
  return {
    lastModel: () => last,
    async extract(email, body, categoryNames): Promise<Extraction | null> {
      last = null;
      let pause = await breaker.active();
      let justTripped = false;
      if (!pause) {
        try {
          return await askClaude(email, body, categoryNames);
        } catch (e) {
          const reason = classifyClaudeError(e);
          if (!reason) throw e;
          pause = await breaker.trip(reason);
          justTripped = true;
        }
      }
      try {
        const x = await local.extract(email, body, categoryNames);
        last = local.lastModel?.() ?? null;
        await breaker.notify(pause, 'local');
        return x;
      } catch (localErr) {
        if (pause.reason !== 'outage') {
          await breaker.notify(pause, 'down');
          if (!justTripped && breaker.probeDue(pause)) {
            try {
              return await askClaude(email, body, categoryNames);
            } catch (e) {
              const reason = classifyClaudeError(e);
              if (!reason) throw e;
              await breaker.trip(reason);
            }
          }
        }
        throw localErr;
      }
    },
  };
}

/**
 * Same for recaps. The Claude writer must be built with `escalate`; the local writer never throws (it falls back
 * to the template, with lastModel null, which counts as "local did not answer" for the notice).
 */
export function autoRecapWriter({ claude, local, breaker }: AutoDeps<RecapWriter>): RecapWriter {
  let last: string | null = null;
  return {
    lastModel: () => last,
    async write(data, today) {
      last = null;
      let pause = await breaker.active();
      if (!pause) {
        try {
          const text = await claude.write(data, today);
          last = claude.lastModel ? claude.lastModel() : CLAUDE_RECAP_MODEL;
          await breaker.recovered();
          return text;
        } catch (e) {
          const reason = classifyClaudeError(e);
          if (!reason) throw e;
          pause = await breaker.trip(reason);
        }
      }
      const text = await local.write(data, today);
      last = local.lastModel?.() ?? null;
      if (last !== null) await breaker.notify(pause, 'local');
      return text;
    },
  };
}

export const PAUSE_NOTICE: Record<'credit' | 'auth', Record<NoticeVariant, { title: string; body: string }>> = {
  credit: {
    local: { title: 'Using your local AI', body: 'Claude credits ran out — using your local AI for now. Add credits and Tally switches back by itself.' },
    down: { title: 'Email reading paused', body: 'Claude credits ran out — email reading resumes when you add credits.' },
  },
  auth: {
    local: { title: 'Using your local AI', body: 'Your Claude key stopped working — using your local AI for now.' },
    down: { title: 'Email reading paused', body: 'Your Claude key stopped working — email reading resumes when you update it.' },
  },
};

/** One notice per user per pause and variant (dedupe key = pause start + variant). Exempt from the daily limit. */
export async function notifyPause(admin: SupabaseClient, p: ClaudePause, variant: NoticeVariant, userIds: string[]): Promise<number> {
  if (p.reason === 'outage' || userIds.length === 0) return 0;
  const n = PAUSE_NOTICE[p.reason][variant];
  const rows = userIds.map((user_id) => ({
    user_id, kind: 'ai', title: n.title, body: n.body, href: '/settings', dedupe_key: `ai:claude-paused:${p.since}:${variant}`, notify_day: null,
  }));
  const { data, error } = await admin.from('notifications').upsert(rows, { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true }).select('id');
  if (error) throw error;
  return data?.length ?? 0;
}

/** Every user of this install (it is one person's, or a household's): the pause affects them all. */
export async function allUserIds(admin: SupabaseClient): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    ids.push(...data.users.map((u) => u.id));
    if (data.users.length < 1000) break;
  }
  return ids;
}
