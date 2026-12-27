/* =====================================================================
   US Equity Heatmap — live terminal
   Canvas mosaic: hierarchical squarified treemap (sector > industry > stock)
   Tile area  ∝ market capitalisation
   Tile colour = daily % change
   Tile label  = ticker + REAL last price
   ===================================================================== */
(() => {
'use strict';

/* ------------------------------------------------------------------ */
/* state                                                               */
/* ------------------------------------------------------------------ */
const cv  = document.getElementById('cv');
const ctx = cv.getContext('2d', { alpha: false, desynchronized: true });
const sceneCv = document.getElementById('sceneCv');

const S = {
  universe: [],          // [{s,y,n,sec,ind,cap,r}]
  quotes: new Map(),     // y -> quote
  seq: 0,
  session: 'CLOSED',
  serverOffset: 0,
  newestTrade: 0,
  ready: 0,
  total: 0,
  dpr: 1, W: 0, H: 0, ui: 1,
  tiles: [],             // laid out tiles
  tileByY: new Map(),    // y -> tile (O(1) lookup for tick flashes)
  labels: [],            // sector / industry label bands
  hover: null,
  pinned: null,
  pinPos: { x: 0, y: 0 },
  flashes: new Map(),    // y -> {t, dir}
  capExp: 0.8,           // area compression exponent (M toggles to 1.0)
  showLabels: false,
  chromeHidden: false,
  dirty: true,
  baseDirty: true,
  lastFetchOk: 0,
  booted: false,
  pollMs: 2000,
  sweepSeconds: 5,
  targetCount: 0,
};

// Offscreen base mosaic cache so 60fps ambient screensaver animation only
// blits once and draws lightweight overlays (<2% CPU/GPU).
const baseCv = document.createElement('canvas');
const bctx = baseCv.getContext('2d', { alpha: false });

// The server refreshes every quote every 5 s during regular hours.  Poll a
// little faster than that so a newly fetched tick reaches the screen quickly.
const API_BASE = window.HEATMAP_API_BASE || '';
function apiUrl(path) {
  if (!API_BASE) return path;
  return API_BASE.replace(/\/?$/, '/') + path.replace(/^\//, '');
}
const POLL_MS = { REGULAR: 2000, PRE: 4000, POST: 4000, CLOSED: 10000 };
const qs = new URLSearchParams(location.search);
// The site's default view is the screensaver; ?full=1 restores the controls.
const SCREENSAVER = qs.has('screensaver') || qs.has('ss')
                 || (!qs.has('full') && !qs.has('normal'));
if (SCREENSAVER) document.body.classList.add('screensaver');
const reducedMotionMQ = window.matchMedia
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;
const ambientOn = () => SCREENSAVER && !(reducedMotionMQ && reducedMotionMQ.matches);
const driftPad = () => ambientOn() ? 4 : 0;

// Screensaver scene rotation: heatmap shows 30s (?cycle=N overrides), then each
// scene appears for 10s one after another (?scene=nyc locks one).
const PLAYLIST = ['heatmap', 'nyc', 'heatmap', 'coast', 'heatmap', 'cloud', 'heatmap', 'beach'];
const BASE_HEATMAP_MS = Math.max(5, Number(qs.get('cycle')) || 30) * 1000;
const FADE_MS = 2400; // matches #sceneCv CSS opacity transition
const SCENE_DUR_MS = {
  heatmap: BASE_HEATMAP_MS,
  nyc: 10000,   // plays smoothly across 10s slot + 2.4s fade-out (~1.02x, never freezes)
  coast: 10000, // plays smoothly across 10s slot + 2.4s fade-out (~1.08x, never freezes)
  cloud: 10000, // 10s non-repeating sunset cumulonimbus
  beach: 10000, // 10s aerial crescent bay
};
const currentDurMs = () => SCENE_DUR_MS[SCENE_STATE.current] || BASE_HEATMAP_MS;
const LOCK_SCENE = qs.get('scene');
const sceneEngine = SCREENSAVER && window.HEATMAP_SCENES && sceneCv
  ? window.HEATMAP_SCENES.createEngine(sceneCv)
  : null;
const SCENE_STATE = {
  idx: LOCK_SCENE && ['heatmap', 'nyc', 'coast', 'cloud', 'beach'].includes(LOCK_SCENE)
    ? Math.max(0, PLAYLIST.indexOf(LOCK_SCENE))
    : 0,
  current: LOCK_SCENE && ['heatmap', 'nyc', 'coast', 'cloud', 'beach'].includes(LOCK_SCENE)
    ? LOCK_SCENE
    : 'heatmap',
  paused: !!LOCK_SCENE,
  lastSwitch: performance.now(),
  sceneRaf: 0,
  sceneStart: performance.now(),
  fadeOut: null,   // outgoing scene stays live & moving throughout the 2.4s dissolve
  fadeTimer: 0,
};

const FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,"Helvetica Neue",Arial,sans-serif';
const f = (weight, size) => `${weight} ${size.toFixed(2)}px ${FONT}`;

// Pre-built logo atlas (real company favicons, no runtime network requests).
const LOGO = window.HEATMAP_LOGOS || { map: {}, size: 64, cols: 32 };
const atlas = new Image();
atlas.onload = () => { S.baseDirty = true; requestDraw(); };
atlas.src = 'logos.png';

/* ------------------------------------------------------------------ */
/* colour scale                                                        */
/* ------------------------------------------------------------------ */
const NEG = [[0,[43,48,54]],[0.30,[64,38,42]],[0.75,[104,38,42]],[1.50,[150,42,44]],[2.50,[196,47,47]],[4.00,[239,59,59]]];
const POS = [[0,[43,48,54]],[0.30,[34,60,45]],[0.75,[31,97,54]],[1.50,[31,140,63]],[2.50,[35,189,74]],[4.00,[42,224,90]]];
const NODATA = [20,24,28];

function ramp(stops, m) {
  m = Math.min(Math.abs(m), 4);
  for (let i = 1; i < stops.length; i++) {
    if (m <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i];
      const t = (m - a) / (b - a || 1);
      return [ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, ca[2] + (cb[2] - ca[2]) * t];
    }
  }
  return stops[stops.length - 1][1];
}
const colorFor = pct => pct == null ? NODATA : (pct >= 0 ? ramp(POS, pct) : ramp(NEG, pct));
const rgb = c => `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;

function relLum(c) {
  const g = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * g(c[0]) + 0.7152 * g(c[1]) + 0.0722 * g(c[2]);
}
/** white text unless dark text is decisively more readable */
function inkFor(c, pct) {
  const L = relLum(c);
  const cw = 1.05 / (L + 0.05);
  const cb = (L + 0.05) / 0.055;
  if (cb > cw * 1.25) return pct >= 0 ? [6, 22, 12] : [26, 6, 6];
  return [255, 255, 255];
}

/* ------------------------------------------------------------------ */
/* formatting                                                          */
/* ------------------------------------------------------------------ */
function fmtPrice(p) {
  if (p == null) return '—';
  if (p >= 10000) return '$' + p.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (p >= 1000)  return '$' + p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 1)     return '$' + p.toFixed(2);
  if (p >= 0.1)   return '$' + p.toFixed(3);
  return '$' + p.toFixed(4);
}
function fmtPct(p, digits = 2) {
  if (p == null || !Number.isFinite(p)) return '—';
  const r = Number(p.toFixed(digits));
  if (r === 0) return (0).toFixed(digits) + '%';
  return (r > 0 ? '+' : '') + r.toFixed(digits) + '%';
}
function fmtCap(v) {
  if (!v) return '—';
  if (v >= 1e12) return '$' + (v / 1e12).toFixed(2) + 'T';
  if (v >= 1e9)  return '$' + (v / 1e9).toFixed(1) + 'B';
  if (v >= 1e6)  return '$' + (v / 1e6).toFixed(0) + 'M';
  return '$' + v.toLocaleString('en-US');
}
function fmtVol(v) {
  if (!v) return '—';
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(0) + 'K';
  return String(v);
}
const etFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const etShort = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const etClock = t => etFmt.format(new Date(t));

/* ------------------------------------------------------------------ */
/* squarified treemap                                                  */
/* ------------------------------------------------------------------ */
function worst(row, sum, side) {
  let mx = -Infinity, mn = Infinity;
  for (const a of row) { if (a > mx) mx = a; if (a < mn) mn = a; }
  const s2 = sum * sum, d2 = side * side;
  return Math.max((d2 * mx) / s2, s2 / (d2 * mn));
}

/** items: [{v:number,...}] descending. returns rects in same order */
function squarify(items, rect) {
  const out = new Array(items.length);
  let total = 0;
  for (const it of items) total += it.v;
  if (!(total > 0) || rect.w <= 0 || rect.h <= 0) {
    for (let i = 0; i < items.length; i++) out[i] = { x: rect.x, y: rect.y, w: 0, h: 0 };
    return out;
  }
  const scale = (rect.w * rect.h) / total;
  const areas = items.map(it => Math.max(it.v * scale, 1e-9));
  let r = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  let i = 0;
  while (i < areas.length) {
    const side = Math.min(r.w, r.h);
    if (!(side > 0)) { for (let j = i; j < areas.length; j++) out[j] = { x: r.x, y: r.y, w: 0, h: 0 }; break; }
    let row = [areas[i]], sum = areas[i], j = i + 1;
    while (j < areas.length) {
      const w1 = worst(row, sum, side);
      const next = row.concat(areas[j]);
      const w2 = worst(next, sum + areas[j], side);
      if (w2 <= w1) { row = next; sum += areas[j]; j++; } else break;
    }
    const thick = sum / side;
    let off = 0;
    if (r.w >= r.h) {
      const ww = Math.min(thick, r.w);
      for (let k = i; k < j; k++) {
        const hh = areas[k] / thick;
        out[k] = { x: r.x, y: r.y + off, w: ww, h: hh };
        off += hh;
      }
      r.x += ww; r.w -= ww;
    } else {
      const hh = Math.min(thick, r.h);
      for (let k = i; k < j; k++) {
        const ww = areas[k] / thick;
        out[k] = { x: r.x + off, y: r.y, w: ww, h: hh };
        off += ww;
      }
      r.y += hh; r.h -= hh;
    }
    i = j;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* layout                                                              */
/* ------------------------------------------------------------------ */
function buildLayout() {
  const W = S.W, H = S.H;
  if (!W || !H || !S.universe.length) {
    S.tiles = []; S.tileByY = new Map(); S.labels = []; S.baseDirty = true;
    return;
  }

  const pad = driftPad();
  const LW = W + pad * 2, LH = H + pad * 2;
  const ui = S.ui = Math.max(0.72, Math.min(2.4, Math.min(W, H) / 1080));
  // adaptive density: keep tiles legible on any display, 300..1000 names
  const target = Math.max(300, Math.min(S.universe.length, Math.round((W * H) / (2600))));
  S.targetCount = target;
  const list = S.universe.slice(0, target);

  const sectorGap = Math.max(2, Math.round(2.5 * ui));
  const indGap    = Math.max(1, Math.round(1.6 * ui));
  const tileGap   = Math.max(1, Math.round(0.9 * ui));

  // group: sector -> industry -> stocks
  const sectors = new Map();
  for (const st of list) {
    let sec = sectors.get(st.sec);
    if (!sec) sectors.set(st.sec, sec = { name: st.sec, v: 0, inds: new Map() });
    let ind = sec.inds.get(st.ind);
    if (!ind) sec.inds.set(st.ind, ind = { name: st.ind, v: 0, items: [] });
    const w = Math.pow(Math.max(st.cap, 1e6), S.capExp);
    ind.v += w; sec.v += w;
    ind.items.push({ v: w, st });
  }
  const secArr = [...sectors.values()].sort((a, b) => b.v - a.v);
  const secRects = squarify(secArr, { x: 0, y: 0, w: LW, h: LH });

  const tiles = [], labels = [];
  const snap = v => Math.round(v * S.dpr) / S.dpr;

  secArr.forEach((sec, si) => {
    const R = secRects[si];
    let x = R.x + sectorGap / 2, y = R.y + sectorGap / 2;
    let w = R.w - sectorGap, h = R.h - sectorGap;
    if (w <= 2 || h <= 2) return;

    if (S.showLabels) {
      const band = Math.min(Math.max(13 * ui, h * 0.035), 24 * ui);
      if (w > 96 * ui && h > 66 * ui) {
        labels.push({ kind: 'sector', text: sec.name.toUpperCase(), x, y, w, h: band, ui });
        y += band; h -= band;
      }
    }
    const indArr = [...sec.inds.values()].sort((a, b) => b.v - a.v);
    const indRects = squarify(indArr, { x, y, w, h });

    indArr.forEach((ind, ii) => {
      const Q = indRects[ii];
      let ix = Q.x + indGap / 2, iy = Q.y + indGap / 2;
      let iw = Q.w - indGap, ih = Q.h - indGap;
      if (iw <= 2 || ih <= 2) return;
      if (S.showLabels && iw > 82 * ui && ih > 54 * ui) {
        const band = Math.min(Math.max(10 * ui, ih * 0.05), 15 * ui);
        labels.push({ kind: 'ind', text: ind.name, x: ix, y: iy, w: iw, h: band, ui });
        iy += band; ih -= band;
      }
      ind.items.sort((a, b) => b.v - a.v);
      const rects = squarify(ind.items, { x: ix, y: iy, w: iw, h: ih });
      ind.items.forEach((it, k) => {
        const T = rects[k];
        const tx = snap(T.x + tileGap / 2), ty = snap(T.y + tileGap / 2);
        const tw = snap(T.w - tileGap), th = snap(T.h - tileGap);
        if (tw < 1 || th < 1) return;
        const tile = { st: it.st, x: tx, y: ty, w: tw, h: th, sec: sec.name, ind: ind.name };
        typeTile(tile);
        tiles.push(tile);
      });
    });
  });

  S.tiles = tiles;
  S.tileByY = new Map(tiles.map(t => [t.st.y, t]));
  S.labels = labels;
  S.baseDirty = true;
  S.dirty = true;
}

/* -------- adaptive typography, computed once per layout ------------- */
function fitFont(text, weight, size, maxW) {
  ctx.font = f(weight, size);
  const w = ctx.measureText(text).width;
  if (w > maxW && w > 0) size = size * (maxW / w);
  return size;
}

function typeTile(t) {
  const pad = Math.max(1.5, Math.min(t.w, t.h) * 0.075);
  const aw = t.w - pad * 2, ah = t.h - pad * 2;
  const sym = t.st.s;
  t.mode = 0;
  t.logo = 0;
  t.logoTop = pad;
  t.textTop = pad;
  t.textH = ah;
  t.pad = pad;
  t.pxSize = 0;
  t.symSize = 0;
  t.pctSize = 0;
  t.priceLen = 0;
  t.labelIsPct = false;
  t.shortPct = false;
  if (aw < 6 || ah < 6) return;

  const q = S.quotes.get(t.st.y);
  const hasLogo = LOGO.map[sym] !== undefined;

  // Logo first: on small tiles the logo replaces the ticker; if tall enough,
  // place the daily % move cleanly underneath with zero overlap.
  if (hasLogo && t.w >= 24 && t.h >= 24) {
    if (t.w < 50 || t.h < 44) {
      t.mode = 4;
      if (q && t.h >= 34 && t.w >= 26) {
        const label = fmtPct(displayPct(q), 1);
        const gap = Math.max(1.5, Math.min(3, ah * 0.06));
        const maxPctH = Math.max(7, Math.min(11 * S.ui, ah * 0.30));
        let ps = Math.min(maxPctH, aw / (label.length * 0.56));
        ps = fitFont(label, 600, ps, aw);
        if (ps >= 5.2) {
          const textH = ps * 1.15;
          const ls = Math.min(aw * 0.88, ah - textH - gap, 46);
          if (ls >= 12) {
            const totalH = ls + gap + textH;
            const top = pad + (ah - totalH) / 2;
            t.logo = ls;
            t.logoTop = top;
            t.textTop = top + ls + gap;
            t.textH = textH;
            t.shortPct = true;
            t.pxSize = ps;
            t.priceLen = label.length;
            return;
          }
        }
      }
      const ls = Math.min(t.w * 0.64, t.h * 0.64, aw, ah, 48);
      if (ls >= 12) {
        t.logo = ls;
        t.logoTop = (t.h - ls) / 2;
        return;
      }
      t.mode = 0;
    }
  }

  // Medium & large tiles: compute text lines and reserve space for the logo
  // above so the entire [logo + text] stack stays centered and balanced.
  if (!q) {
    if (hasLogo && t.w >= 50 && t.h >= 44) {
      const gap = 3;
      const maxLogo = Math.min(t.w * 0.34, t.h * 0.36, 70);
      const minText = 11;
      if (ah - minText - gap >= 14) {
        t.logo = Math.min(maxLogo, ah - minText - gap);
        t.textH = Math.max(minText, ah - t.logo - gap);
      }
    }
    let sz = Math.min(t.textH * 0.78, aw / (sym.length * 0.60), 16 * S.ui);
    sz = fitFont(sym, 700, sz, aw);
    if (t.logo) {
      const gap = 3;
      const totalH = t.logo + gap + sz;
      t.logoTop = pad + (ah - totalH) / 2;
      t.textTop = t.logoTop + t.logo + gap;
      t.textH = sz;
    }
    t.mode = sz >= 5.2 ? 1 : 0;
    t.symSize = sz;
    return;
  }

  const pct = displayPct(q);
  // Medium squares show the day's move; large squares show real last price.
  t.labelIsPct = t.w < 78 || t.h < 68;
  const labelStr = t.labelIsPct
    ? fmtPct(pct, 2)
    : fmtPrice(displayPrice(q));
  t.priceLen = labelStr.length;

  // Decide logo reservation first so hero tiles don't lose their % line.
  const canLogo = hasLogo && t.w >= 50 && t.h >= 44;
  const showPct = !t.labelIsPct && aw >= 56 && ah >= 54;
  let gap = canLogo ? Math.max(2, Math.min(6, ah * 0.04)) : 0;
  if (canLogo) {
    const share = showPct ? 0.30 : 0.34;
    const minText = showPct ? Math.min(36, ah * 0.62) : (ah >= 38 ? 20 : 12);
    const maxLogo = Math.min(t.w * 0.34, t.h * share, 72);
    const room = ah - minText - gap;
    if (room >= 14) {
      t.logo = Math.min(maxLogo, room);
      t.textH = Math.max(10, ah - t.logo - gap);
    } else {
      gap = 0;
    }
  }

  const vh = t.textH;
  const twoLine = vh >= 18 && aw >= 24;
  if (!twoLine) {
    let sz = Math.min(vh * 0.82, aw / (sym.length * 0.60), 16 * S.ui);
    sz = fitFont(sym, 700, sz, aw);
    if (sz < 5.2) {
      if (t.logo >= 12) { t.mode = 4; t.logoTop = (t.h - t.logo) / 2; return; }
      t.mode = 0; t.logo = 0; return;
    }
    if (t.logo) {
      const totalH = t.logo + gap + sz;
      t.logoTop = pad + (ah - totalH) / 2;
      t.textTop = t.logoTop + t.logo + gap;
      t.textH = sz;
    }
    t.mode = 1; t.symSize = sz;
    return;
  }

  const usePct = showPct && vh >= 30;
  const rows = usePct ? 2.75 : 2.02;
  let symSize = Math.min(vh / rows, aw / (sym.length * 0.585), 46 * S.ui);
  symSize = fitFont(sym, 700, symSize, aw);
  let pxSize = symSize * 0.78;
  pxSize = fitFont(labelStr, 600, pxSize, aw);
  let pctSize = 0;
  if (usePct) {
    const pctStr = fmtPct(pct, 2);
    pctSize = Math.max(6, Math.min(symSize * 0.54, vh * 0.24));
    pctSize = fitFont(pctStr, 600, pctSize, aw);
  }
  if (pxSize < 5.2) {
    let sz = Math.min(vh * 0.8, aw / (sym.length * 0.60), 16 * S.ui);
    sz = fitFont(sym, 700, sz, aw);
    if (t.logo) {
      const totalH = t.logo + gap + sz;
      t.logoTop = pad + (ah - totalH) / 2;
      t.textTop = t.logoTop + t.logo + gap;
      t.textH = sz;
    }
    t.mode = sz >= 5.2 ? 1 : 0; t.symSize = sz; t.pxSize = 0;
    return;
  }
  const effectivePct = usePct && pctSize >= 5.5;
  t.mode = effectivePct ? 3 : 2;
  t.symSize = symSize;
  t.pxSize = pxSize;
  t.pctSize = effectivePct ? pctSize : 0;
  if (t.logo) {
    const lineGap = symSize * 0.14;
    const textBlock = symSize + lineGap + pxSize + (effectivePct ? lineGap * 0.6 + pctSize : 0);
    const totalH = t.logo + gap + textBlock;
    t.logoTop = pad + Math.max(0, (ah - totalH) / 2);
    t.textTop = t.logoTop + t.logo + gap;
    t.textH = textBlock;
  }
}

/* ------------------------------------------------------------------ */
/* price selection (real trades only)                                  */
/* ------------------------------------------------------------------ */
function displayPrice(q) {
  if (!q) return null;
  if ((S.session === 'PRE' || S.session === 'POST') && q.ep != null && q.et > q.t) return q.ep;
  return q.p;
}
function displayPct(q) {
  if (!q) return null;
  if ((S.session === 'PRE' || S.session === 'POST') && q.ep != null && q.et > q.t && q.pc) {
    return (q.ep / q.pc - 1) * 100;
  }
  if (q.dp != null) return q.dp;
  if (q.pc) return (q.p / q.pc - 1) * 100;
  return null;
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = window.innerWidth, h = window.innerHeight;
  const pad = driftPad();
  const bw = Math.round((w + pad * 2) * dpr);
  const bh = Math.round((h + pad * 2) * dpr);
  if (w === S.W && h === S.H && dpr === S.dpr && baseCv.width === bw && baseCv.height === bh) return;
  S.dpr = dpr; S.W = w; S.H = h;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  cv.style.width = w + 'px';
  cv.style.height = h + 'px';
  baseCv.width = bw;
  baseCv.height = bh;
  if (sceneEngine) sceneEngine.resize(w, h, dpr);
  buildLayout();
  draw();
}

function roundRect(c, x, y, w, h, r) {
  if (r <= 0.4) { c.beginPath(); c.rect(x, y, w, h); return; }
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function drawTile(c, t, q, allowRetype) {
  const pct = q ? displayPct(q) : null;
  const col = q ? colorFor(pct) : NODATA;
  const r = Math.min(2.5, Math.min(t.w, t.h) * 0.06);

  roundRect(c, t.x, t.y, t.w, t.h, r);
  c.fillStyle = rgb(col);
  c.fill();

  if (t.mode === 0) {
    if (t.w > 6 && t.h > 6 && q) {
      c.strokeStyle = 'rgba(255,255,255,.045)';
      c.lineWidth = 1;
      c.stroke();
    }
    return;
  }

  const ink = q ? inkFor(col, pct) : [150, 160, 170];
  const cx = t.x + t.w / 2;
  const cy = t.y + (t.textTop !== undefined ? t.textTop + t.textH / 2 : t.h / 2);

  if (t.logo && atlas.complete && atlas.naturalWidth) {
    const idx = LOGO.map[t.st.s];
    if (idx !== undefined) {
      const cell = LOGO.size || 64, cols = LOGO.cols || 32;
      const d = t.logo;
      const ly = t.y + (t.logoTop !== undefined ? t.logoTop : (t.pad || 2));
      // Transparent logo cell with no baked background disc.
      c.drawImage(atlas, (idx % cols) * cell, Math.floor(idx / cols) * cell,
                  cell, cell, cx - d / 2, ly, d, d);
    }
  }

  if (t.mode === 1) {
    c.font = f(700, t.symSize);
    c.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},${q ? 0.95 : 0.4})`;
    c.fillText(t.st.s, cx, cy);
  } else if (t.mode === 4) {
    // Small squares: logo + daily move, no ticker or price.
    if (t.pxSize && q) {
      const label = fmtPct(displayPct(q), 1);
      c.font = f(600, t.pxSize);
      c.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},.90)`;
      c.fillText(label, cx, t.y + t.textTop + t.textH / 2);
    }
  } else {
    const label = t.labelIsPct
      ? fmtPct(pct, 2)
      : (q ? fmtPrice(displayPrice(q)) : null);
    if (allowRetype && label && label.length !== t.priceLen) typeTile(t);
    const hasLabel = !!(label && t.pxSize);
    const gap = t.symSize * 0.14;
    const totalH = t.symSize
      + (hasLabel ? gap + t.pxSize : 0)
      + (hasLabel && t.mode === 3 ? gap * 0.6 + t.pctSize : 0);
    let y = cy - totalH / 2 + t.symSize / 2;

    c.font = f(700, t.symSize);
    c.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},${q ? .97 : .4})`;
    c.fillText(t.st.s, cx, y);

    if (hasLabel) {
      y += t.symSize / 2 + gap + t.pxSize / 2;
      c.font = f(600, t.pxSize);
      c.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},.88)`;
      c.fillText(label, cx, y);
      if (t.mode === 3 && pct != null) {
        y += t.pxSize / 2 + gap * 0.6 + t.pctSize / 2;
        c.font = f(600, t.pctSize);
        c.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},.72)`;
        c.fillText(fmtPct(pct, 2), cx, y);
      }
    }
  }

  // extended-hours marker
  if (q && q.ep != null && q.et > q.t && (S.session === 'PRE' || S.session === 'POST') && t.w > 34 && t.h > 24) {
    c.fillStyle = 'rgba(245,158,11,.85)';
    c.beginPath();
    c.arc(t.x + t.w - 5.5, t.y + 5.5, 1.9, 0, 6.2832);
    c.fill();
  }
}

function drawBase() {
  const pad = driftPad();
  const LW = S.W + pad * 2, LH = S.H + pad * 2;
  bctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  bctx.fillStyle = '#07090b';
  bctx.fillRect(0, 0, LW, LH);
  bctx.textAlign = 'center';
  bctx.textBaseline = 'middle';

  const tiles = S.tiles;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    drawTile(bctx, t, S.quotes.get(t.st.y), true);
  }

  // group labels
  if (S.showLabels) {
    for (const L of S.labels) {
      if (L.kind === 'sector') {
        const size = Math.min(L.h * 0.64, 15 * L.ui);
        bctx.font = f(700, size);
        if ('letterSpacing' in bctx) bctx.letterSpacing = (1.6 * L.ui).toFixed(1) + 'px';
        bctx.fillStyle = 'rgba(235,242,248,.86)';
        bctx.textAlign = 'center';
        let txt = L.text;
        if (bctx.measureText(txt).width > L.w - 8) {
          while (txt.length > 3 && bctx.measureText(txt + '…').width > L.w - 8) txt = txt.slice(0, -1);
          txt += '…';
        }
        bctx.fillText(txt, L.x + L.w / 2, L.y + L.h / 2);
        if ('letterSpacing' in bctx) bctx.letterSpacing = '0px';
      } else {
        const size = Math.min(L.h * 0.72, 11.5 * L.ui);
        bctx.font = f(600, size);
        bctx.fillStyle = 'rgba(218,228,238,.72)';
        bctx.textAlign = 'left';
        let txt = L.text;
        if (bctx.measureText(txt).width > L.w - 5) {
          while (txt.length > 3 && bctx.measureText(txt + '…').width > L.w - 5) txt = txt.slice(0, -1);
          txt += '…';
        }
        bctx.fillText(txt, L.x + 2.5, L.y + L.h / 2);
      }
    }
    bctx.textAlign = 'center';
  }
  S.baseDirty = false;
}

function draw() {
  if (!S.W || !S.H) return;
  const now = performance.now();
  if (S.baseDirty) drawBase();

  const ambient = ambientOn() && S.tiles.length > 0;
  const pad = driftPad();
  // Calm Lissajous pixel-drift for OLED / monitor burn-in protection.
  const dx = ambient ? Math.sin(now * 0.000072) * 3.0 : 0;
  const dy = ambient ? Math.cos(now * 0.000051) * 3.0 : 0;
  const ox = -pad + dx, oy = -pad + dy;

  ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  ctx.fillStyle = '#07090b';
  ctx.fillRect(0, 0, S.W, S.H);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.save();
  ctx.translate(ox, oy);

  // 1) Blit cached static mosaic (0.2ms GPU copy).
  ctx.drawImage(baseCv, 0, 0, S.W + pad * 2, S.H + pad * 2);

  // 2) Live tick flashes (real quote updates only — no random popping).
  let flashing = false;
  if (S.flashes.size) {
    for (const [y, fl] of S.flashes) {
      const age = now - fl.t;
      if (age >= 620) { S.flashes.delete(y); continue; }
      const t = S.tileByY.get(y);
      if (!t) { S.flashes.delete(y); continue; }
      flashing = true;
      const r = Math.min(2.5, Math.min(t.w, t.h) * 0.06);
      const a = (1 - age / 620) * 0.62;
      ctx.strokeStyle = fl.dir > 0 ? `rgba(190,255,210,${a})` : `rgba(255,205,205,${a})`;
      ctx.lineWidth = 1.8;
      roundRect(ctx, t.x + 0.9, t.y + 0.9, t.w - 1.8, t.h - 1.8, r);
      ctx.stroke();
    }
  }

  // 3) Hover / pin outline (?full=1).
  const hi = S.hover || S.pinned;
  if (hi) {
    ctx.strokeStyle = 'rgba(255,255,255,.92)';
    ctx.lineWidth = 1.8;
    roundRect(ctx, hi.x + 0.9, hi.y + 0.9, hi.w - 1.8, hi.h - 1.8, 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,.5)';
    ctx.lineWidth = 1;
    roundRect(ctx, hi.x - 0.5, hi.y - 0.5, hi.w + 1, hi.h + 1, 2.5);
    ctx.stroke();
  }

  ctx.restore();

  S.dirty = false;
  if (!document.hidden && SCENE_STATE.current === 'heatmap' && (flashing || ambient)) requestDraw();
}

function showScene(name) {
  const prev = SCENE_STATE.current;
  SCENE_STATE.current = name;
  SCENE_STATE.lastSwitch = performance.now();
  if (SCENE_STATE.fadeTimer) { clearTimeout(SCENE_STATE.fadeTimer); SCENE_STATE.fadeTimer = 0; }
  if (name === 'heatmap' || !sceneEngine) {
    sceneCv.classList.remove('show');
    requestDraw();
    if (prev !== 'heatmap' && sceneEngine) {
      // Keep rendering & playing the outgoing scene until the dissolve completes
      // so videos/clouds/waves NEVER freeze mid-transition into the heatmap.
      SCENE_STATE.fadeOut = prev;
      ensureSceneLoop();
      SCENE_STATE.fadeTimer = setTimeout(() => {
        SCENE_STATE.fadeTimer = 0;
        if (SCENE_STATE.current !== 'heatmap') return;
        SCENE_STATE.fadeOut = null;
        if (SCENE_STATE.sceneRaf) { cancelAnimationFrame(SCENE_STATE.sceneRaf); SCENE_STATE.sceneRaf = 0; }
        if (sceneEngine.setActive) sceneEngine.setActive('heatmap', 0, false);
      }, FADE_MS + 150);
    } else {
      SCENE_STATE.fadeOut = null;
      if (SCENE_STATE.sceneRaf) { cancelAnimationFrame(SCENE_STATE.sceneRaf); SCENE_STATE.sceneRaf = 0; }
      if (sceneEngine && sceneEngine.setActive) sceneEngine.setActive('heatmap', 0, false);
    }
    return;
  }
  SCENE_STATE.fadeOut = null;
  if (sceneEngine.setActive) {
    // Include fade-out duration (+small buffer) so video never hits end before invisible
    const visibleMs = (SCENE_DUR_MS[name] || BASE_HEATMAP_MS) + (LOCK_SCENE ? 0 : FADE_MS + 400);
    sceneEngine.setActive(name, visibleMs, !!LOCK_SCENE);
  }
  SCENE_STATE.sceneStart = performance.now();
  sceneCv.classList.add('show');
  ensureSceneLoop();
}

function stepScene(delta) {
  if (!sceneEngine) return;
  SCENE_STATE.idx = (SCENE_STATE.idx + delta + PLAYLIST.length) % PLAYLIST.length;
  const next = PLAYLIST[SCENE_STATE.idx];
  showScene(sceneEngine.isReady(next) ? next : 'heatmap');
}

function ensureSceneLoop() {
  if (SCENE_STATE.sceneRaf || !sceneEngine || document.hidden) return;
  const tick = now => {
    SCENE_STATE.sceneRaf = 0;
    if (document.hidden) return;
    const active = SCENE_STATE.current !== 'heatmap' ? SCENE_STATE.current : SCENE_STATE.fadeOut;
    if (!active) return;
    sceneEngine.render(active, (now - SCENE_STATE.sceneStart) * 0.001);
    SCENE_STATE.sceneRaf = requestAnimationFrame(tick);
  };
  SCENE_STATE.sceneRaf = requestAnimationFrame(tick);
}

let rafPending = false;
function requestDraw() {
  if (rafPending || document.hidden) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; draw(); });
}

/* ------------------------------------------------------------------ */
/* hit testing + tooltip                                               */
/* ------------------------------------------------------------------ */
const tip = document.getElementById('tip');

function tileAt(x, y) {
  const T = S.tiles;
  for (let i = T.length - 1; i >= 0; i--) {
    const t = T[i];
    if (x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h) return t;
  }
  return null;
}

function showTip(t, mx, my) {
  const st = t.st, q = S.quotes.get(st.y);
  const pct = q ? displayPct(q) : null;
  const px = q ? displayPrice(q) : null;
  const cls = pct == null ? 'flat' : pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  const chgRaw = q && q.pc ? (px - q.pc) : null;
  const chg = chgRaw != null && Math.abs(chgRaw) < 0.005 ? 0 : chgRaw;
  const ext = q && q.ep != null && q.et > q.t && (S.session === 'PRE' || S.session === 'POST');
  const tradeTs = q ? (ext ? q.et : q.t) : 0;

  tip.innerHTML = `
    <div class="head"><span class="sym">${escapeHtml(st.s)}</span><span class="ex">${escapeHtml(q?.ex || '')}</span></div>
    <div class="name">${escapeHtml(st.n)}</div>
    <div class="px">
      <span class="price">${q ? fmtPrice(px) : 'no data'}</span>
      ${q && pct != null ? `<span class="chg ${cls}">${chg != null ? (chg > 0 ? '+' : '') + chg.toFixed(2) + ' ' : ''}(${fmtPct(pct, 2)})</span>` : ''}
    </div>
    <div class="grid">
      <span class="k">Prev close</span><span class="v">${q?.pc ? fmtPrice(q.pc) : '—'}</span>
      <span class="k">Day range</span><span class="v">${q?.lo && q?.hi ? fmtPrice(q.lo) + ' – ' + fmtPrice(q.hi) : '—'}</span>
      <span class="k">Volume</span><span class="v">${fmtVol(q?.v)}</span>
      <span class="k">Market cap</span><span class="v">${fmtCap(st.cap)}</span>
      <span class="k">${ext ? 'Ext. hours trade' : 'Last trade'}</span><span class="v">${tradeTs ? etShort.format(new Date(tradeTs * 1000)) + ' ET' : '—'}</span>
    </div>
    <div class="cls"><b>${escapeHtml(st.sec)}</b> › ${escapeHtml(st.ind)}</div>`;
  tip.classList.add('show');
  const r = tip.getBoundingClientRect();
  let x = mx + 16, y = my + 16;
  if (x + r.width > S.W - 8) x = mx - r.width - 16;
  if (y + r.height > S.H - 8) y = my - r.height - 16;
  tip.style.left = Math.max(8, x) + 'px';
  tip.style.top = Math.max(8, y) + 'px';
}
function hideTip() { tip.classList.remove('show'); }
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

let mouse = { x: -1, y: -1 };
cv.addEventListener('mousemove', e => {
  if (SCREENSAVER) return;
  mouse.x = e.clientX; mouse.y = e.clientY;
  wake();
  if (S.pinned) return;
  const t = tileAt(mouse.x, mouse.y);
  if (t !== S.hover) { S.hover = t; requestDraw(); }
  if (t) showTip(t, mouse.x, mouse.y); else hideTip();
});
cv.addEventListener('mouseleave', () => {
  if (S.pinned) return;
  S.hover = null; hideTip(); requestDraw();
});
cv.addEventListener('click', e => {
  if (SCREENSAVER) return;
  const t = tileAt(e.clientX, e.clientY);
  if (S.pinned && S.pinned === t) { S.pinned = null; S.hover = t; }
  else if (t) { S.pinned = t; S.hover = t; S.pinPos = { x: e.clientX, y: e.clientY }; showTip(t, e.clientX, e.clientY); }
  else { S.pinned = null; S.hover = null; hideTip(); }
  requestDraw();
});
window.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (k === 'f') { toggleFullscreen(); }
  else if (k === 'h') {
    S.chromeHidden = !S.chromeHidden;
    if (S.chromeHidden) { clearTimeout(wakeTimer); document.body.classList.remove('awake'); }
    else wake();
  }
  else if (k === 'm') { S.capExp = S.capExp === 1 ? 0.8 : 1; buildLayout(); requestDraw(); }
  else if (k === 'l') { S.showLabels = !S.showLabels; buildLayout(); requestDraw(); }
  else if (k === 'i') { toggleInfo(); }
  else if (k === 'escape') { S.pinned = null; S.hover = null; hideTip(); document.getElementById('info').classList.remove('show'); requestDraw(); }
  else if (SCREENSAVER && sceneEngine && k === ' ') { e.preventDefault(); SCENE_STATE.paused = !SCENE_STATE.paused; }
  else if (SCREENSAVER && sceneEngine && e.key === 'ArrowRight') { stepScene(1); }
  else if (SCREENSAVER && sceneEngine && e.key === 'ArrowLeft') { stepScene(-1); }
});

/* ------------------------------------------------------------------ */
/* chrome                                                              */
/* ------------------------------------------------------------------ */
let wakeTimer = null;
function wake(force) {
  if (S.chromeHidden && !force) { document.body.classList.remove('awake'); return; }
  document.body.classList.add('awake');
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(() => {
    if (!document.getElementById('info').classList.contains('show')) document.body.classList.remove('awake');
  }, 2600);
}
window.addEventListener('mousemove', () => wake());
window.addEventListener('touchstart', () => wake(), { passive: true });

// Hide the pointer on an unattended screen without touching the mosaic.
let idleTimer = null;
function markActive() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => document.body.classList.add('idle'), 2200);
}
window.addEventListener('mousemove', markActive, { passive: true });
window.addEventListener('touchstart', markActive, { passive: true });
markActive();

// Keep the display awake in screensaver mode (requires a secure context).
let wakeLock = null;
async function acquireWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; }, { once: true });
  } catch (_) { /* unsupported or non-https host: harmless */ }
}
acquireWakeLock();
window.addEventListener('focus', acquireWakeLock);

function toggleInfo() {
  const el = document.getElementById('info');
  el.classList.toggle('show');
  document.getElementById('infoBtn').classList.toggle('on', el.classList.contains('show'));
  if (el.classList.contains('show')) { document.body.classList.add('awake'); clearTimeout(wakeTimer); }
  else wake();
}
document.getElementById('infoBtn').addEventListener('click', toggleInfo);

function toggleFullscreen() {
  if (!document.fullscreenElement) (document.documentElement.requestFullscreen || (() => {})).call(document.documentElement);
  else document.exitFullscreen();
}
document.getElementById('fsBtn').addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', () => {
  const on = !!document.fullscreenElement;
  document.getElementById('fsBtn').classList.toggle('on', on);
  document.getElementById('fsIcon').innerHTML = on
    ? '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'
    : '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>';
  setTimeout(resize, 60);
});

const stateDot = document.getElementById('stateDot');

function updateHud() {
  // Session text is intentionally not shown — the dot alone is the indicator.
  stateDot.className = 'dot ' + (S.session === 'REGULAR' ? 'live' : S.session === 'PRE' || S.session === 'POST' ? 'pre' : 'closed');
  const shown = S.tiles.length;
  document.getElementById('count').textContent =
    S.ready < S.total ? `${S.ready}/${S.total} quotes` : `${shown} stocks`;
  document.getElementById('iTrade').textContent = S.newestTrade ? etShort.format(new Date(S.newestTrade * 1000)) + ' ET' : '—';
  document.getElementById('iShown').textContent = `${shown} / ${S.total}`;
  document.getElementById('iReady').textContent = `${S.ready} / ${S.total}`;
  const baseSweep = S.sweepSeconds || 5;
  const ratio = baseSweep / 5;
  const extSweep = Math.round(Math.max(5, 15 * ratio));
  const rateLbl = S.session === 'REGULAR' ? `${baseSweep} s` : S.session === 'CLOSED' ? 'idle' : `${extSweep} s`;
  document.getElementById('rate').textContent = rateLbl;
  document.getElementById('iRate').textContent = S.session === 'REGULAR'
    ? `${S.total} quotes / ${baseSweep} s`
    : S.session === 'CLOSED' ? 'idle — last real prices' : `${extSweep} s`;
  const cadenceEl = document.getElementById('iCadence');
  if (cadenceEl) cadenceEl.textContent = `${baseSweep} seconds`;
  const prog = document.getElementById('progress');
  const p = S.total ? S.ready / S.total : 0;
  prog.style.width = (p * 100).toFixed(1) + '%';
  prog.style.opacity = p >= 1 ? '0' : '1';
}
setInterval(() => { document.getElementById('clock').textContent = etClock(Date.now()) + ' ET'; }, 1000);
document.getElementById('clock').textContent = etClock(Date.now()) + ' ET';

/* ------------------------------------------------------------------ */
/* data feed                                                           */
/* ------------------------------------------------------------------ */
const boot = document.getElementById('boot');
const bootMsg = document.getElementById('bootMsg');
const bootFill = document.getElementById('bootFill');
const bootErr = document.getElementById('bootErr');

let pollTimer = null;
let pollInFlight = false;

async function poll() {
  if (document.hidden || pollInFlight) { schedule(); return; }
  pollInFlight = true;
  clearTimeout(pollTimer);
  pollTimer = null;
  let immediate = false;
  try {
    const r = await fetch(apiUrl(`api/heatmap?since=${S.seq}`), { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    immediate = applyData(d) === true;
    S.lastFetchOk = Date.now();
    document.getElementById('offline').classList.remove('show');
  } catch (err) {
    if (S.booted) {
      document.getElementById('offline').classList.add('show');
      document.getElementById('offlineTxt').textContent = 'Feed interrupted — showing last real prices';
    } else {
      bootErr.textContent = 'Cannot reach the market data service. Retrying…';
    }
  } finally {
    pollInFlight = false;
  }
  schedule(immediate ? 50 : undefined);
}
function schedule(delayOverride) {
  clearTimeout(pollTimer);
  const base = POLL_MS[S.session] || POLL_MS.CLOSED;
  S.pollMs = delayOverride !== undefined ? delayOverride : (S.ready < S.total ? 1000 : base);
  pollTimer = setTimeout(poll, S.pollMs);
}

function applyData(d) {
  const full = !!d.universe;
  if (!full && d.seq < S.seq) {
    // Server restarted with a lower sequence: keep existing screen intact and
    // request a fresh full snapshot immediately instead of wiping to blank.
    S.seq = 0;
    return true;
  }
  if (full) {
    S.universe = d.universe || [];
    S.quotes.clear();
    S.seq = 0;
  }
  S.session = d.state;
  S.total = d.total;
  S.ready = d.ready;
  S.newestTrade = d.newestTrade;
  S.serverOffset = d.serverTime * 1000 - Date.now();
  if (d.engine && Number.isFinite(d.engine.sweepSeconds)) S.sweepSeconds = d.engine.sweepSeconds;

  const now = performance.now();
  let changed = 0;
  for (const q of d.quotes) {
    const prev = S.quotes.get(q.y);
    if (prev && prev.p !== q.p) {
      const t = S.tileByY.get(q.y);
      if (t && t.w > 22) S.flashes.set(q.y, { t: now, dir: q.p > prev.p ? 1 : -1 });
    }
    S.quotes.set(q.y, q);
    changed++;
  }
  S.seq = d.seq;

  if (full) { buildLayout(); }
  else if (changed) {
    // Re-run typography only when a quote first arrives or label length changes.
    for (const t of S.tiles) {
      const q = S.quotes.get(t.st.y);
      if (!q) continue;
      if (t.mode === 4) {
        const short = fmtPct(displayPct(q), 1);
        if (!t.pxSize || short.length !== t.priceLen) typeTile(t);
        continue;
      }
      const pct = displayPct(q);
      const label = t.labelIsPct ? fmtPct(pct, 2) : fmtPrice(displayPrice(q));
      if (t.mode === 0 || t.mode === 1 || label.length !== t.priceLen) typeTile(t);
    }
    S.baseDirty = true;
  }

  if (!S.booted) {
    const p = S.total ? S.ready / S.total : 0;
    bootFill.style.width = (p * 100).toFixed(1) + '%';
    bootMsg.textContent = S.ready ? `Loading real market prices… ${S.ready} / ${S.total}` : 'Connecting to market data…';
    if (S.ready >= Math.min(60, S.total)) {
      S.booted = true;
      boot.classList.add('gone');
      setTimeout(() => boot.remove(), 600);
      wake();
    }
  }
  updateHud();
  if (S.pinned) showTip(S.pinned, S.pinPos.x, S.pinPos.y);
  else if (S.hover) showTip(S.hover, mouse.x, mouse.y);
  requestDraw();
  return false;
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */
let resizeRaf = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(resize);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    // Nothing is being drawn — stop both the poll loop and the wake lock.
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    if (SCENE_STATE.sceneRaf) { cancelAnimationFrame(SCENE_STATE.sceneRaf); SCENE_STATE.sceneRaf = 0; }
  } else {
    acquireWakeLock();
    poll();
    if (SCENE_STATE.current !== 'heatmap' || SCENE_STATE.fadeOut) ensureSceneLoop();
    else requestDraw();
  }
});
if (reducedMotionMQ && reducedMotionMQ.addEventListener) {
  reducedMotionMQ.addEventListener('change', () => { resize(); requestDraw(); });
}
window.addEventListener('pagehide', () => {
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
});

resize();
if (SCREENSAVER && sceneEngine && SCENE_STATE.current !== 'heatmap') {
  showScene(SCENE_STATE.current);
}
poll();
setInterval(() => {
  if (SCREENSAVER && sceneEngine && !SCENE_STATE.paused && !document.hidden && S.booted) {
    if (performance.now() - SCENE_STATE.lastSwitch >= currentDurMs()) stepScene(1);
  }
}, 500);
setInterval(() => { if (S.flashes.size) requestDraw(); }, 120);
// session label can flip without a server round-trip
setInterval(() => {
  updateHud();
}, 30000);

})();
