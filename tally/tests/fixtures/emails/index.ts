import fs from 'node:fs';
import path from 'node:path';
import type { Extraction, RawEmail } from '@/lib/ingest/types';

export type Fixture = { raw: RawEmail; expected: Extraction };

/** All fixture emails with their expected extraction, sorted by email date. */
export function loadFixtures(): Fixture[] {
  const dir = __dirname_();
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Fixture)
    .sort((a, b) => a.raw.date.localeCompare(b.raw.date) || a.raw.gmailId.localeCompare(b.raw.gmailId));
}

function __dirname_(): string {
  return path.join(process.cwd(), 'tests', 'fixtures', 'emails');
}
