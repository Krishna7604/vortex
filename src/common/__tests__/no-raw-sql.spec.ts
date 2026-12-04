// Project rule (2026-11-20): no hand-written SQL in code. Queries use Drizzle's
// query builder; schema uses Drizzle's column/index/FK builders. Generated
// migrations in drizzle/ are the only SQL in the repo.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOTS = ['src', '__tests__'];
const FORBIDDEN: { pattern: RegExp; why: string }[] = [
  { pattern: /\bsql`/, why: 'sql`` template' },
  { pattern: /\bsql\.(raw|join|empty|placeholder)\b/, why: 'sql.* helper' },
  { pattern: /import\s*\{[^}]*\bsql\b[^}]*\}\s*from\s*['"]drizzle-orm/, why: 'imports sql from drizzle-orm' },
  { pattern: /\b(db|tx|this\.db)\.execute\(/, why: 'db.execute() runs raw SQL' },
  { pattern: /\b(pool|client)\.query\(/, why: 'raw pg query' },
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
  });
}

describe('no raw SQL in code', () => {
  const self = relative(process.cwd(), new URL(import.meta.url).pathname);
  const sources = ROOTS.flatMap(files).filter((f) => f !== self);

  it('scans some files', () => expect(sources.length).toBeGreaterThan(10));

  it.each(FORBIDDEN)('no $why', ({ pattern }) => {
    const offenders = sources.filter((f) => pattern.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
