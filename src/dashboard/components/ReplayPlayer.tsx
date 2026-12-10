import { useEffect, useRef, useState } from 'react';
import RRPlayer from 'rrweb-player';
import 'rrweb-player/dist/style.css';
import { api } from '../lib/api';
import { endMark, squeezeHidden, stripExtensions } from '../../replay/clean';

const LIVE_POLL_MS = 10_000;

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
    const prep = (e: any) => squeeze(strip(e));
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
    api<Events>(url())
      .then((r) => {
        if (!alive || !box.current) return;
        if (r.events.length < 2) return setError(live ? 'Recording has just started. Try again in 30 seconds.' : 'This replay has no page snapshot yet.');
        next = r.next;
        player = new RRPlayer({
          target: box.current,
          props: { events: endMark(r.events.map(prep)), ...playerSize(box.current.clientWidth, false, 0, 0), autoPlay: true, skipInactive: true },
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

  return error ? <p className="text-sm text-stone-500">{error}</p> : <div ref={box} className="min-h-[200px] w-full" />;
}
