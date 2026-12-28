# US Equity Heatmap — live market terminal & ASCII screensaver

A full-screen canvas heatmap of 1,000 US listed stocks that doubles as an
animated screensaver alternating with truecolor WebGL terminal-character scenes.
Tile **area** follows market capitalisation, tile **colour** follows the day's
percentage move, every tile shows its ticker and **real last price**, and tiles
carry the company's transparent logo (no white circle backdrop). Nothing is
simulated: when a quote is unavailable the tile shows no price rather than a
made-up number.

Logos are baked into a local sprite atlas (`public/logos.png`, 998 of 1,000
transparent company logos in `64×64` cells) by `python build_logos.py`; the
running page makes no network requests for artwork. Re-run that script if the
universe changes.

## Run it

```bat
python server.py
```

Then open **http://localhost:8080/** (or the host/port you deploy it on).

No third-party Python packages are needed — the server uses only the standard
library (with HTTP `Range` / `206 Partial Content` streaming for video scenes).
`build_universe.py` only needs to be re-run if you want to rebuild the stock
universe; a ready-built `data/universe.json` is included.

### Screensaver mode & query options

The root page **`http://localhost:8080/`** is the screensaver. It:

- hides the HUD, legend and cursor completely;
- ignores hover tooltips and pinning;
- requests the Screen Wake Lock API so the display does not sleep (needs
  HTTPS or `localhost` and a supporting browser);
- applies subtle `±3 px` OLED micro-drift and respects `prefers-reduced-motion`;
- keeps its last real prices on screen when the market is closed;
- rotates through four truecolor WebGL ASCII scenes between heatmap intervals.

| URL | Effect |
|---|---|
| `/` | Screensaver (heatmap `30 s`, then each scene `10 s` with `2.4 s` live dissolve) |
| `/?full=1` | Heatmap only with interactive controls, hover tooltips, and pinning |
| `/?cycle=60` | Override heatmap interval in seconds (min `5`) |
| `/?scene=nyc` | Lock a single scene (`nyc`, `coast`, `cloud`, `beach`, or `heatmap`) |

Press `F` for fullscreen if your screensaver setup does not already do it.

## Rotating terminal-character scenes

Rendered in `public/scenes.js` via WebGL true 2-color ANSI terminal shaders on a
fixed **`3×5` physical-pixel** monospace grid (`gl.NEAREST`, auto-sorted by ink
density with a 64-entry `2×3` binary shape-matching LUT). Every pixel is
strictly `mix(cellBg, cellFg, glyphMask)` with zero continuous video or image
bleed behind the characters. Scenes keep playing live through the entire `2.4 s`
`cubic-bezier(0.45, 0, 0.55, 1)` dissolve back into the heatmap — video playback
is scaled to span the full slot plus fade-out so nothing freezes mid-transition.

Default playlist (`heatmap 30 s → scene 10 s`, repeating):

| Scene | Source | Style |
|---|---|---|
| `nyc` | `public/scenes/jpmorgan-nyc.mp4` | Single continuous 270 Park Ave sunset drone shot, true `3×5` 2-color ASCII (`~1.02×` in rotation, `0.85×` looping when locked) |
| `coast` | `public/scenes/coastal-waves.mp4` | Rolling turquoise surf & headland (lossless H.264 remux), true `3×5` 2-color ASCII (`~1.08×` in rotation, `0.45×` looping when locked) |
| `cloud` | `public/scenes/sunset-cloud.jpg` + `sunset-cloud-mask.png` | Non-repeating 3D billowing sunset cumulonimbus over a locked mountain ridge, `2×3` subcell FBO → true `3×5` 2-color ASCII |
| `beach` | `public/scenes/beach-waves.mp4` | Optical-flow-smoothed golden-hour cove waves (`1280×720`, `25 fps`, `12.8 s`), true `3×5` 2-color ASCII (`1.0×` in rotation and locked) |

## Refresh rate

Every quote in the universe is re-fetched **every 2 seconds** while the regular
session is open (6 s pre/post, 24 s when closed). The browser polls every 2 s
so a newly fetched price appears promptly. Tiles do not move when prices
change — only their colour, label and a brief flash change.

Tune with environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `SWEEP` | `2` | seconds per full-universe refresh in regular hours |
| `WORKERS` | `8` | concurrent quote requests per sweep |

Example: `PORT=9000 SWEEP=2 python server.py`.

## Hosting as a webpage

This is **not a static-only site**. Browsers cannot call Yahoo Finance directly
(CORS), so the Python process (or the Cloudflare Worker) is the data proxy and
must run wherever you host it — a small VPS, a home machine/NAS, or a platform
that runs Python (e.g. Render/Fly/Railway). Serve `public/` through `server.py`
as-is, or put it behind a reverse proxy and keep `/api/heatmap` pointed at this
process. Set `window.HEATMAP_API_BASE = 'https://your-api-host/'` before
`app.js` if the API lives on another origin and sends CORS headers.

For screensaver use over the network, HTTPS is recommended: it enables the
wake lock and avoids mixed-content blocking.

**Cloudflare (live):** https://market-heatmap.pages.dev/ — connected to this
repo; the root page is the screensaver, add `?full=1` for controls. The data
engine is the `heatmap-engine` Durable Object Worker (`2 s` fixed regular-hours
refresh). See [cloudflare/README.md](cloudflare/README.md) for deployment
details.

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
| `Space` | Pause/resume scene rotation (screensaver mode) |
| `←` / `→` | Skip to previous/next scene (screensaver mode) |
| `Esc` | Close tooltip / panel |
