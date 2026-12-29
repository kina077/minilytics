export type Ev = { type: number; data: any; timestamp: number };

// Emails, DomainToolBelt API keys (dtb_live_...) and card-number-like digit runs (13-19 digits).
const SECRET = /[\w.+-]+@[\w-]+(\.[\w-]+)+|dtb_live_\w+|\b\d(?:[ -]?\d){12,18}\b/g;

export const maskText = (text: string) => text.replace(SECRET, (m) => '*'.repeat(m.length));

/** Replay path: the API console host (console.<site>) is filed under /console so it never reads as the home page. */
export const replayPath = (host: string, path: string) => (/^console\./.test(host) ? '/console' + (path === '/' ? '' : path) : path);

/** Meta events carry the full URL: keep origin + path only, so tokens in ?query or #hash never leave. */
export function clean(e: Ev): Ev {
  if (e.type === 4 && e.data && typeof e.data.href === 'string') {
    try {
      const u = new URL(e.data.href);
      e.data.href = u.origin + u.pathname;
    } catch {
      e.data.href = '';
    }
  }
  return e;
}

export type Saved = { sid: string; rid: string; seq: number; path: string };

/** The recording this tab already sends for the visit, if the session is still the same: page loads add to it. */
export function resumeFrom(saved: string | null, sid: string | undefined): Saved | undefined {
  try {
    const s = JSON.parse(saved || 'null');
    if (s && sid && s.sid === sid && typeof s.rid === 'string' && Number.isInteger(s.seq)) return s;
  } catch {}
}

const EXT_URL = /^(chrome|moz|safari-web|ms-browser)-extension:\/\//;
type N = { type: number; id: number; tagName?: string; attributes?: Record<string, unknown>; childNodes?: N[]; isShadowHost?: boolean };

/** Browser extensions add panels whose CSS never reaches the page DOM (content-script CSS), so a replay draws them
 *  unstyled over the site (a full-width icon, loose text). Returns a per-recording filter that drops them:
 *  any child of <html> other than <head>/<body>, any custom element right under <body>, and any element (or the shadow host around it) that loads an extension URL.
 *  Used by the recorder and again by the player, so recordings stored before this also play clean. */
export function stripExtensions() {
  let htmlId = -1;
  let bodyId = -1;
  let inSnapshot = false; // only the page's own <html>/<body>: an iframe document added later has its own
  let dropped = new Set<number>();
  const extUrl = (n: N) => Object.values(n.attributes ?? {}).some((v) => typeof v === 'string' && EXT_URL.test(v));
  // Every id of a dropped subtree, so later changes inside it are dropped too.
  const drop = (n: N): void => {
    dropped.add(n.id);
    n.childNodes?.forEach(drop);
  };
  /** Drops foreign nodes under `n`; true when `n` itself must go. `host`: the nearest shadow host above. */
  const walk = (n: N, parent: N | undefined, host?: { hit: boolean }): boolean => {
    if (inSnapshot && n.tagName === 'html' && htmlId < 0) htmlId = n.id;
    if (inSnapshot && n.tagName === 'body' && bodyId < 0) bodyId = n.id;
    // A custom element right under <body> (merlin-floating-cta, ...): the site's own markup has none there.
    // Flutter web's own elements (flutter-view, flt-*) are the page itself.
    if (n.type === 2 && parent?.id === bodyId && n.tagName?.includes('-') && !/^(flutter|flt)-/.test(n.tagName)) return true;
    if (n.type === 2 && parent?.id === htmlId && n.tagName !== 'head' && n.tagName !== 'body') return true;
    if (n.type === 2 && extUrl(n)) {
      if (host) host.hit = true; // inside a shadow root: the host goes, its unstyled shell would show too
      return true;
    }
    const mine = n.isShadowHost ? { hit: false } : host;
    n.childNodes = n.childNodes?.filter((c) => {
      if (!walk(c, n, mine)) return true;
      drop(c);
      return false;
    });
    return n.isShadowHost === true && mine!.hit;
  };
  return (e: Ev): Ev => {
    if (e.type === 2 && e.data?.node) {
      htmlId = -1;
      bodyId = -1;
      dropped = new Set();
      inSnapshot = true;
      walk(e.data.node, undefined);
      inSnapshot = false;
    } else if (e.type === 3 && e.data?.source === 0) {
      const d = e.data;
      d.adds = (d.adds ?? []).filter((a: { parentId: number; node: N }) => {
        if (dropped.has(a.parentId) || walk(a.node, { type: 2, id: a.parentId })) {
          drop(a.node);
          return false;
        }
        return true;
      });
      d.removes = (d.removes ?? []).filter((r: { id: number }) => !dropped.has(r.id));
      d.texts = (d.texts ?? []).filter((t: { id: number }) => !dropped.has(t.id));
      d.attributes = (d.attributes ?? []).filter((t: { id: number }) => !dropped.has(t.id));
    }
    return e;
  };
}

/** Time the tab was hidden or left (after the recorder's `ml-leave` mark, until the visitor acts or a page loads again)
 *  holds nothing to watch, and rrweb's skip-inactive can miss a gap it lands inside. Squeeze each such gap to 1 s.
 *  So is any gap over AWAY with no event at all: a phone can freeze a background tab before its ml-leave goes out. */
const AWAY = 10 * 60_000;

export function squeezeHidden() {
  let shift = 0;
  let hidden = false;
  let last = 0;
  return (e: Ev): Ev => {
    const gap = e.timestamp - last;
    const first = !last;
    last = e.timestamp;
    if ((hidden && gap > 1000) || (!first && gap > AWAY)) shift += gap - 1000;
    if (e.type === 5 && e.data?.tag === 'ml-leave') hidden = true;
    else if (e.type === 4 || (e.type === 3 && e.data?.source >= 1 && e.data?.source <= 5)) hidden = false;
    e.timestamp -= shift;
    return e;
  };
}

/** rrweb's skip-inactive only fast-forwards to a later user action, so an idle stretch with none after it (2b4adf48:
 *  18 min with no events, then the page was left) plays at normal speed. A no-op input at the end (rrweb ignores
 *  id -1) gives it one to skip to. */
export const endMark = (events: Ev[]): Ev[] =>
  events.length ? [...events, { type: 3, data: { source: 5, id: -1, text: '', isChecked: false }, timestamp: events[events.length - 1].timestamp }] : events;

/** The player's iframe runs no scripts, and a browser draws nothing for a <canvas> when scripts are off (it shows
 *  the canvas's empty fallback instead), so a Flutter page's frames (the canvas's CSS background, see canvas.ts)
 *  never showed. Play each canvas as a <div> laid out like one (inline-block, its own size), which shows them. */
export function canvasAsDiv() {
  let ids = new Set<number>();
  const BOX = 'display: inline-block;';
  const fix = (n: N) => {
    if (n.type === 2 && n.tagName === 'canvas') {
      ids.add(n.id);
      n.tagName = 'div';
      n.attributes = { ...n.attributes, style: `${(n.attributes?.style as string) ?? ''} ${BOX}`.trim() };
    }
    n.childNodes?.forEach(fix);
  };
  return (e: Ev): Ev => {
    if (e.type === 2 && e.data?.node) {
      ids = new Set();
      fix(e.data.node);
    } else if (e.type === 3 && e.data?.source === 0) {
      for (const a of e.data.adds ?? []) fix(a.node);
      // A plain style string replaces the whole style (Flutter resizing the canvas): keep it a box.
      for (const t of e.data.attributes ?? [])
        if (ids.has(t.id) && typeof t.attributes?.style === 'string') t.attributes.style += ` ${BOX}`;
    }
    return e;
  };
}
