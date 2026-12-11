// A D1 look-alike over bun:sqlite, loaded with the real schema.sql.
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';

export function fakeD1() {
  const raw = new Database(':memory:');
  raw.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const conv = (a) => a.map((v) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, conv(a)),
    first: async () => raw.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...args) }),
    // meta.changes like D1, so a conditional INSERT/UPDATE can be checked.
    run: async () => ({ success: true, meta: { changes: raw.prepare(sql).run(...args).changes } }),
  });
  return { raw, prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) };
}
