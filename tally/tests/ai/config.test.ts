import { describe, expect, it } from 'vitest';
import { llmConfig, cronMinUserMs } from '../../src/lib/ai/config';

describe('llmConfig: provider selection', () => {
  it('unset TALLY_LLM with a key -> auto when Ollama is plausibly present (not on Vercel)', () => {
    expect(llmConfig({ ANTHROPIC_API_KEY: 'k' }).provider).toBe('auto');
  });
  it('unset TALLY_LLM with a key on Vercel -> anthropic, unless OLLAMA_BASE_URL is set explicitly', () => {
    expect(llmConfig({ ANTHROPIC_API_KEY: 'k', VERCEL: '1' }).provider).toBe('anthropic');
    expect(llmConfig({ ANTHROPIC_API_KEY: 'k', VERCEL: '1', OLLAMA_BASE_URL: 'https://ollama.example.net' }).provider).toBe('auto');
    expect(cronMinUserMs(llmConfig({ ANTHROPIC_API_KEY: 'k', VERCEL: '1' }))).toBe(60_000);
  });
  it('unset TALLY_LLM without a key -> ollama', () => {
    expect(llmConfig({}).provider).toBe('ollama');
    expect(llmConfig({ ANTHROPIC_API_KEY: '  ' }).provider).toBe('ollama');
  });
  it('explicit values win', () => {
    expect(llmConfig({ TALLY_LLM: 'ollama', ANTHROPIC_API_KEY: 'k' }).provider).toBe('ollama');
    expect(llmConfig({ TALLY_LLM: 'anthropic', ANTHROPIC_API_KEY: 'k' }).provider).toBe('anthropic');
    expect(llmConfig({ TALLY_LLM: 'auto', ANTHROPIC_API_KEY: 'k' }).provider).toBe('auto');
    expect(llmConfig({ TALLY_LLM: ' Ollama ' }).provider).toBe('ollama');
  });
  it('anthropic or auto without a key is a config error', () => {
    expect(() => llmConfig({ TALLY_LLM: 'anthropic' })).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => llmConfig({ TALLY_LLM: 'auto' })).toThrow(/ANTHROPIC_API_KEY/);
  });
  it('an unknown value is a config error that does not echo the value', () => {
    expect(() => llmConfig({ TALLY_LLM: 'gpt-secretish' })).toThrow(/TALLY_LLM/);
    expect(() => llmConfig({ TALLY_LLM: 'gpt-secretish' })).not.toThrow(/secretish/);
  });
  it('ollama defaults: base URL and model', () => {
    const c = llmConfig({});
    expect(c.ollama).toEqual({ baseUrl: 'http://127.0.0.1:11434', model: 'gpt-oss:20b', headers: {} });
  });
  it('ollama overrides, trailing slash dropped', () => {
    const c = llmConfig({ OLLAMA_BASE_URL: 'https://192.168.1.5:11434/', TALLY_OLLAMA_MODEL: 'qwen3-coder:30b' });
    expect(c.ollama).toEqual({ baseUrl: 'https://192.168.1.5:11434', model: 'qwen3-coder:30b', headers: {} });
  });
  it('the base URL must be http(s)', () => {
    expect(() => llmConfig({ OLLAMA_BASE_URL: 'file:///etc/passwd' })).toThrow(/OLLAMA_BASE_URL/);
    expect(() => llmConfig({ OLLAMA_BASE_URL: 'not a url' })).toThrow(/OLLAMA_BASE_URL/);
    expect(llmConfig({ OLLAMA_BASE_URL: 'https://ollama.lan' }).ollama.baseUrl).toBe('https://ollama.lan');
  });
  it('rejects a base URL with a username or password, without echoing it', () => {
    expect(() => llmConfig({ OLLAMA_BASE_URL: 'http://user:hunter2@127.0.0.1:11434' })).toThrow(/OLLAMA_BASE_URL/);
    expect(() => llmConfig({ OLLAMA_BASE_URL: 'http://user:hunter2@127.0.0.1:11434' })).not.toThrow(/hunter2/);
    expect(() => llmConfig({ OLLAMA_BASE_URL: 'http://user@127.0.0.1:11434' })).toThrow(/OLLAMA_BASE_URL/);
    expect(() => llmConfig({ OLLAMA_BASE_URL: 'ftp://hunter2.lan' })).not.toThrow(/hunter2/);
  });
  it('budgets come from the provider', () => {
    expect(llmConfig({ TALLY_LLM: 'anthropic', ANTHROPIC_API_KEY: 'k' }).worstExtractMs).toBe(40_000);
    expect(llmConfig({}).worstExtractMs).toBe(120_000);
    expect(llmConfig({ ANTHROPIC_API_KEY: 'k' }).worstExtractMs).toBe(160_000);
    expect(cronMinUserMs(llmConfig({ TALLY_LLM: 'anthropic', ANTHROPIC_API_KEY: 'k' }))).toBe(60_000);
    expect(cronMinUserMs(llmConfig({}))).toBe(140_000);
  });
});

describe('llmConfig: OLLAMA_HEADERS and tunnel URL', () => {
  const H = (v: unknown) => ({ OLLAMA_HEADERS: typeof v === 'string' ? v : JSON.stringify(v) });
  it('parses a valid JSON object of headers', () => {
    expect(llmConfig(H({ 'CF-Access-Client-Id': 'abc.access', 'CF-Access-Client-Secret': 's3cret' })).ollama.headers)
      .toEqual({ 'CF-Access-Client-Id': 'abc.access', 'CF-Access-Client-Secret': 's3cret' });
  });
  it('unset or blank -> empty object', () => {
    expect(llmConfig({}).ollama.headers).toEqual({});
    expect(llmConfig({ OLLAMA_HEADERS: '  ' }).ollama.headers).toEqual({});
  });
  it.each([
    ['invalid JSON', 'not json hunter2'],
    ['an array', ['hunter2']],
    ['null', 'null'],
    ['a string', '"hunter2"'],
    ['a non-string value', { 'X-A': 5 }],
    ['more than 8 headers', Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`X-H${i}`, 'hunter2']))],
    ['a bad name (space)', { 'bad name': 'hunter2' }],
    ['a bad name (empty)', { '': 'hunter2' }],
    ['a name over 64 chars', { ['A'.repeat(65)]: 'hunter2' }],
    ['LF in a value', { 'X-A': 'hunter2\nX-B: y' }],
    ['CR in a value', { 'X-A': 'hunter2\rx' }],
    ['a non-ASCII value', { 'X-A': 'hunter2é' }],
    ['a control character in a value', { 'X-A': 'hunter2\u0000' }],
    ['a value over 512 chars', { 'X-A': 'hunter2' + 'v'.repeat(512) }],
  ])('rejects %s, naming only the variable', (_n, v) => {
    expect(() => llmConfig(H(v))).toThrow(/OLLAMA_HEADERS/);
    expect(() => llmConfig(H(v))).not.toThrow(/hunter2/);
  });
  it('accepts exactly 8 headers and a 512-char value', () => {
    const eight = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`X-H${i}`, 'v']));
    expect(Object.keys(llmConfig(H(eight)).ollama.headers)).toHaveLength(8);
    expect(llmConfig(H({ 'X-A': 'v'.repeat(512) })).ollama.headers['X-A']).toHaveLength(512);
  });
  it('a non-local http:// base URL is rejected, without echoing the host', () => {
    for (const u of ['http://ollama.hunter2.example.net', 'http://192.168.1.5:11434', 'http://10.0.0.2']) {
      expect(() => llmConfig({ OLLAMA_BASE_URL: u })).toThrow(/OLLAMA_BASE_URL.*https/);
      expect(() => llmConfig({ OLLAMA_BASE_URL: u })).not.toThrow(/hunter2|192\.168/);
    }
  });
  it('http:// is fine for localhost, 127.0.0.1 and ::1; https:// is fine anywhere', () => {
    for (const u of ['http://localhost:11434', 'http://127.0.0.1:11434', 'http://[::1]:11434', 'https://ollama.example.net'])
      expect(llmConfig({ OLLAMA_BASE_URL: u }).ollama.baseUrl).toBe(u);
  });
});
