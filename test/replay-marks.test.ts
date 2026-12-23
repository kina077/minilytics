import { describe, expect, it } from 'vitest';
import { squeezeHidden } from '../src/replay/clean';
import { addMarks, typingMarks } from '../src/replay/marks';

const ev = (t: number, type = 3, data: any = { source: 1 }) => ({ type, timestamp: t, data });
const added = (events: any[]) => events.filter((e) => e.type === 8).map((e) => [e.timestamp, e.data.text]);

describe('typing marks', () => {
  it('marks each burst of typing in the focused field, not values the page set', () => {
    const focus = (t: number, id: number) => ev(t, 3, { source: 2, type: 5, id });
    const input = (t: number, id: number, text: string) => ev(t, 3, { source: 5, id, text, isChecked: false });
    const events = [
      input(0, 9, '***'), // filled in by the page
      focus(1000, 7),
      input(2000, 7, '*'),
      input(6000, 7, '**'), // same burst
      input(20_000, 7, '***'),
      input(21_000, 7, ''), // cleared
      input(40_000, 7, 'on'), // checkbox
    ];
    expect(typingMarks(events).map((m) => m.ts)).toEqual([2000, 20_000]);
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
