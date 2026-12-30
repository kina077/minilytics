import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { botBursts, flagBotBursts } from '../src/worker/bots';
import type { Site } from '../src/worker/env';
import { overview, realtime, sparklines } from '../src/worker/stats';

function schemaDb() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  return db;
}

function d1(db: DatabaseSync): D1Database {
  const stmt = (sql: string, params: any[] = []) => ({
    bind: (...p: any[]) => stmt(sql, p),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).all(...params)[0] ?? null,
    run: async () => ({ results: db.prepare(sql).all(...params) }),
    _all: () => ({ results: db.prepare(sql).all(...params) }),
  });
  return { prepare: (sql: string) => stmt(sql), batch: async (list: any[]) => list.map((s) => s._all()) } as unknown as D1Database;
}

const NOW = Date.UTC(2026, 10, 30, 21, 7);
const T = Date.UTC(2026, 10, 30, 20, 42);
let n = 0;
function visit(db: DatabaseSync, o: { page?: string; os?: string; duration?: number; at?: number; city?: string; country?: string; utm?: string; referrer?: string | null } = {}) {
  db.prepare(
    `INSERT INTO sessions (site_id, id, visitor_id, started_at, last_seen_at, duration, pageviews, entry_page, source, channel, browser, os, city, country, utm_source, referrer)
     VALUES ('site1', ?, ?, ?, ?, ?, 1, ?, 'Google', 'Organic Search', 'Chrome', ?, ?, ?, ?, ?)`,
  ).run(`s${++n}`, `v${n}`, o.at ?? T, o.at ?? T, o.duration ?? 0, o.page ?? '/aftermarket/dictionary-words', o.os ?? 'Linux', o.city ?? null, o.country ?? null, o.utm ?? null, o.referrer === undefined ? 'https://www.google.com/' : o.referrer);
}
const flagged = (db: DatabaseSync) => db.prepare('SELECT id FROM sessions WHERE bot = 1').all().length;

describe('flagBotBursts', () => {
  it('flags a burst of one-page 0 s visits and leaves real visits alone', async () => {
    const db = schemaDb();
    for (let i = 0; i < 12; i++) visit(db);
    visit(db, { duration: 40_000 }); // same page, but read it
    visit(db, { page: '/drops' });
    for (let i = 0; i < 9; i++) visit(db, { os: 'Windows' }); // 9 alike is under the bar
    await flagBotBursts(d1(db), NOW);
    expect(flagged(db)).toBe(12);
  });

  it('flags 5+ no-referrer visits from one city on different pages', async () => {
    const db = schemaDb();
    for (let i = 0; i < 5; i++) visit(db, { page: `/domain/n${i}.com`, city: 'Ashburn', referrer: null });
    for (let i = 0; i < 4; i++) visit(db, { page: `/domain/m${i}.com`, city: 'Boston', referrer: null }); // 4 is under the bar
    for (let i = 0; i < 6; i++) visit(db, { page: `/domain/g${i}.com`, city: 'Paris' }); // came from Google: people
    visit(db, { page: '/domain/x.com', city: 'Ashburn', referrer: null, duration: 30_000 }); // read the page
    await flagBotBursts(d1(db), NOW);
    expect(flagged(db)).toBe(5);
  });

  it('flags a slow fleet: 10+ alike over 3 h from 4+ countries, under 10 per slot', async () => {
    const db = schemaDb();
    const slow = (count: number, countries: string[], o: object) => {
      for (let i = 0; i < count; i++) visit(db, { at: T - i * 12 * 60_000, country: countries[i % countries.length], referrer: null, os: 'Windows', ...o });
    };
    slow(12, ['SG', 'BR', 'US', 'HK'], { page: '/login' });
    slow(12, ['US', 'DE', 'FR'], { page: '/' }); // 3 countries is under the bar
    slow(9, ['SG', 'BR', 'US', 'HK'], { page: '/drops' }); // 9 visits is under the bar
    slow(12, ['SG', 'BR', 'US', 'HK'], { page: '/sales', referrer: 'https://www.google.com/' }); // came from Google: people
    slow(12, ['SG', 'BR', 'US', 'HK'], { page: '/pricing', utm: 'newsletter' }); // came from an email: people
    visit(db, { page: '/login', os: 'Windows', country: 'DZ', referrer: null, duration: 20_000 }); // stayed
    await flagBotBursts(d1(db), NOW);
    expect(db.prepare('SELECT DISTINCT entry_page FROM sessions WHERE bot = 1').all()).toEqual([{ entry_page: '/login' }]);
    expect(flagged(db)).toBe(12);
  });

  it('lists flagged visits per slot, place and browser for the Suspected bots panel', async () => {
    const db = schemaDb();
    for (let i = 0; i < 5; i++) visit(db, { page: `/domain/n${i}.com`, city: 'Ashburn', referrer: null });
    visit(db, { duration: 40_000 });
    await flagBotBursts(d1(db), NOW);
    expect(await botBursts(d1(db), 'site1', 0, NOW)).toEqual([
      { at: Math.floor(T / 1_800_000) * 1_800_000, country: null, city: 'Ashburn', browser: 'Chrome', os: 'Linux', visits: 5, pages: 5, page: '/domain/n0.com' },
    ]);
  });

  it('waits 10 minutes before judging a visit, since its first ping may still come', async () => {
    const db = schemaDb();
    for (let i = 0; i < 12; i++) visit(db, { at: NOW - 60_000 });
    await flagBotBursts(d1(db), NOW);
    expect(flagged(db)).toBe(0);
  });

  it('Live hides new visits of a flagged fleet at once and keeps people', async () => {
    const db = schemaDb();
    const live = NOW - 60_000;
    const site = { id: 'site1', domain: 'example.com', timezone: 'UTC', currency: 'USD' } as Site;
    const fleet = { page: '/login', os: 'Windows', referrer: null };
    const feedRow = () => db.prepare(`INSERT INTO events (site_id, session_id, visitor_id, ts, type, path) VALUES ('site1', ?, ?, ?, 'pageview', '/')`).run(`s${n}`, `v${n}`, live);
    const add = (o: object) => { visit(db, { at: live, ...o }); feedRow(); return `v${n}`; };
    const seen = async () => {
      const r = await realtime(d1(db), site, NOW);
      expect(r.feed.map((f) => f.visitor_id).sort()).toEqual(r.visitors.map((v) => v.visitor_id).sort());
      expect((await sparklines(d1(db), ['site1', 'other'], '24h', NOW))[0].online).toBe(r.visitors.length);
      return r.visitors.map((v) => v.visitor_id).sort();
    };
    const bot = add(fleet);
    expect(await seen()).toEqual([bot]); // no fleet flagged yet
    for (let i = 0; i < 12; i++) visit(db, { ...fleet, country: ['SG', 'BR', 'US', 'HK'][i % 4] });
    await flagBotBursts(d1(db), NOW);
    const people = [
      add({ ...fleet, duration: 60_000 }), // stayed
      add({ ...fleet, page: '/drops' }),
      add({ ...fleet, os: 'Linux' }),
      add({ ...fleet, referrer: 'https://www.google.com/' }),
      add({ ...fleet, utm: 'newsletter' }),
    ];
    expect(await seen()).toEqual(people.sort());
    db.prepare(`UPDATE sessions SET goals = 1 WHERE visitor_id = ?`).run(bot); // signed in
    expect(await seen()).toEqual([...people, bot].sort());
  });

  it('keeps every websites-page query within the 100 parameters D1 allows', async () => {
    const real = d1(schemaDb());
    let most = 0;
    const db = { ...real, prepare: (sql: string) => { most = Math.max(most, sql.split('?').length - 1); return real.prepare(sql); } } as D1Database;
    const ids = Array.from({ length: 95 }, (_, i) => `site${i}`);
    expect(await sparklines(db, ids, '24h', NOW)).toHaveLength(95);
    expect(most).toBeLessThanOrEqual(100);
  });

  it('"Exclude bots" leaves flagged visits out of the numbers', async () => {
    const db = schemaDb();
    for (let i = 0; i < 12; i++) visit(db);
    visit(db, { duration: 40_000 });
    await flagBotBursts(d1(db), NOW);
    const site = { id: 'site1', domain: 'example.com', timezone: 'UTC', currency: 'USD' } as Site;
    const ctx = (filters: any) => ({ db: d1(db), site, range: { from: 0, to: NOW, granularity: 'day' as const }, filters, offset: 0 });
    expect((await overview(ctx({}) as any)).current.visitors).toBe(13);
    expect((await overview(ctx({ nobots: true }) as any)).current.visitors).toBe(1);
    // A payment with no linked visit still counts.
    db.prepare(`INSERT INTO payments (id, site_id, provider, ts, amount, currency, kind) VALUES ('p1', 'site1', 'stripe', ?, 900, 'USD', 'payment')`).run(T);
    expect((await overview(ctx({ nobots: true }) as any)).current.revenue).toBe(900);
  });
});
