import type { Ev } from './clean';

/** Canvas frames for apps that paint everything on a canvas (Flutter web: the page is one canvas inside a shadow
 *  root, which rrweb's own canvas recording never finds). Turned on per site with data-replay-canvas on the tracker.
 *  Every TICK the canvas is compared on a small thumbnail; once a new picture has held still for one tick it is sent
 *  as one image (a still page costs nothing). A screen that never holds still (a loading spinner, a long scroll) is
 *  sent every MAX_WAIT, so the replay doesn't freeze on its last still picture. Nothing is sent while a text field has focus,
 *  so typed text stays hidden like everywhere else. */
const TICK = 500;
const MAX_W = 720; // replay frames are scaled down to this width (phone canvases are ~1080 px)
const THUMB_W = 160;
const MAX_WAIT = 2000; // a screen that keeps moving (a spinner, a long scroll) still gets a frame this often

export function deepCanvases(root: Document | ShadowRoot, out: HTMLCanvasElement[] = []): HTMLCanvasElement[] {
  root.querySelectorAll('*').forEach((el) => {
    if (el instanceof HTMLCanvasElement) out.push(el);
    if (el.shadowRoot) deepCanvases(el.shadowRoot, out);
  });
  return out;
}

const typing = () => {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable);
};

const same = (a?: Uint8ClampedArray, b?: Uint8ClampedArray) => {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

const blank = (px: Uint8ClampedArray) => {
  for (let i = 3; i < px.length; i += 4) if (px[i]) return false;
  return true;
};

function toBase64(buf: ArrayBuffer) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as any);
  return btoa(s);
}

const blob = (c: HTMLCanvasElement, type: string, q: number) => new Promise<Blob | null>((r) => c.toBlob(r, type, q));

/** A frame is the canvas's CSS background (a style change on the canvas element). rrweb's own canvas events would
 *  need the player's UNSAFE_replayCanvas, which lets scripts run in the player, and anyone can post a recording. */
export const frameEvent = (id: number, base64: string, type: string, timestamp: number): Ev => ({
  type: 3,
  timestamp,
  data: {
    source: 0,
    texts: [],
    removes: [],
    adds: [],
    attributes: [
      { id, attributes: { style: { 'background-image': `url(data:${type};base64,${base64})`, 'background-size': '100% 100%' } } },
    ],
  },
});

/** Starts sending frames through `send`; returns stop. `idOf`: rrweb's node id for the canvas (-1 before it is recorded).
 *  Each canvas is copied right after the page draws a frame (in a requestAnimationFrame callback queued after the
 *  page's): a WebGL canvas (Flutter on Firefox and Safari) is blank once the browser has shown it, so reading it later gives nothing. A canvas not drawn
 *  since the last tick hasn't changed. */
export function watchCanvases(idOf: (c: HTMLCanvasElement) => number, send: (e: Ev) => void): () => void {
  type S = { copy: HTMLCanvasElement; fresh: boolean; last?: Uint8ClampedArray; sent?: Uint8ClampedArray; since?: number };
  const state = new Map<HTMLCanvasElement, S>();
  const thumb = document.createElement('canvas');
  const tctx = thumb.getContext('2d', { willReadFrequently: true })!;
  // Not drawn since the last tick: unchanged, so it counts as still.
  let want = true;
  let busy = false;

  function grab(c: HTMLCanvasElement) {
    if (idOf(c) < 0 || !c.width || !c.height) return;
    let s = state.get(c);
    if (!s) state.set(c, (s = { copy: document.createElement('canvas'), fresh: false }));
    const scale = Math.min(1, MAX_W / c.width);
    s.copy.width = Math.round(c.width * scale);
    s.copy.height = Math.round(c.height * scale);
    try {
      s.copy.getContext('2d')!.drawImage(c, 0, 0, s.copy.width, s.copy.height);
      s.fresh = true;
    } catch {
      // a tainted or lost canvas: skip it this frame
    }
  }

  const w = window as any;
  const raf = w.requestAnimationFrame;
  const grabAll = () => {
    if (!want) return;
    want = false;
    deepCanvases(document).forEach(grab);
  };
  // Our callback is queued after the page's, so it runs in the same frame once the page's callback and the promises
  // it started have finished: Flutter draws in those promises, after its own callback returns.
  w.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = raf.call(w, cb);
    if (want) raf.call(w, grabAll);
    return id;
  };

  async function tick() {
    if (busy || document.visibilityState !== 'visible' || typing()) return;
    busy = true;
    want = true;
    try {
      for (const c of deepCanvases(document)) {
        if (!state.has(c)) grab(c); // drawn before we started watching
        const s = state.get(c);
        const id = idOf(c);
        if (!s || id < 0) continue;
        let px = s.last;
        if (s.fresh || !px) {
          s.fresh = false;
          thumb.width = THUMB_W;
          thumb.height = Math.max(1, Math.round((THUMB_W * s.copy.height) / s.copy.width));
          tctx.drawImage(s.copy, 0, 0, thumb.width, thumb.height);
          px = tctx.getImageData(0, 0, thumb.width, thumb.height).data;
          // All transparent: a WebGL canvas read outside its frame. Wait for the next drawn frame.
          if (blank(px)) continue;
        }
        const still = same(px, s.last);
        s.last = px;
        const unsent = !same(px, s.sent);
        if (!unsent) s.since = undefined;
        else s.since ??= Date.now();
        if (!unsent || (!still && Date.now() - s.since! < MAX_WAIT)) continue;
        // Safari can't encode webp (it hands back a png): use jpeg there.
        let b = await blob(s.copy, 'image/webp', 0.6);
        if (b && b.type !== 'image/webp') b = await blob(s.copy, 'image/jpeg', 0.7);
        if (!b) continue;
        s.sent = px;
        s.since = undefined;
        send(frameEvent(id, toBase64(await b.arrayBuffer()), b.type, Date.now()));
      }
    } catch {
      // a canvas replaced mid-tick: try again next tick
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(tick, TICK);
  return () => {
    clearInterval(timer);
    w.requestAnimationFrame = raf;
  };
}
