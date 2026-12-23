import type { Ev } from './clean';

/** `ts` is on the visitor's clock, like the recording's own events. */
export type Mark = { ts: number; icon: string; label: string };

const TYPING_GAP = 5_000;

/** How far the visitor's clock is ahead of ours: the first full page is sent the moment it is taken.
 *  shortcut: if that first part was lost, marks land late; store its arrival time if that shows up. */
export const clockSkew = (events: Ev[], startedAt: number) => (events.find((e) => e.type === 2) ?? events[0]).timestamp - startedAt;

/** One mark per run of fields the visitor filled in (typed or chose). rrweb reports a field when it is left, so the mark
 *  sits at the end of the typing. The value is masked to `*`; a value the page set itself does not count. */
export function typingMarks(events: Ev[]): Mark[] {
  const out: Mark[] = [];
  let focused = -1; // older recordings have no userTriggered, and a field the page reformats while typing says false
  let last = -Infinity;
  for (const { type, data, timestamp } of events) {
    if (type === 2) focused = -1; // a new page numbers its fields afresh
    if (type !== 3) continue;
    if (data.source === 2 && data.type === 5) focused = data.id;
    if (data.source !== 5 || !(data.userTriggered || data.id === focused) || !/^\*+$/.test(data.text)) continue;
    if (timestamp - last > TYPING_GAP) out.push({ ts: timestamp, icon: '⌨️', label: 'filled in a field' });
    last = timestamp;
  }
  return out;
}

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** Adds the marks to the recording as rrweb timeline markers (type 8, annotation): hover for the label, click to jump.
 *  `raw`: the events' times before squeezeHidden, so a mark inside a squeezed gap lands inside what is left of it.
 *  `gap`: the share of the timeline one icon covers; closer marks share an icon that lists them all. */
export function addMarks(events: Ev[], raw: number[], marks: Mark[], gap: number): Ev[] {
  if (!events.length) return events;
  const start = events[0].timestamp;
  const near = (events[events.length - 1].timestamp - start) * gap;
  const groups: { at: number; lines: string[] }[] = [];
  for (const m of [...marks].sort((a, b) => a.ts - b.ts)) {
    const after = raw.findIndex((t) => t > m.ts);
    const i = (after < 0 ? raw.length : after) - 1; // the last event before the mark
    const at = i < 0 ? start : Math.min(events[i].timestamp + m.ts - raw[i], events[Math.min(i + 1, events.length - 1)].timestamp);
    const line = `${m.icon} ${clock(at - start)} ${m.label}`;
    const g = groups[groups.length - 1];
    if (g && at - g.at < near) g.lines.push(line);
    else groups.push({ at, lines: [line] });
  }
  const added = groups.map((g) => ({ type: 8, timestamp: g.at, data: { type: 'timelineMarker', text: g.lines.join('\n') } }));
  return [...events, ...added].sort((a, b) => a.timestamp - b.timestamp);
}
