---
name: verify
description: "Check a change to the tracker, the API or the dashboard by running the built app and trying to break it. Use after writing the code and before review, for any change to what Minilytics does, but not for docs, comments or tests alone."
user-invocable: true
---

Everything runs on a local D1 database. Never use `db:migrate`, `deploy` or `--remote` here: they change the live app.

1. Build and start (about 1 minute):
   ```bash
   npm ci
   [ -f .dev.vars ] || cp .dev.vars.example .dev.vars   # password: change-me
   npm run build && npm run db:migrate:local && npm run seed
   npm run dev:api > /tmp/minilytics.log 2>&1 &         # http://localhost:8787
   timeout 90 sh -c 'until curl -sf -o /dev/null localhost:8787/api/auth/me; do sleep 1; done' || cat /tmp/minilytics.log
   npm run smoke                                        # must end with "All smoke tests passed"
   ```
   Saving a file in `src/` rebuilds and reloads by itself (about 15 seconds; the log says "Local server updated and ready"). After editing `public/` (the tracker is there), run `npm run build`, and use a new browser context: the tracker is cached for an hour.
2. Use the change like a user, in Chromium with Playwright: sign in with the password, open the demo site at `/site/demo0001`, click, filter, change the period, reload, and read what is on screen. For a tracker or replay change, make a real visit and find it in the dashboard: add a site `verify-test.localhost`, serve a page holding its script tag (from Settings) on port 8099, and open `http://verify-test.localhost:8099/` in Chromium launched with `--disable-blink-features=AutomationControlled` and a normal Chrome user agent that is NOT the one you use for the dashboard. Bots, and the browser that signed in, are answered 202 but not saved, so check the dashboard, not the status. For replay add `data-replay="/pricing"` to the tag and visit `/pricing`.
3. Try to break it. Small change (a label, a color, one column): the thing itself plus one odd input. Bigger change: all that apply:
   - an event with a missing, very long or emoji field, another domain, a bot user agent, the same event twice (with curl, send a Chrome user agent or it counts as a bot)
   - a site with no visits, one visit, and the 30-day demo data
   - today, 12 months and all time; a site in another timezone
   - logged out: the API answers 401 and shows no data
   - phone width (390 px): no sideways scroll; light and dark
   - any console error or 4xx/5xx response you did not expect (a 404 from Google's favicon service is normal on demo data)
4. Say what you ran and what it showed, in the PR body: the actions, the odd inputs, the result, what broke and was fixed, and what you could not check. If it did not build or start, give the error. "Tests pass" is not a verify result. Then stop the server (`pkill -f 'wrangler dev'`), or the next run tests old code.

Not local: Cloudflare's own data (country, city, the hourly verified-bot pull) and real payment webhooks.
