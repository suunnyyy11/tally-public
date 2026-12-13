import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { parseGmailMessage, googleGmailSource, GmailAuthError, GmailTransientError } from '@/lib/ingest/gmail';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

const payload = {
  id: 'abc123',
  payload: {
    mimeType: 'multipart/alternative',
    headers: [
      { name: 'From', value: 'HDFC Bank <alerts@hdfcbank.net>' },
      { name: 'Subject', value: 'Rs.450 debited' },
      { name: 'Date', value: 'Wed, 9 Dec 2026 20:00:00 +0000' },
    ],
    parts: [
      { mimeType: 'text/plain', body: { data: b64('Rs.450 spent at SWIGGY ₹') } },
      {
        mimeType: 'multipart/related',
        parts: [{ mimeType: 'text/html', body: { data: b64('<p>Rs.450 spent</p>') } }],
      },
    ],
  },
};

describe('parseGmailMessage', () => {
  it('extracts headers, IST date and decoded parts', () => {
    const r = parseGmailMessage(payload);
    expect(r.gmailId).toBe('abc123');
    expect(r.subject).toBe('Rs.450 debited');
    expect(r.from).toBe('HDFC Bank <alerts@hdfcbank.net>');
    expect(r.date).toBe('2026-12-10');
    expect(r.text).toBe('Rs.450 spent at SWIGGY ₹');
    expect(r.html).toBe('<p>Rs.450 spent</p>');
  });
  it('handles a single-part body', () => {
    const r = parseGmailMessage({
      id: 'z',
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Date', value: 'Wed, 9 Dec 2026 10:00:00 +0000' }],
        body: { data: b64('hi') },
      },
    });
    expect(r.text).toBe('hi');
    expect(r.html).toBeNull();
    expect(r.subject).toBe('');
  });
});

describe('parseGmailMessage date fallback', () => {
  const mk = (extra: object, headers: { name: string; value: string }[]) => ({
    id: 'd', ...extra, payload: { mimeType: 'text/plain', headers, body: { data: b64('x') } },
  });
  it('falls back to internalDate in IST', () => {
    // 2026-12-09T20:00:00Z = 2026-12-10 01:30 IST
    const ms = String(Date.UTC(2026, 11, 9, 20, 0, 0));
    expect(parseGmailMessage(mk({ internalDate: ms }, [])).date).toBe('2026-12-10');
    expect(parseGmailMessage(mk({ internalDate: ms }, [{ name: 'Date', value: 'garbage' }])).date).toBe('2026-12-10');
  });
  it('throws when no valid date exists', () => {
    expect(() => parseGmailMessage(mk({}, []))).toThrow();
    expect(() => parseGmailMessage(mk({ internalDate: 'nope' }, [{ name: 'Date', value: 'bad' }]))).toThrow();
  });
});

describe('googleGmailSource', () => {
  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = 'cid';
    process.env.GOOGLE_CLIENT_SECRET = 'sec';
  });
  afterEach(() => vi.unstubAllGlobals());

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('maps invalid_grant to GmailAuthError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'invalid_grant' }, 400)));
    await expect(googleGmailSource('rt').listIds('q')).rejects.toBeInstanceOf(GmailAuthError);
  });

  it('maps a 401 from the API to GmailAuthError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('oauth2') ? json({ access_token: 'tok' }) : json({}, 401),
      ),
    );
    await expect(googleGmailSource('rt').get('x')).rejects.toBeInstanceOf(GmailAuthError);
  });

  it('refreshes the token once on a 401 and retries', async () => {
    let tokens = 0;
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('oauth2')) return json({ access_token: `tok${++tokens}` });
      const auth = (init?.headers as Record<string, string>).authorization;
      return auth === 'Bearer tok1' ? json({}, 401) : json(payload);
    });
    vi.stubGlobal('fetch', f);
    const r = await googleGmailSource('rt').get('abc123');
    expect(r.subject).toBe('Rs.450 debited');
    expect(tokens).toBe(2);
  });

  it('throws GmailAuthError after a second 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.includes('oauth2') ? json({ access_token: 't' }) : json({}, 401)));
    await expect(googleGmailSource('rt').get('x')).rejects.toBeInstanceOf(GmailAuthError);
  });

  it('paginates list (500 per page) and caps at 5000 ids', async () => {
    let page = 0;
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('oauth2')) return json({ access_token: 'tok' });
        calls.push(url);
        page++;
        const messages = Array.from({ length: 100 }, (_, i) => ({ id: `m${page}-${i}` }));
        return json({ messages, nextPageToken: `p${page}` });
      }),
    );
    const ids = await googleGmailSource('rt').listIds('after:2026/09/11');
    expect(ids).toHaveLength(5000);
    expect(calls[0]).toContain('maxResults=500');
    expect(calls[0]).toContain('q=after%3A2026%2F09%2F11');
    expect(calls[1]).toContain('pageToken=p1');
  });

  it('gets a message with format=full', async () => {
    const f = vi.fn(async (url: string) =>
      url.includes('oauth2') ? json({ access_token: 'tok' }) : json({ ...payload }),
    );
    vi.stubGlobal('fetch', f);
    const r = await googleGmailSource('rt').get('abc123');
    expect(r.subject).toBe('Rs.450 debited');
    expect(f.mock.calls.some((c) => String(c[0]).includes('/messages/abc123?format=full'))).toBe(true);
  });

  it('maps token-endpoint failures, Gmail 429/5xx and network errors to GmailTransientError', async () => {
    const tok = (url: string) => url.includes('oauth2');
    const cases: Array<(url: string) => Promise<Response>> = [
      async (u) => (tok(u) ? json({ error: 'server_error' }, 500) : json({})),
      async (u) => (tok(u) ? json({ access_token: 't' }) : json({}, 503)),
      async (u) => (tok(u) ? json({ access_token: 't' }) : json({}, 429)),
      async () => { throw new TypeError('fetch failed'); },
    ];
    for (const c of cases) {
      vi.stubGlobal('fetch', vi.fn(c));
      await expect(googleGmailSource('rt').get('x')).rejects.toBeInstanceOf(GmailTransientError);
      await expect(googleGmailSource('rt').listIds('q')).rejects.toBeInstanceOf(GmailTransientError);
    }
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (u.includes('oauth2') ? json({ access_token: 't' }) : json({}, 503))));
    await expect(googleGmailSource('rt').get('x')).rejects.toMatchObject({ status: 503 });
  });
});
