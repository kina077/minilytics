/*! Minilytics tracker (MIT, github.com/surendrapandar/minilytics) with DomainToolBelt query filtering and data-exclude.
   See test/tracker.test.ts. */
/*! Minilytics tracker — <script defer data-website-id="SITE_ID" src="https://YOUR-HOST/js/script.js"></script> */
(function () {
  'use strict';
  var w = window, d = document, loc = w.location, nav = w.navigator;
  var script = d.currentScript;
  if (!script) return;

  var siteId = script.getAttribute('data-website-id');
  var endpoint = script.getAttribute('data-api') || new URL(script.src).origin + '/api/event';
  var allowLocal = script.hasAttribute('data-allow-localhost');
  var cookieDomain = script.getAttribute('data-domain');
  // DomainToolBelt: path prefixes that are never tracked, e.g. data-exclude="/dashboard,/login".
  var excluded = (script.getAttribute('data-exclude') || '').split(',').filter(Boolean);
  // DomainToolBelt: session replay only on these path prefixes, e.g. data-replay="/pricing,/login".
  var replayPaths = (script.getAttribute('data-replay') || '').split(',').filter(Boolean);
  // Apps drawn on a canvas (Flutter web): data-replay-canvas also records what the canvas shows.
  var replayCanvas = script.hasAttribute('data-replay-canvas');
  // Returns the matching prefix (e.g. "/dashboard") or ''.
  function prefixIn(list, p) {
    for (var i = 0; i < list.length; i++) if (p === list[i] || p.indexOf(list[i] + '/') === 0) return list[i];
    return '';
  }
  function excludedPrefix(p) { return prefixIn(excluded, p); }
  // DomainToolBelt (owner's call 2026-11-02, temporary): names are no longer masked, so
  // /domain/<name> and /tools/appraisal/<name> show the real name, and the typed search (?q=) is
  // kept. Every other query parameter is dropped except campaign tags (no tokens or emails).
  var KEEP_PARAMS = /^(q|utm_source|utm_medium|utm_campaign|utm_term|utm_content|ref|via)$/;
  function maskUrl(href, keepQuery) {
    try {
      var u = new URL(href, loc.href), q = [];
      if (keepQuery) u.searchParams.forEach(function (v, k) { if (KEEP_PARAMS.test(k)) q.push(encodeURIComponent(k) + '=' + encodeURIComponent(v)); });
      return u.origin + u.pathname + (q.length ? '?' + q.join('&') : '');
    } catch (e) { return ''; }
  }
  var VID = 'ml_vid', SID = 'ml_sid', YEAR = 31536000, SESSION = 1800;

  var queued = (w.minilytics && w.minilytics.q) || [];
  function noop() {}

  // Opt yourself out: visit any page with ?ml_ignore=true (undo with ?ml_ignore=false).
  try {
    var ig = new URLSearchParams(loc.search).get('ml_ignore');
    if (ig === 'true') localStorage.setItem('ml_ignore', '1');
    if (ig === 'false') localStorage.removeItem('ml_ignore');
  } catch (e) {}
  // Read on every send, not once: the site sets the flag when the owner signs in, often in a tab
  // whose tracker is already running (2026-11-04: a sign-in tab kept counting him for an hour).
  function ignored() {
    try { return localStorage.getItem('ml_ignore') === '1'; } catch (e) { return false; }
  }
  var local = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|.*\.local$)/.test(loc.hostname) || loc.protocol === 'file:';
  // DomainToolBelt: PR preview sites (preview-*.domaintoolbelt.com) are testing, never real visitors.
  var preview = /^preview-/.test(loc.hostname);
  if (!siteId || ignored() || preview || nav.webdriver || (local && !allowLocal)) {
    w.minilytics = noop;
    w.minilytics.attribution = function () { return {}; };
    return;
  }

  // ---- cookies (first-party, shared across subdomains so app.site.com and site.com are one visitor)
  function readCookie(name) {
    var m = d.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function rootDomain() {
    if (cookieDomain) return cookieDomain;
    var parts = loc.hostname.split('.');
    if (parts.length < 2 || /^\d+$/.test(parts[parts.length - 1])) return null;
    for (var i = parts.length - 2; i >= 0; i--) {
      var cand = parts.slice(i).join('.');
      d.cookie = 'ml_t=1; path=/; domain=' + cand + '; SameSite=Lax';
      if (readCookie('ml_t')) {
        d.cookie = 'ml_t=; path=/; domain=' + cand + '; max-age=0';
        return cand;
      }
    }
    return null;
  }
  var domain = rootDomain();
  function writeCookie(name, value, maxAge) {
    d.cookie = name + '=' + encodeURIComponent(value) + '; path=/; max-age=' + maxAge + '; SameSite=Lax' +
      (domain ? '; domain=' + domain : '') + (loc.protocol === 'https:' ? '; Secure' : '');
  }
  function uuid() {
    if (w.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });
  }
  function ids() {
    var vid = readCookie(VID) || uuid();
    var sid = readCookie(SID) || uuid();
    writeCookie(VID, vid, YEAR);
    writeCookie(SID, sid, SESSION); // sliding 30 minute session
    return { vid: vid, sid: sid };
  }

  // ---- transport
  // Excluded areas (account pages) send no pageviews, pings or outbound clicks. Goals still go
  // (sign up, sign in, saved / monitored names are conversions), reported on the bare prefix
  // ("/dashboard", "/login") so no account URL, id or query ever leaves the page.
  function send(type, extra, beacon) {
    if (ignored()) return;
    var ex = excludedPrefix(loc.pathname);
    if (ex && type !== 'goal') return;
    // A goal or ping after the 30 minute session ran out (tab left open) starts a new visit: count the
    // page it happens on, so the visit isn't "0 pages" and the replay starts again.
    // (Only when cookies work: the year-long ml_vid is still there.)
    if (type !== 'pageview' && lastPage !== null && readCookie(VID) && !readCookie(SID)) { lastPage = null; pageview(); }
    var id = ids();
    var body = { w: siteId, t: type, u: ex ? maskUrl(ex, false) : maskUrl(loc.href, true), vid: id.vid, sid: id.sid, sw: w.screen ? screen.width : 0 };
    for (var k in extra) if (extra[k] !== undefined) body[k] = extra[k];
    var json = JSON.stringify(body);
    // text/plain keeps this a "simple" request: no CORS preflight, works with sendBeacon.
    if (beacon && nav.sendBeacon) {
      try { if (nav.sendBeacon(endpoint, new Blob([json], { type: 'text/plain' }))) return; } catch (e) {}
    }
    try {
      fetch(endpoint, { method: 'POST', body: json, keepalive: true, credentials: 'omit', headers: { 'Content-Type': 'text/plain' } }).catch(noop);
    } catch (e) {}
  }

  // ---- engaged time (only while the tab is visible)
  var visibleSince = d.visibilityState === 'visible' ? Date.now() : 0;
  var pending = 0, pings = 0;
  function flushTime(beacon) {
    if (visibleSince) { pending += Date.now() - visibleSince; visibleSince = d.visibilityState === 'visible' ? Date.now() : 0; }
    if (pending >= 1000) { send('ping', { d: Math.round(pending) }, beacon); pending = 0; }
  }
  d.addEventListener('visibilitychange', function () {
    if (d.visibilityState === 'visible') visibleSince = Date.now();
    else flushTime(true);
  });
  w.addEventListener('pagehide', function () { flushTime(true); });
  setInterval(function () {
    if (d.visibilityState === 'visible' && pings < 30) { pings++; flushTime(false); }
  }, 60000);

  // ---- pageviews (including single-page-app navigation)
  var lastPage = null, firstView = true;
  // DomainToolBelt (owner, 2026-11-20): a view is a new path. Search typing and sidebar filters
  // only change the query (router.replace) and are not views; preset pills change the path.
  function pageview() {
    var page = loc.pathname;
    if (page === lastPage) return;
    if (lastPage !== null) flushTime(false);
    lastPage = page;
    pings = 0;
    send('pageview', { r: firstView && d.referrer ? maskUrl(d.referrer, false) : '' });
    firstView = false;
    replay();
  }

  // ---- session replay (DomainToolBelt): the recorder (js/replay.js) loads only on data-replay pages and
  // stops when the visitor moves to any other page.
  var replayLoading = false;
  function replay() {
    var on = !!prefixIn(replayPaths, loc.pathname) && !excludedPrefix(loc.pathname) && !ignored();
    if (w.__mlReplay) return w.__mlReplay(on);
    if (!on || replayLoading || !w.CompressionStream) return;
    replayLoading = true;
    var s = d.createElement('script');
    s.async = true;
    s.src = new URL('/js/replay.js', script.src).href;
    s.setAttribute('data-website-id', siteId);
    s.setAttribute('data-api', new URL('/r', endpoint).href);
    if (replayCanvas) s.setAttribute('data-canvas', '');
    s.onload = replay;
    d.head.appendChild(s);
  }
  var hist = w.history;
  if (hist && hist.pushState) {
    ['pushState', 'replaceState'].forEach(function (fn) {
      var orig = hist[fn];
      hist[fn] = function () { var r = orig.apply(this, arguments); setTimeout(pageview, 0); return r; };
    });
    w.addEventListener('popstate', pageview);
  }
  // Back/forward restores the page from the browser's cache without rerunning this script, so a visitor
  // who went to a checkout and pressed Back would be invisible. Count the return as a pageview.
  w.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    lastPage = null;
    if (d.visibilityState === 'visible') visibleSince = Date.now();
    pageview();
  });

  // ---- goals, outbound links, Dodo Payments checkout links
  // Goal properties: names and typed searches are kept; emails are dropped and nested values skipped.
  var DROP_PROPS = { email: 1 };
  function cleanProps(props) {
    if (!props || typeof props !== 'object') return undefined;
    var out = {}, n = 0;
    for (var k in props) {
      if (!Object.prototype.hasOwnProperty.call(props, k) || DROP_PROPS[k]) continue;
      var v = props[k];
      if (v === null || v === undefined || typeof v === 'object' || typeof v === 'function') continue;
      if (typeof v === 'string') v = v.slice(0, 255);
      out[k] = v;
      n++;
    }
    return n ? out : undefined;
  }
  function goal(name, props) {
    if (!name) return;
    send('goal', { n: String(name).slice(0, 64), p: cleanProps(props) }, true);
  }
  function attribution() {
    var id = ids();
    return { ml_visitor_id: id.vid, ml_session_id: id.sid };
  }
  function tagDodoLink(a) {
    try {
      var u = new URL(a.href);
      if (!/(^|\.)dodopayments\.com$/.test(u.hostname)) return;
      var att = attribution();
      u.searchParams.set('metadata_ml_visitor_id', att.ml_visitor_id);
      u.searchParams.set('metadata_ml_session_id', att.ml_session_id);
      a.href = u.toString();
    } catch (e) {}
  }
  function onClick(e) {
    var el = e.target && e.target.closest ? e.target : null;
    if (!el) return;
    var g = el.closest('[data-ml-goal]');
    if (g) {
      var props = {};
      for (var i = 0; i < g.attributes.length; i++) {
        var at = g.attributes[i];
        if (at.name.indexOf('data-ml-goal-') === 0) props[at.name.slice(13)] = at.value.slice(0, 255);
      }
      goal(g.getAttribute('data-ml-goal'), Object.keys(props).length ? props : undefined);
    }
    var a = el.closest('a[href]');
    if (a) {
      tagDodoLink(a);
      try {
        var u = new URL(a.href, loc.href);
        if (/^https?:$/.test(u.protocol) && u.hostname !== loc.hostname && !(domain && u.hostname.slice(-domain.length) === domain)) {
          send('outbound', { n: maskUrl(u.href, false) }, true);
        }
      } catch (err) {}
    }
  }
  d.addEventListener('click', onClick, true);
  d.addEventListener('auxclick', onClick, true);

  // ---- public API
  function api(cmd, a, b) {
    if (cmd === 'goal' || cmd === 'track') goal(a, b);
    else if (cmd === 'identify' && a) send('identify', { p: { user_id: a.user_id || a.id, email: a.email, name: a.name } });
    else if (cmd === 'pageview') { lastPage = null; pageview(); }
  }
  api.attribution = attribution;
  w.minilytics = api;

  pageview();
  for (var q = 0; q < queued.length; q++) api.apply(null, queued[q]);
})();
