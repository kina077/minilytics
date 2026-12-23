import { describe, expect, it } from 'vitest';
import { squeezeHidden } from '../src/replay/clean';
import { addMarks, clockSkew, typingMarks } from '../src/replay/marks';

const ev = (t: number, type = 3, data: any = { source: 1 }) => ({ type, timestamp: t, data });
const added = (events: any[]) => events.filter((e) => e.type === 8).map((e) => [e.timestamp, e.data.text]);

describe('typing marks', () => {
  const focus = (t: number, id: number) => ev(t, 3, { source: 2, type: 5, id });
  const input = (t: number, id: number, text: string, userTriggered?: boolean) => ev(t, 3, { source: 5, id, text, isChecked: false, userTriggered });
  const at = (events: any[]) => typingMarks(events).map((m) => m.ts);

  it('marks fields the visitor filled in, joining quick ones, not values the page set', () => {
    expect(at([input(0, 9, '***', false), input(2000, 7, '***', true), input(6000, 8, '**', true), input(20_000, 7, '***', true)])).toEqual([2000, 20_000]);
    expect(at([focus(0, 7), input(1000, 7, '***', false)])).toEqual([1000]); // reformatted by the page while typing
    expect(at([input(0, 7, '', true), input(1000, 7, 'on', true)])).toEqual([]); // cleared, checkbox
  });
  it('older recordings: only the focused field counts, and a new page forgets the focus', () => {
    expect(at([input(0, 7, '***'), focus(1000, 7), input(2000, 7, '***'), ev(3000, 2, {}), input(9000, 7, '***')])).toEqual([2000]);
  });
});

describe('clock skew', () => {
  it('lines up on the first full page, not on what came before it while a slow page loaded', () => {
    expect(clockSkew([ev(1000, 0, {}), ev(7000, 2, {})], 500)).toBe(6500);
  });
});

describe('timeline marks', () => {
  it('adds a labelled marker at its time and joins close ones', () => {
    const events = [ev(1000), ev(101_000)];
    const goal = (ts: number, label: string) => ({ ts, icon: '🎯', label });
    const out = addMarks(events, [1000, 101_000], [goal(62_000, 'signed in'), goal(80_000, 'search'), { ts: 62_500, icon: '💳', label: 'Paid $49' }], 0.1);
    expect(added(out)).toEqual([[62_000, '🎯 1:01 signed in\n💳 1:01 Paid $49'], [80_000, '🎯 1:19 search']]);
    expect(out.map((e) => e.timestamp)).toEqual([1000, 62_000, 80_000, 101_000]);
  });
  it('keeps a mark from time away inside the squeezed gap, and marks outside the recording at its ends', () => {
    const raw = [ev(1000), ev(10_000, 5, { tag: 'ml-leave' }), ev(310_000), ev(320_000)];
    const times = raw.map((e) => e.timestamp);
    const events = raw.map(squeezeHidden());
    const mark = (ts: number, icon: string) => ({ ts, icon, label: 'x' });
    const at = added(addMarks(events, times, [mark(200_000, '💳'), mark(315_000, '🎯'), mark(0, 'a'), mark(999_000, 'b')], 0.01)).map((m) => m[0]);
    expect(at).toEqual([1000, 11_000, 16_000, 21_000]);
  });
});
