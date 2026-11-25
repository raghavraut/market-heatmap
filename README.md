# US Equity Heatmap — live market terminal

A full-screen canvas heatmap of ~1,000 US listed stocks. Tile **area** follows
market capitalisation, tile **colour** follows the day's percentage move, and
every tile is labelled with its ticker and **real last price**, and large tiles
carry the company's real logo. Nothing is simulated: when a quote is
unavailable the tile simply shows no price rather than a made-up number.

Logos are baked into a local sprite atlas (`public/logos.png`, 955 real company
favicons) by `python build_logos.py`; the running page makes no network requests
for artwork. Re-run that script if the universe changes.

## Run it

```bat
python server.py
```

Then open **http://localhost:8080/** (or the host/port you deploy it on).

No third-party Python packages are needed — the server uses only the standard
library. `build_universe.py` only needs to be re-run if you want to rebuild the
stock universe; a ready-built `data/universe.json` is included.

### Screensaver URL

The default page is the screensaver. Open **`http://localhost:8080/`** and use
that page as your screensaver. Add `?full=1` when you want the controls back.
It:

- hides the HUD, legend and cursor completely;
- ignores hover tooltips and pinning;
- requests the Screen Wake Lock API so the display does not sleep (needs
  HTTPS or `localhost` and a supporting browser);
- keeps its last real prices on screen when the market is closed.

Press `F` for fullscreen if your screensaver setup does not already do it.

## Refresh rate

Every quote in the universe is re-fetched **every 5 seconds** while the regular
session is open (15 s pre/post, 60 s when closed). The browser polls every 2 s
so a newly fetched price appears promptly. Tiles do not move when prices
change — only their colour, label and a brief flash change.

Tune with environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `SWEEP` | `5` | seconds per full-universe refresh in regular hours |
| `WORKERS` | `8` | concurrent quote requests per sweep |

Example: `PORT=9000 SWEEP=5 python server.py`.

## Hosting as a webpage

This is **not a static-only site**. Browsers cannot call Yahoo Finance directly
(CORS), so the Python process is the data proxy and must run wherever you host
it — a small VPS, a home machine/NAS, or a platform that runs Python (e.g.
Render/Fly/Railway). Serve `public/` through `server.py` as-is, or put it behind
a reverse proxy and keep `/api/heatmap` pointed at this process. Set
`window.HEATMAP_API_BASE = 'https://your-api-host/'` before `app.js` if the API
lives on another origin and sends CORS headers.

For screensaver use over the network, HTTPS is recommended: it enables the
wake lock and avoids mixed-content blocking.

**Cloudflare (live):** https://market-heatmap.pages.dev/ — connected to this
private repo; the root page is the screensaver, add `?full=1` for controls.
The data engine is the `heatmap-engine` Durable Object Worker. See
[cloudflare/README.md](cloudflare/README.md) for deployment details.

## Data sources

- **Prices:** Yahoo Finance public chart/spark API (real trades, including
  extended hours). Cached real quotes are restored immediately on restart.
- **Universe:** NASDAQ screener — symbol, name, market cap, sector, industry.
- **Classification:** S&P 500 GICS constituents + NASDAQ industry taxonomy.

## Shortcuts

| Key | Action |
|---|---|
| `F` | Fullscreen |
| `H` | Hide/show the floating controls |
| `M` | Toggle true market-cap area (default compresses exponents for legibility) |
| `L` | Toggle sector/industry labels |
| `I` | Data and shortcuts panel |
| `Esc` | Close tooltip / panel |
