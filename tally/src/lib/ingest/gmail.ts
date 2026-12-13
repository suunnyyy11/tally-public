import { toISTDate } from '@/lib/money/dates';
import type { RawEmail } from './types';

export class GmailAuthError extends Error {
  constructor(message = 'Gmail access expired') {
    super(message);
    this.name = 'GmailAuthError';
  }
}

/** Temporary Gmail/Google failure (429, 5xx, network, token endpoint outage): retry later, never a verdict on an email. */
export class GmailTransientError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = 'GmailTransientError';
  }
}

/** Google rejected our OAuth client itself (invalid_client, other 4xx): a configuration problem, not the user's access. */
export class GmailConfigError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = 'GmailConfigError';
  }
}

export interface GmailSource {
  listIds(query: string): Promise<string[]>;
  get(id: string): Promise<RawEmail>;
}

type Part = {
  mimeType?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: Part[];
};

/** A 403 is not always about scope: Google also uses it for rate and quota limits. */
async function classify403(res: Response): Promise<Error> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: { status?: string; errors?: { reason?: string }[] };
  };
  const reasons = [body.error?.errors?.[0]?.reason, body.error?.status].filter((r): r is string => !!r);
  if (reasons.some((r) => /^(insufficientPermissions|PERMISSION_DENIED|ACCESS_TOKEN_SCOPE_INSUFFICIENT)$/.test(r))) {
    return new GmailAuthError('Gmail permission missing');
  }
  if (reasons.some((r) => /rate|quota/i.test(r))) {
    return new GmailTransientError('Gmail rate limit or quota (403)', 403);
  }
  return new Error('Gmail request failed (403)');
}

function decode(data: string): string {
  return Buffer.from(data, 'base64url').toString('utf8');
}

function findPart(part: Part, mime: string): string | null {
  if (part.mimeType === mime && part.body?.data) return decode(part.body.data);
  for (const p of part.parts ?? []) {
    const found = findPart(p, mime);
    if (found !== null) return found;
  }
  return null;
}

export function parseGmailMessage(json: unknown): RawEmail {
  const msg = json as { id?: string; internalDate?: string; payload?: Part };
  const payload = msg.payload ?? {};
  const header = (name: string) =>
    payload.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
  let parsed = new Date(header('Date'));
  if (!header('Date') || Number.isNaN(parsed.getTime())) {
    const ms = Number(msg.internalDate);
    parsed = new Date(msg.internalDate && Number.isFinite(ms) ? ms : NaN);
  }
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Gmail message ${msg.id ?? '?'} has no valid date`);
  }
  const date = toISTDate(parsed);
  const internalMs = Number(msg.internalDate);
  const internalDate = msg.internalDate && Number.isFinite(internalMs) ? toISTDate(new Date(internalMs)) : undefined;
  return {
    gmailId: msg.id ?? '',
    from: header('From'),
    subject: header('Subject'),
    date,
    ...(internalDate ? { internalDate } : {}),
    text: findPart(payload, 'text/plain') ?? '',
    html: findPart(payload, 'text/html'),
  };
}

const API = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
/** A first sync covers last month and this one (an older-month read up to 13); 5000 ids is far more than a mailbox's money emails in that time. */
export const MAX_LIST_IDS = 5000;
const MAX_IDS = MAX_LIST_IDS;

async function transientFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (e) {
    throw new GmailTransientError(`Gmail network error: ${(e as Error).message}`);
  }
}

export function googleGmailSource(refreshToken: string): GmailSource {
  let accessToken: string | null = null;

  async function token(force = false): Promise<string> {
    if (accessToken && !force) return accessToken;
    const res = await transientFetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: process.env.GOOGLE_CLIENT_ID ?? '',
        client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '',
      }).toString(),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
    // Only invalid_grant means the user's grant is gone (revoked, expired). invalid_client and other 4xx are
    // our configuration: never mark users expired for those.
    if (body.error === 'invalid_grant') throw new GmailAuthError();
    if (res.status >= 400 && res.status < 500 && res.status !== 429) {
      throw new GmailConfigError(`Google token request rejected (${res.status}${body.error ? ` ${body.error}` : ''})`, res.status);
    }
    if (!res.ok || !body.access_token) throw new GmailTransientError(`Google token request failed (${res.status})`, res.status);
    accessToken = body.access_token;
    return accessToken;
  }

  async function api(url: string): Promise<unknown> {
    let res = await transientFetch(url, { headers: { authorization: `Bearer ${await token()}` } });
    if (res.status === 401) {
      res = await transientFetch(url, { headers: { authorization: `Bearer ${await token(true)}` } });
      if (res.status === 401) throw new GmailAuthError();
    }
    if (res.status === 403) throw await classify403(res);
    if (res.status === 429 || res.status >= 500) throw new GmailTransientError(`Gmail request failed (${res.status})`, res.status);
    if (!res.ok) throw new Error(`Gmail request failed (${res.status})`);
    return res.json();
  }

  return {
    async listIds(query) {
      const ids: string[] = [];
      let pageToken: string | undefined;
      do {
        const params = new URLSearchParams({ q: query, maxResults: '500' });
        if (pageToken) params.set('pageToken', pageToken);
        const data = (await api(`${API}?${params.toString()}`)) as {
          messages?: { id: string }[];
          nextPageToken?: string;
        };
        for (const m of data.messages ?? []) ids.push(m.id);
        pageToken = data.nextPageToken;
      } while (pageToken && ids.length < MAX_IDS);
      return ids.slice(0, MAX_IDS);
    },
    async get(id) {
      return parseGmailMessage(await api(`${API}/${encodeURIComponent(id)}?format=full`));
    },
  };
}
