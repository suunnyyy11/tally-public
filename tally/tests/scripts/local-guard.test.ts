import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { localSupabaseError } from '../../scripts/lib/local';

describe('localSupabaseError', () => {
  it('allows 127.0.0.1 and localhost', () => {
    expect(localSupabaseError('http://127.0.0.1:54321', 'key')).toBeNull();
    expect(localSupabaseError('http://localhost:54321', 'key')).toBeNull();
  });
  it('refuses a hosted or malformed URL', () => {
    expect(localSupabaseError('https://abcd.supabase.co', 'key')).toMatch(/Refusing to run/);
    expect(localSupabaseError('', 'key')).toMatch(/Refusing to run/);
    expect(localSupabaseError('http://127.0.0.1.evil.com', 'key')).toMatch(/Refusing to run/);
  });
  it('refuses a missing service key', () => {
    expect(localSupabaseError('http://127.0.0.1:54321', '')).toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
  });
});

describe.each(['sync-now.ts', 'daily-now.ts'])('%s', (script) => {
  it('refuses a non-local Supabase URL before touching anything', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', `scripts/${script}`], {
      env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'https://abcd.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'x' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Refusing to run/);
  }, 60_000);
});
