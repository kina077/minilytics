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

/** Starts sending frames through `send`; returns stop. `idOf`: rrweb's node id for the canvas (-1 before it is recorded). */
export function watchCanvases(idOf: (c: HTMLCanvasElement) => number, send: (e: Ev) => void): () => void {
  type S = { last?: Uint8ClampedArray; sent?: Uint8ClampedArray; since?: number };
  const state = new Map<number, S>();
  const thumb = document.createElement('canvas');
  const tctx = thumb.getContext('2d', { willReadFrequently: true })!;
  const big = document.createElement('canvas');
  const bctx = big.getContext('2d')!;
  let busy = false;

  async function tick() {
    if (busy || document.visibilityState !== 'visible' || typing()) return;
    busy = true;
    try {
      for (const c of deepCanvases(document)) {
        const id = idOf(c);
        if (id < 0 || !c.width || !c.height) continue;
        const bmp = await createImageBitmap(c);
        thumb.width = THUMB_W;
        thumb.height = Math.max(1, Math.round((THUMB_W * c.height) / c.width));
        tctx.drawImage(bmp, 0, 0, thumb.width, thumb.height);
        const px = tctx.getImageData(0, 0, thumb.width, thumb.height).data;
        const s: S = state.get(id) || {};
        state.set(id, s);
        const still = same(px, s.last);
        s.last = px;
        const unsent = !same(px, s.sent);
        if (!unsent) s.since = undefined;
        else s.since ??= Date.now();
        if (!unsent || (!still && Date.now() - s.since! < MAX_WAIT)) {
          bmp.close();
          continue;
        }
        const scale = Math.min(1, MAX_W / c.width);
        big.width = Math.round(c.width * scale);
        big.height = Math.round(c.height * scale);
        bctx.drawImage(bmp, 0, 0, big.width, big.height);
        bmp.close();
        // Safari can't encode webp (it hands back a png): use jpeg there.
        let b = await blob(big, 'image/webp', 0.6);
        if (b && b.type !== 'image/webp') b = await blob(big, 'image/jpeg', 0.7);
        if (!b) continue;
        s.sent = px;
        s.since = undefined;
        send(frameEvent(id, toBase64(await b.arrayBuffer()), b.type, Date.now()));
      }
    } catch {
      // a canvas replaced mid-tick, a tainted canvas: try again next tick
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(tick, TICK);
  return () => clearInterval(timer);
}
