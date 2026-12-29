import { useEffect, useRef, useState } from 'react';
import RRPlayer from 'rrweb-player';
import 'rrweb-player/dist/style.css';
import { api } from '../lib/api';
import { currencyDecimals } from '../../shared/currency';
import { fmtMoney } from '../lib/format';
import { canvasAsDiv, endMark, squeezeHidden, stripExtensions } from '../../replay/clean';
import { addMarks, clockSkew, typingMarks, type Mark } from '../../replay/marks';

const LIVE_POLL_MS = 10_000;

type Marks = { started_at: number; goals: { ts: number; name: string }[]; payments: { ts: number; amount: number; currency: string }[] };
type Events = { next: number; events: any[] };
// svelte types aren't installed (the player bundles svelte), so these aren't typed on the class
type Instance = { $destroy(): void; $set(p: { width: number; height: number }): void; addEvent(e: any): void; triggerResize(): void;
  goto(ms: number): void; addEventListener(ev: string, fn: () => void): void; getReplayer(): any };
const CONTROLLER_H = 80; // rrweb-player's control bar height

/** Player size: the whole screen in full screen, else the box width (max 960) at 16:9-ish. */
export function playerSize(boxWidth: number, fullscreen: boolean, vw: number, vh: number) {
  if (fullscreen) return { width: vw, height: Math.max(vh - CONTROLLER_H, 100) };
  const width = Math.min(boxWidth, 960);
  return { width, height: Math.round(width * 0.56) };
}

/** Width of the player's progress bar: 80% (94% on a phone) less the two times beside it (see styles.css). */
const timelineWidth = (player: number) => (window.innerWidth < 640 ? player * 0.94 - 104 : player * 0.8 - 200);

/** Loaded with React.lazy: the player (~100 KB gzip) is only downloaded when a replay is opened.
 *  `live`: the visit may still be going, so keep pulling new parts (the recorder sends every 30 s). */
export default function ReplayPlayer({ siteId, id, live }: { siteId: string; id: string; live?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let player: Instance | undefined;
    let alive = true;
    let next = 0;
    const strip = stripExtensions(); // recordings made before the recorder dropped extension panels
    const squeeze = squeezeHidden();
    const asBox = canvasAsDiv(); // canvas frames (Flutter web): a canvas shows nothing in the script-less player
    const prep = (e: any) => asBox(squeeze(strip(e)));
    let timer: ReturnType<typeof setInterval> | undefined;
    let fitTimer: ReturnType<typeof setTimeout> | undefined;
    // rrweb-player sizes itself once on entering full screen and never after a rotation, so refit on every
    // resize / rotation / full screen change, after the phone has finished laying out.
    const fit = () => {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        if (!player || !box.current) return;
        const fs = !!(document.fullscreenElement || (document as any).webkitFullscreenElement);
        player.$set(playerSize(box.current.clientWidth, fs, window.innerWidth, window.innerHeight));
        player.triggerResize();
      }, 200);
    };
    const fitEvents = ['resize', 'orientationchange', 'fullscreenchange', 'webkitfullscreenchange'];
    for (const ev of fitEvents) window.addEventListener(ev, fit);
    const url = () => `/api/sites/${siteId}/replays/${id}?from=${next}`;
    // shortcut: marks are read once, so a goal reached while you watch live shows after reopening; add them in the poll if that matters.
    Promise.all([api<Events>(url()), api<Marks>(`/api/sites/${siteId}/replays/${id}/marks`).catch(() => null)])
      .then(([r, m]) => {
        if (!alive || !box.current) return;
        if (r.events.length < 2) return setError(live ? 'Recording has just started. Try again in 30 seconds.' : 'This replay has no page snapshot yet.');
        next = r.next;
        const raw = r.events.map((e) => e.timestamp);
        const marks: Mark[] = typingMarks(r.events);
        if (m) {
          const skew = clockSkew(r.events, m.started_at);
          for (const g of m.goals) marks.push({ ts: g.ts + skew, icon: '🎯', label: g.name.replace(/[_-]+/g, ' ') });
          for (const p of m.payments) marks.push({ ts: p.ts + skew, icon: '💳', label: 'Paid ' + fmtMoney(p.amount, p.currency, currencyDecimals(p.currency)) });
        }
        const size = playerSize(box.current.clientWidth, false, 0, 0);
        player = new RRPlayer({
          target: box.current,
          props: { events: addMarks(endMark(r.events.map(prep)), raw, marks, 20 / timelineWidth(size.width)), ...size, autoPlay: true, skipInactive: true },
        }) as unknown as Instance;
        // The player fast-forwards each idle gap over ~5 s; jump straight to 1 s before the next action instead.
        player.addEventListener('skip-start', () =>
          setTimeout(() => {
            if (!alive || !player) return;
            const rep = player.getReplayer(); // nextUserInteractionEvent / backToNormal are rrweb 2.x internals
            const upcoming = rep?.nextUserInteractionEvent;
            if (!upcoming) return; // internals changed: the player's own fast-forward still runs
            rep.backToNormal();
            player.goto(Math.max(upcoming.delay - 1000, 0));
          }),
        );
        if (live) {
          timer = setInterval(() => {
            if (document.visibilityState !== 'visible') return;
            api<Events>(url())
              .then((more) => {
                if (!alive || !player) return;
                next = more.next;
                for (const e of more.events) player.addEvent(prep(e));
              })
              .catch(() => {});
          }, LIVE_POLL_MS);
        }
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
      clearInterval(timer);
      clearTimeout(fitTimer);
      for (const ev of fitEvents) window.removeEventListener(ev, fit);
      player?.$destroy();
    };
  }, [siteId, id, live]);

  return error ? <p className="text-sm text-stone-500">{error}</p> : <div ref={box} className="replay-player min-h-[200px] w-full" />;
}
