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
  labels: [],            // sector / industry label bands
  hover: null,
  pinned: null,
  flashes: new Map(),    // symbol -> {t, dir}
  capExp: 0.8,           // area compression exponent (M toggles to 1.0)
  showLabels: true,
  chromeHidden: false,
  dirty: true,
  animating: false,
  lastFetchOk: 0,
  booted: false,
  pollMs: 2000,
  targetCount: 0,
};

// The server refreshes every quote every 5 s during regular hours.  Poll a
// little faster than that so a newly fetched tick reaches the screen quickly.
const API_BASE = window.HEATMAP_API_BASE || '';
const POLL_MS = { REGULAR: 2000, PRE: 4000, POST: 4000, CLOSED: 10000 };
const qs = new URLSearchParams(location.search);
// The site's default view is the screensaver; ?full=1 restores the controls.
const SCREENSAVER = qs.has('screensaver') || qs.has('ss')
                 || (!qs.has('full') && !qs.has('normal'));
if (SCREENSAVER) document.body.classList.add('screensaver');

const FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,"Helvetica Neue",Arial,sans-serif';
const f = (weight, size) => `${weight} ${size.toFixed(2)}px ${FONT}`;

// Pre-built logo atlas (real company favicons, no runtime network requests).
const LOGO = window.HEATMAP_LOGOS || { map: {}, size: 64, cols: 32 };
const atlas = new Image();
atlas.onload = () => requestDraw();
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
  if (!W || !H || !S.universe.length) { S.tiles = []; S.labels = []; return; }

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
  const secRects = squarify(secArr, { x: 0, y: 0, w: W, h: H });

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
  S.labels = labels;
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
  t.textTop = pad;
  t.textH = ah;
  t.pad = pad;
  t.pxSize = 0;
  if (aw < 6 || ah < 6) return;

  const q = S.quotes.get(t.st.y);

  // Logo first: on a small square it replaces the ticker entirely.
  if (LOGO.map[sym] !== undefined && t.w >= 24 && t.h >= 24) {
    let ls = Math.min(t.w * 0.62, t.h * 0.62, 110);
    if (ls >= 12) {
      if (t.w < 50 || t.h < 44) {
        t.logo = ls; t.mode = 4;
        // Keep the day's move on small squares — just drop the ticker/price.
        if (q && t.h >= 34 && t.w >= 26) {
          const p = displayPct(q);
          const label = p == null ? '—' : (p >= 0 ? '+' : '') + p.toFixed(1) + '%';
          t.shortPct = true;
          t.textH = Math.max(8, ah - ls - 2);
          t.textTop = pad + ls + 2;
          let ps = Math.min(t.textH * 0.9, aw / (label.length * 0.55), 14 * S.ui);
          ps = fitFont(label, 600, ps, aw);
          if (ps >= 5) { t.pxSize = ps; t.priceLen = label.length; }
        }
        return;
      }
      const room = ah - 18;
      if (room >= 14) {
        t.logo = Math.min(ls, room);
        t.textH = Math.max(10, ah - t.logo - 4);
        t.textTop = pad + t.logo + 4;
      }
    }
  }
  const vh = t.textH;
  // A tile with no real quote is always ticker-only — never invent a price.
  if (!q) {
    let sz = Math.min(vh * 0.82, aw / (sym.length * 0.60), 15 * S.ui);
    sz = fitFont(sym, 700, sz, aw);
    t.mode = sz >= 5.2 ? 1 : 0;
    t.symSize = sz; t.pxSize = 0; t.priceLen = 0;
    return;
  }
  const pct = displayPct(q);
  // Medium squares show the day's move; only large squares show full prices.
  t.labelIsPct = t.w < 78 || t.h < 70;
  const labelStr = t.labelIsPct
    ? (pct == null ? '—' : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%')
    : fmtPrice(displayPrice(q));
  t.priceLen = labelStr.length;

  const twoLine = vh >= 20 && aw >= 24;
  if (!twoLine) {
    let sz = Math.min(vh * 0.82, aw / (sym.length * 0.60), 15 * S.ui);
    sz = fitFont(sym, 700, sz, aw);
    if (sz < 5.2) { t.mode = 0; return; }
    t.mode = 1; t.symSize = sz;
    return;
  }
  const showPct = !t.labelIsPct && vh >= 74 && aw >= 62;
  const rows = showPct ? 2.62 : 2.02;
  let symSize = Math.min(vh / rows, aw / (sym.length * 0.585), 46 * S.ui);
  symSize = fitFont(sym, 700, symSize, aw);
  let pxSize = symSize * 0.80;
  pxSize = fitFont(labelStr, 600, pxSize, aw);
  if (pxSize < 5.4) {
    let sz = Math.min(vh * 0.8, aw / (sym.length * 0.60), 16 * S.ui);
    sz = fitFont(sym, 700, sz, aw);
    t.mode = sz >= 5.2 ? 1 : 0; t.symSize = sz;
    return;
  }
  t.mode = showPct ? 3 : 2;
  t.symSize = symSize; t.pxSize = pxSize;
  t.pctSize = showPct ? Math.max(6, symSize * 0.52) : 0;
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
  if (w === S.W && h === S.H && dpr === S.dpr) return;
  S.dpr = dpr; S.W = w; S.H = h;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  cv.style.width = w + 'px';
  cv.style.height = h + 'px';
  buildLayout();
  draw();
}

function roundRect(x, y, w, h, r) {
  if (r <= 0.4) { ctx.beginPath(); ctx.rect(x, y, w, h); return; }
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function draw() {
  const now = performance.now();
  ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  ctx.fillStyle = '#07090b';
  ctx.fillRect(0, 0, S.W, S.H);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const tiles = S.tiles;
  let flashing = false;

  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const q = S.quotes.get(t.st.y);
    const pct = q ? displayPct(q) : null;
    const col = q ? colorFor(pct) : NODATA;
    const r = Math.min(2.5, Math.min(t.w, t.h) * 0.06);

    roundRect(t.x, t.y, t.w, t.h, r);
    ctx.fillStyle = rgb(col);
    ctx.fill();

    if (t.mode === 0) {
      if (t.w > 6 && t.h > 6 && q) {
        ctx.strokeStyle = 'rgba(255,255,255,.045)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      continue;
    }

    const ink = q ? inkFor(col, pct) : [150, 160, 170];
    const cx = t.x + t.w / 2;
    const cy = t.y + (t.textTop !== undefined ? t.textTop + t.textH / 2 : t.h / 2);

    if (t.logo && atlas.complete && atlas.naturalWidth) {
      const idx = LOGO.map[t.st.s];
      if (idx !== undefined) {
        const cell = LOGO.size || 64, cols = LOGO.cols || 32;
        const d = t.logo;
        const ly = t.mode === 4 ? t.y + (t.h - d) / 2 : t.y + (t.pad || 2);
        const inset = d * 0.04;
        ctx.beginPath();
        ctx.arc(cx, ly + d / 2, d / 2, 0, 6.2832);
        ctx.fillStyle = 'rgba(255,255,255,.97)';
        ctx.fill();
        ctx.drawImage(atlas, (idx % cols) * cell, Math.floor(idx / cols) * cell,
                      cell, cell, cx - d / 2 + inset, ly + inset,
                      d - inset * 2, d - inset * 2);
      }
    }

    if (t.mode === 1) {
      ctx.font = f(700, t.symSize);
      ctx.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},${q ? 0.95 : 0.4})`;
      ctx.fillText(t.st.s, cx, cy);
    } else if (t.mode === 4) {
      // Small squares: logo + daily move, no ticker or price.
      if (t.pxSize) {
        const p = displayPct(q);
        const label = p == null ? '—' : (p >= 0 ? '+' : '') + p.toFixed(1) + '%';
        ctx.font = f(600, t.pxSize);
        ctx.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},.85)`;
        ctx.fillText(label, cx, t.y + t.textTop + t.textH / 2);
      }
    } else {
      const label = t.labelIsPct
        ? (pct == null ? '—' : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%')
        : (q ? fmtPrice(displayPrice(q)) : null);
      if (label && label.length !== t.priceLen) typeTile(t);
      const hasLabel = !!(label && t.pxSize);
      const gap = t.symSize * 0.14;
      const totalH = t.symSize
        + (hasLabel ? gap + t.pxSize : 0)
        + (hasLabel && t.mode === 3 ? gap * 0.6 + t.pctSize : 0);
      let y = cy - totalH / 2 + t.symSize / 2;

      ctx.font = f(700, t.symSize);
      ctx.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},${q ? .97 : .4})`;
      ctx.fillText(t.st.s, cx, y);

      if (hasLabel) {
        y += t.symSize / 2 + gap + t.pxSize / 2;
        ctx.font = f(600, t.pxSize);
        ctx.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},.88)`;
        ctx.fillText(label, cx, y);
        if (t.mode === 3 && pct != null) {
          y += t.pxSize / 2 + gap * 0.6 + t.pctSize / 2;
          ctx.font = f(600, t.pctSize);
          ctx.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},.66)`;
          ctx.fillText((pct >= 0 ? '+' : '') + pct.toFixed(2) + '%', cx, y);
        }
      }
    }

    // extended-hours marker
    if (q && q.ep != null && q.et > q.t && (S.session === 'PRE' || S.session === 'POST') && t.w > 34 && t.h > 24) {
      ctx.fillStyle = 'rgba(245,158,11,.85)';
      ctx.beginPath();
      ctx.arc(t.x + t.w - 5.5, t.y + 5.5, 1.9, 0, 6.2832);
      ctx.fill();
    }

    // tick flash
    const fl = S.flashes.get(t.st.s);
    if (fl) {
      const age = now - fl.t;
      if (age < 620) {
        flashing = true;
        const a = (1 - age / 620) * 0.5;
        ctx.strokeStyle = fl.dir > 0 ? `rgba(190,255,210,${a})` : `rgba(255,205,205,${a})`;
        ctx.lineWidth = 1.4;
        roundRect(t.x + 0.7, t.y + 0.7, t.w - 1.4, t.h - 1.4, r);
        ctx.stroke();
      } else S.flashes.delete(t.st.s);
    }
  }

  // group labels
  if (S.showLabels) {
    for (const L of S.labels) {
      if (L.kind === 'sector') {
        const size = Math.min(L.h * 0.62, 15 * L.ui);
        ctx.font = f(700, size);
        if ('letterSpacing' in ctx) ctx.letterSpacing = (1.6 * L.ui).toFixed(1) + 'px';
        ctx.fillStyle = 'rgba(226,236,244,.62)';
        ctx.textAlign = 'center';
        let txt = L.text;
        if (ctx.measureText(txt).width > L.w - 8) {
          while (txt.length > 3 && ctx.measureText(txt + '…').width > L.w - 8) txt = txt.slice(0, -1);
          txt += '…';
        }
        ctx.fillText(txt, L.x + L.w / 2, L.y + L.h / 2);
        if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
      } else {
        const size = Math.min(L.h * 0.66, 11.5 * L.ui);
        ctx.font = f(600, size);
        ctx.fillStyle = 'rgba(200,214,226,.34)';
        ctx.textAlign = 'left';
        let txt = L.text;
        if (ctx.measureText(txt).width > L.w - 5) {
          while (txt.length > 3 && ctx.measureText(txt + '…').width > L.w - 5) txt = txt.slice(0, -1);
          txt += '…';
        }
        ctx.fillText(txt, L.x + 2.5, L.y + L.h / 2);
      }
    }
    ctx.textAlign = 'center';
  }

  // hover / pin outline
  const hi = S.hover || S.pinned;
  if (hi) {
    ctx.strokeStyle = 'rgba(255,255,255,.92)';
    ctx.lineWidth = 1.8;
    roundRect(hi.x + 0.9, hi.y + 0.9, hi.w - 1.8, hi.h - 1.8, 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,.5)';
    ctx.lineWidth = 1;
    roundRect(hi.x - 0.5, hi.y - 0.5, hi.w + 1, hi.h + 1, 2.5);
    ctx.stroke();
  }

  S.dirty = false;
  if (flashing) requestDraw();
}

let rafPending = false;
function requestDraw() {
  if (rafPending) return;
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
  const chg = q && q.pc ? (px - q.pc) : null;
  const ext = q && q.ep != null && q.et > q.t && (S.session === 'PRE' || S.session === 'POST');
  const tradeTs = q ? (ext ? q.et : q.t) : 0;

  tip.innerHTML = `
    <div class="head"><span class="sym">${st.s}</span><span class="ex">${q?.ex || ''}</span></div>
    <div class="name">${escapeHtml(st.n)}</div>
    <div class="px">
      <span class="price">${q ? fmtPrice(px) : 'no data'}</span>
      ${q && pct != null ? `<span class="chg ${cls}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)</span>` : ''}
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
  else if (t) { S.pinned = t; S.hover = t; showTip(t, e.clientX, e.clientY); }
  else { S.pinned = null; S.hover = null; hideTip(); }
  requestDraw();
});
window.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (k === 'f') { toggleFullscreen(); }
  else if (k === 'h') { S.chromeHidden = !S.chromeHidden; document.body.classList.toggle('pinned', !S.chromeHidden && false); document.body.classList.toggle('hidechrome', S.chromeHidden); wake(true); }
  else if (k === 'm') { S.capExp = S.capExp === 1 ? 0.8 : 1; buildLayout(); requestDraw(); }
  else if (k === 'l') { S.showLabels = !S.showLabels; buildLayout(); requestDraw(); }
  else if (k === 'i') { toggleInfo(); }
  else if (k === 'escape') { S.pinned = null; S.hover = null; hideTip(); document.getElementById('info').classList.remove('show'); requestDraw(); }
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
  document.getElementById('iReady').textContent = `${S.ready} / ${S.total}`;
  document.getElementById('rate').textContent =
    S.session === 'REGULAR' ? '5 s' : S.session === 'CLOSED' ? 'idle' : '15 s';
  document.getElementById('iRate').textContent = S.session === 'REGULAR'
    ? `${S.total} quotes / 5 s`
    : S.session === 'CLOSED' ? 'idle — last real prices' : '15 s';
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

async function poll() {
  if (document.hidden) { schedule(); return; }
  try {
    const r = await fetch(`${API_BASE}api/heatmap?since=${S.seq}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    applyData(d);
    S.lastFetchOk = Date.now();
    document.getElementById('offline').classList.remove('show');
  } catch (err) {
    if (S.booted) {
      document.getElementById('offline').classList.add('show');
      document.getElementById('offlineTxt').textContent = 'Feed interrupted — showing last real prices';
    } else {
      bootErr.textContent = 'Cannot reach the market data service. Retrying…';
    }
  }
  schedule();
}
function schedule() {
  const base = POLL_MS[S.session] || POLL_MS.CLOSED;
  S.pollMs = S.ready < S.total ? 1000 : base;
  setTimeout(poll, S.pollMs);
}

function applyData(d) {
  const full = !!d.universe;
  if (full || d.seq < S.seq) {
    S.universe = d.universe || [];
    S.quotes.clear();
    S.seq = 0;
  }
  S.session = d.state;
  S.total = d.total;
  S.ready = d.ready;
  S.newestTrade = d.newestTrade;
  S.serverOffset = d.serverTime * 1000 - Date.now();

  const now = performance.now();
  let changed = 0;
  for (const q of d.quotes) {
    const prev = S.quotes.get(q.y);
    if (prev && prev.p !== q.p) {
      const t = S.tiles.find(x => x.st.y === q.y);
      if (t && t.w > 22) S.flashes.set(t.st.s, { t: now, dir: q.p > prev.p ? 1 : -1 });
    }
    S.quotes.set(q.y, q);
    changed++;
  }
  S.seq = d.seq;

  if (full) { buildLayout(); }
  else if (changed) {
    // typography only depends on the label string length; refresh cheaply
    for (const t of S.tiles) {
      const q = S.quotes.get(t.st.y);
      if (!q) continue;
      if (t.mode === 4 && t.pxSize) {
        const p = displayPct(q);
        const short = p == null ? '—' : (p >= 0 ? '+' : '') + p.toFixed(1) + '%';
        if (short.length !== t.priceLen) typeTile(t);
        continue;
      }
      if (t.mode === 4) continue;
      const pct = displayPct(q);
      const label = t.labelIsPct
        ? (pct == null ? '—' : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%')
        : fmtPrice(displayPrice(q));
      if (label.length !== t.priceLen) typeTile(t);
    }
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
  if (S.hover) showTip(S.hover, mouse.x, mouse.y);
  requestDraw();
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
  } else {
    acquireWakeLock();
    poll();
  }
});
window.addEventListener('pagehide', () => {
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
});

resize();
poll();
setInterval(() => { if (S.flashes.size) requestDraw(); }, 120);
// session label can flip without a server round-trip
setInterval(() => {
  const et = new Date(Date.now() + S.serverOffset);
  updateHud();
}, 30000);

})();
