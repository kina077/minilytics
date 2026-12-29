import { describe, expect, it } from 'vitest';
import { frameEvent } from '../src/replay/canvas';
import { canvasAsDiv, clean, endMark, maskText, replayPath, resumeFrom, squeezeHidden, stripExtensions } from '../src/replay/clean';

describe('replay masking', () => {
  it('hides emails in page text, keeps the rest', () => {
    expect(maskText('Signed in as jo.smith+x@mail.example.com today')).toBe('Signed in as ' + '*'.repeat(27) + ' today');
    expect(maskText('example.com is available')).toBe('example.com is available');
  });
  it('hides API keys and card numbers, keeps normal numbers', () => {
    const key = 'dtb_live_' + 'a1B2'.repeat(8);
    expect(maskText('Key ' + key)).toBe('Key ' + '*'.repeat(key.length));
    expect(maskText('Card 4242 4242 4242 4242 ok')).toBe('Card ' + '*'.repeat(19) + ' ok');
    expect(maskText('1,400+ TLDs, 2026-11-24, ending 4242')).toBe('1,400+ TLDs, 2026-11-24, ending 4242');
  });
  it('files the API console host under /console', () => {
    expect(replayPath('console.domaintoolbelt.com', '/')).toBe('/console');
    expect(replayPath('console.domaintoolbelt.com', '/keys')).toBe('/console/keys');
    expect(replayPath('domaintoolbelt.com', '/')).toBe('/');
  });
  it('drops the query and hash from the recorded page URL', () => {
    const e = clean({ type: 4, data: { href: 'https://domaintoolbelt.com/login?token=secret#access_token=x', width: 1, height: 1 }, timestamp: 1 });
    expect(e.data.href).toBe('https://domaintoolbelt.com/login');
  });
  it('leaves other events alone', () => {
    const e = { type: 3, data: { source: 1, href: 'https://x.com/?a=1' }, timestamp: 1 };
    expect(clean(e).data.href).toBe('https://x.com/?a=1');
  });
});

describe('one replay per visit', () => {
  const saved = JSON.stringify({ sid: 's1', rid: 'r1', seq: 3, path: '/sales' });
  it('a new page load in the same session adds to the same replay', () => {
    expect(resumeFrom(saved, 's1')).toEqual({ sid: 's1', rid: 'r1', seq: 3, path: '/sales' });
  });
  it('a new session, nothing saved or junk starts a new one', () => {
    expect(resumeFrom(saved, 's2')).toBeUndefined();
    expect(resumeFrom(null, 's1')).toBeUndefined();
    expect(resumeFrom('{bad', 's1')).toBeUndefined();
    expect(resumeFrom(saved, undefined)).toBeUndefined();
  });
});

describe('extension panels are left out of replays', () => {
  const el = (id: number, tagName: string, childNodes: any[] = [], extra: any = {}) => ({ type: 2, id, tagName, attributes: {}, childNodes, ...extra });
  // The AITOPIA case (12-05): its panel hangs off <html> after <body>, styled by content-script CSS the replay never gets.
  const snapshot = () => ({
    type: 2,
    timestamp: 1,
    data: {
      node: {
        type: 0, id: 1, childNodes: [
          el(2, 'html', [
            el(3, 'head'),
            el(4, 'body', [
              el(5, 'div', [el(6, 'p')], { attributes: { id: '__nuxt' } }),
              el(7, 'div', [el(8, 'link', [], { attributes: { href: 'chrome-extension://abc/x.css' }, isShadow: true })], { isShadowHost: true }),
              el(9, 'img', [], { attributes: { src: 'moz-extension://abc/icon.png' } }),
              el(12, 'merlin-floating-cta', [el(13, 'span')]),
              el(14, 'flutter-view', [el(15, 'flt-glass-pane')]), // a Flutter web app is the page itself
            ]),
            el(10, 'div', [el(11, 'svg')], { attributes: { id: 'aitopia' } }),
          ]),
        ],
      },
    },
  });
  const ids = (n: any): number[] => [n.id, ...(n.childNodes ?? []).flatMap(ids)];

  it('drops html children other than head/body, custom elements under body, extension-URL nodes and their shadow host; keeps the site', () => {
    const e = stripExtensions()(snapshot());
    expect(ids(e.data.node)).toEqual([1, 2, 3, 4, 5, 6, 14, 15]);
  });
  it('drops later changes inside a dropped panel and new panels added to html', () => {
    const strip = stripExtensions();
    strip(snapshot());
    const m = strip({
      type: 3,
      timestamp: 2,
      data: {
        source: 0,
        adds: [
          { parentId: 10, nextId: null, node: el(20, 'span') },
          { parentId: 2, nextId: null, node: el(21, 'grammarly-desktop-integration') },
          // a 1x1 iframe's document attached on load: its own html/body must not replace the page's
          { parentId: 30, nextId: null, node: { type: 0, id: 31, childNodes: [el(32, 'html', [el(33, 'body')])] } },
          { parentId: 5, nextId: null, node: el(22, 'button') },
          { parentId: 2, nextId: null, node: el(23, 'div', [], { attributes: { id: 'late-panel' } }) },
          { parentId: 4, nextId: null, node: el(24, 'merlin-floating-cta') },
        ],
        texts: [{ id: 11, value: 'x' }, { id: 6, value: 'ok' }],
        attributes: [{ id: 10, attributes: { class: 'open' } }],
        removes: [{ parentId: 10, id: 11 }, { parentId: 5, id: 6 }],
      },
    });
    expect(m.data.adds.map((a: any) => a.node.id)).toEqual([31, 22]);
    expect(m.data.texts).toEqual([{ id: 6, value: 'ok' }]);
    expect(m.data.attributes).toEqual([]);
    expect(m.data.removes).toEqual([{ parentId: 5, id: 6 }]);
  });
});

describe('time away from the page', () => {
  it('squeezes the gap after ml-leave to 1 s, keeps normal idle time', () => {
    const sq = squeezeHidden();
    const ev = (type: number, t: number, data: any = {}) => ({ type, timestamp: t, data });
    // 3342f500 (12-06): tab left at 5:00, back at 61:56; the player played the empty 57 min
    const out = [
      ev(3, 0, { source: 1 }),
      ev(3, 30_000, { source: 3 }), // 30 s plain idle: left alone
      ev(5, 300_000, { tag: 'ml-leave' }),
      ev(3, 3_716_000, { source: 0 }), // page update while hidden: still away
      ev(3, 3_726_000, { source: 1 }),
      ev(3, 3_727_000, { source: 1 }),
    ].map(sq).map((e) => e.timestamp);
    expect(out).toEqual([0, 30_000, 300_000, 301_000, 302_000, 303_000]);
  });
  it('squeezes a gap over 10 min with no ml-leave (a frozen phone tab), keeps 9 min of idle', () => {
    const sq = squeezeHidden();
    const ev = (t: number, source: number) => ({ type: 3, timestamp: 1_000_000 + t, data: { source } });
    // ee5ee49c (12-16): snapshot, then nothing until a resize and ml-leave 2 h later
    const out = [ev(0, 0), ev(540_000, 3), ev(7_380_000, 4)].map(sq).map((e) => e.timestamp - 1_000_000);
    expect(out).toEqual([0, 540_000, 541_000]);
  });
});

describe('replay end mark', () => {
  it('adds a no-op input at the last event time so skip-inactive has somewhere to jump', () => {
    const out = endMark([{ type: 2, timestamp: 0, data: {} }, { type: 5, timestamp: 1_119_800, data: { tag: 'ml-leave' } }]);
    expect(out.at(-1)).toEqual({ type: 3, timestamp: 1_119_800, data: { source: 5, id: -1, text: '', isChecked: false } });
    expect(endMark([])).toEqual([]);
  });
});

describe('canvas frames (Flutter web)', () => {
  it('sends a frame as a background image on the canvas, a plain style change the player draws without running scripts', () => {
    const e = frameEvent(58, 'AAAA', 'image/webp', 5);
    expect(e).toEqual({
      type: 3,
      timestamp: 5,
      data: { source: 0, texts: [], removes: [], adds: [], attributes: [{ id: 58, attributes: { style: { 'background-image': 'url(data:image/webp;base64,AAAA)', 'background-size': '100% 100%' } } }] },
    });
  });
});

describe('canvas played as a box (no scripts in the player, so a canvas draws nothing)', () => {
  it('turns canvases into inline-block divs and keeps them boxes when their style is replaced', () => {
    const box = canvasAsDiv();
    const snap: any = { type: 2, timestamp: 0, data: { node: { type: 0, id: 1, childNodes: [{ type: 2, id: 2, tagName: 'canvas', attributes: { style: 'width: 10px;' }, childNodes: [] }] } } };
    const c = box(snap).data.node.childNodes[0];
    expect(c.tagName).toBe('div');
    expect(c.attributes.style).toBe('width: 10px; display: inline-block;');
    const add: any = { type: 3, timestamp: 1, data: { source: 0, texts: [], removes: [], attributes: [], adds: [{ parentId: 1, node: { type: 2, id: 3, tagName: 'canvas', attributes: {}, childNodes: [] } }] } };
    expect(box(add).data.adds[0].node).toMatchObject({ tagName: 'div', attributes: { style: 'display: inline-block;' } });
    const restyle: any = { type: 3, timestamp: 2, data: { source: 0, texts: [], removes: [], adds: [], attributes: [{ id: 3, attributes: { style: 'width: 5px;' } }, { id: 9, attributes: { style: 'x: y;' } }] } };
    const out = box(restyle).data.attributes;
    expect(out[0].attributes.style).toBe('width: 5px; display: inline-block;');
    expect(out[1].attributes.style).toBe('x: y;');
    const frame = frameEvent(3, 'AAAA', 'image/jpeg', 3);
    expect(box(frame)).toEqual(frameEvent(3, 'AAAA', 'image/jpeg', 3));
  });
});
