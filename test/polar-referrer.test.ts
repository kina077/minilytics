import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { ingest } from '../src/worker/collect';

it('does not count polar.sh as a traffic source, but keeps the referrer', async () => {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const stmt = (sql: string, p: any[] = []): any => ({
    bind: (...b: any[]) => stmt(sql, b),
    first: async () => db.prepare(sql).get(...p) ?? null,
    exec: () => db.prepare(sql).run(...p),
  });
  const d1: any = { prepare: (sql: string) => stmt(sql), batch: async (l: any[]) => l.map((s) => s.exec()) };
  const geo = { country: null, region: null, city: null, lat: null, lon: null };
  const visit = async (sid: string, r: string, u = 'https://shipkit.dev/keys') => {
    await ingest(d1, { id: 'site1', domain: 'shipkit.dev' } as any, { w: 'site1', t: 'pageview', u, r, vid: 'v1', sid } as any, new URL(u), 'Mozilla/5.0', geo, 1);
    return { ...db.prepare('SELECT referrer, referrer_domain, source, channel FROM sessions WHERE id = ?').get(sid) };
  };

  const direct = { referrer_domain: null, source: 'Direct/None', channel: 'Direct' };
  expect(await visit('a', 'https://polar.sh/')).toEqual({ referrer: 'polar.sh/', ...direct });
  expect(await visit('b', 'https://buy.polar.sh/x')).toEqual({ referrer: 'buy.polar.sh/x', ...direct });
  expect(await visit('c', 'https://notpolar.sh/')).toMatchObject({ source: 'notpolar.sh', channel: 'Referral' });
  expect(await visit('d', 'https://polar.sh/', 'https://shipkit.dev/?utm_source=x')).toMatchObject({ source: 'X' });
});
