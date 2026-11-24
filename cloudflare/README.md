# Deploying to Cloudflare Pages

The site is a Cloudflare Pages project (static frontend + Pages Functions) and
the live quote engine is a Durable Object Worker bound to it. Both run on
Cloudflare — no other server is needed. The browser always talks to the same
origin (`/api/heatmap`), so there are no CORS problems.

## Layout

```
functions/
  api/heatmap.js              same-origin API bridge (Pages Function)
  moveyourass.js               undocumented rate control (Pages Function)
public/                         static site; Pages publish directory
wrangler.toml                     Pages Functions config + HEATMAP DO binding
cloudflare/
  build_data.py                 regenerate the Worker's embedded real-data snapshot
  worker/                       Durable Object quote engine (separate Worker)
    src/index.js
    src/data.js                 generated: universe + last real cached quotes
    wrangler.toml
```

`functions/` and the Pages `wrangler.toml` must be at the repository root —
that is what Cloudflare's GitHub integration looks for. The Pages Functions
call the deployed engine Worker at its public `workers.dev` URL, so they do not
depend on a Pages binding being injected by CI. `public/_routes.json` limits
Function invocation to `/api/*` and `/moveyourass`.

**Live:** https://market-heatmap.pages.dev/ (screensaver), `?full=1` for controls.
Private source: https://github.com/raghavraut/market-heatmap.

## Deploy

1. **Deploy the engine Worker** (this also creates the Durable Object class):

   ```sh
   cd cloudflare/worker
   npx wrangler deploy
   ```

   Note the Worker name (`heatmap-engine`) — the Pages binding refers to it.

2. **Connect the GitHub repo to Pages.** Create/choose a Pages project with
   source `raghavraut/market-heatmap`, production branch `main`, and build
   output directory `public` (no build command). Cloudflare auto-detects the
   root `functions/` directory and `wrangler.toml`.

3. **Binding (optional).** The root `wrangler.toml` declares the `HEATMAP`
   binding for local development and direct Worker access. The Pages Functions
   do not use it — they call `https://heatmap-engine.raghavraut29.workers.dev`
   — so a missing Pages binding does not break the site. If you rename the
   Worker, update the `ENGINE` constant in both function files.

4. Open `https://market-heatmap.pages.dev/` — this is the screensaver by
   default. Add `?full=1` for the HUD and controls.

After changing the universe or refreshing `data/quotes_cache.json`, run
`python cloudflare/build_data.py`, commit, and redeploy the Worker.

## Local development

```sh
# terminal 1
cd cloudflare/worker && npx wrangler dev

# terminal 2
cd <repo-root> && npx wrangler pages dev public \
  --do HEATMAP=HeatmapEngine@heatmap-engine
```

## Limits to be aware of

A full refresh of 1,000 symbols needs **50 Yahoo requests** (their spark API
caps at 20 symbols per request) every 5 seconds. That is right at the Workers
Free plan's 50-subrequest and 10 ms CPU limits, and parsing ~3 MB of JSON per
sweep regularly will exceed the CPU allowance. **Workers Paid** (10,000
subrequests, 30 s CPU by default) is recommended for the 5 s cadence. If you
stay on Free, expect slower or throttled refreshes; the tiles keep their last
real prices rather than inventing data.

Yahoo Finance serves these quotes from a public endpoint. If it starts
throttling Cloudflare egress IPs, the engine logs the error and keeps the last
real prices on screen.

The engine seeds itself from the embedded cached real quotes on first start, so
the mosaic is populated immediately while the first live sweep completes.
