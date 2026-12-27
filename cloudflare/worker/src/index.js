/* US Equity Heatmap — Cloudflare Durable Object quote engine.
   Real Yahoo Finance prices only; no simulated values are ever produced. */
import { UNIVERSE, CACHE } from './data.js';

const CHUNK = 20;                       // Yahoo spark API hard limit
const UA = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
];
const HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const pick = a => a[Math.floor(Math.random() * a.length)];

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
             'Access-Control-Allow-Origin': '*',
             'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
             'Access-Control-Allow-Headers': 'Content-Type' },
});

/* ---------------- US eastern session calendar ---------------- */
function etParts() {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, weekday: 'short',
  });
  const o = {};
  for (const p of fmt.formatToParts(new Date())) if (p.type !== 'literal') o[p.type] = p.value;
  return o;
}
function nthWeekday(year, month, weekday, n) {
  const d = new Date(Date.UTC(year, month - 1, 1));
  return d.getUTCDate() + ((weekday - d.getUTCDay() + 7) % 7) + 7 * (n - 1);
}
function lastWeekday(year, month, weekday) {
  const d = new Date(Date.UTC(year, month, 0));
  return d.getUTCDate() - ((d.getUTCDay() - weekday + 7) % 7);
}
function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return { month, day: ((h + l - 7 * m + 114) % 31) + 1 };
}
function holidays(year) {
  const set = new Set();
  const obs = (y, month, day) => {
    const d = new Date(Date.UTC(y, month - 1, day));
    if (d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
    if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
    return d;
  };
  const fmt = d => `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  const add = (month, day) => set.add(`${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  const addDate = d => { if (d.getUTCFullYear() === year) set.add(fmt(d)); };
  addDate(obs(year, 1, 1));
  addDate(obs(year + 1, 1, 1));
  add(1, nthWeekday(year, 1, 1, 3));
  add(2, nthWeekday(year, 2, 1, 3));
  const e = easter(year);
  addDate(new Date(Date.UTC(year, e.month - 1, e.day - 2)));  // Good Friday
  add(5, lastWeekday(year, 5, 1));
  addDate(obs(year, 6, 19));
  addDate(obs(year, 7, 4));
  add(9, nthWeekday(year, 9, 1, 1));
  add(11, nthWeekday(year, 11, 4, 4));
  addDate(obs(year, 12, 25));
  return set;
}
function sessionState() {
  const p = etParts();
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  const md = `${p.month}-${p.day}`;
  if (wd >= 5 || holidays(Number(p.year)).has(md)) return 'CLOSED';
  const mins = (Number(p.hour) % 24) * 60 + Number(p.minute);
  if (mins >= 240 && mins < 570) return 'PRE';
  if (mins >= 570 && mins < 960) return 'REGULAR';
  if (mins >= 960 && mins < 1200) return 'POST';
  return 'CLOSED';
}
function etString() {
  const p = etParts();
  return `${p.year}-${p.month}-${p.day} ${String(Number(p.hour) % 24).padStart(2, '0')}:${p.minute}:${p.second}`;
}

/* ---------------- quote parsing ---------------- */
function parseQuote(resp) {
  const meta = resp && resp.meta;
  if (!meta || meta.regularMarketPrice == null) return null;
  const price = Number(meta.regularMarketPrice);
  const prev = meta.previousClose ?? meta.chartPreviousClose;
  const ts = Number(meta.regularMarketTime || 0);
  let dp = meta.regularMarketChangePercent;
  if (dp == null && prev) dp = (price / Number(prev) - 1) * 100;
  const q = {
    p: Math.round(price * 1e4) / 1e4,
    pc: prev ? Math.round(Number(prev) * 1e4) / 1e4 : null,
    t: ts,
    ex: meta.fullExchangeName || '',
    hi: meta.regularMarketDayHigh ?? null,
    lo: meta.regularMarketDayLow ?? null,
    v: meta.regularMarketVolume ?? null,
    dp: dp == null ? null : Math.round(Number(dp) * 1000) / 1000,
  };
  try {
    const stamps = resp.timestamp || [];
    const closes = (resp.indicators && resp.indicators.quote && resp.indicators.quote[0] && resp.indicators.quote[0].close) || [];
    for (let i = Math.min(stamps.length, closes.length) - 1; i >= 0; i--) {
      if (closes[i] != null) {
        if (stamps[i] > ts + 30) {
          q.ep = Math.round(Number(closes[i]) * 1e4) / 1e4;
          q.et = Math.floor(Number(stamps[i]));
        }
        break;
      }
    }
  } catch (_) {}
  return q;
}

/* ---------------- the Durable Object ---------------- */
export class HeatmapEngine {
  constructor(ctx, env) {
    // Legacy Durable Object form: the runtime passes (state, env) directly.
    this.ctx = ctx;
    this.env = env;
    this.storage = ctx.storage;
    this._init = null;
  }

  async ready() {
    if (!this._init) this._init = this.init();
    return this._init;
  }

  async init() {
    this.universe = UNIVERSE.stocks.map((s, i) => ({
      s: s.symbol, y: s.y, n: s.name, sec: s.sector, ind: s.industry, cap: s.cap, r: i,
    }));
    this.quotes = new Map();
    let seq = 0;
    const cached = (CACHE && CACHE.quotes) || {};
    for (const [y, q] of Object.entries(cached)) {
      seq += 1;
      this.quotes.set(y, { ...q, seq });
    }
    this.seq = seq;
    this.sweepSeconds = Number(await this.storage.get('rate')) || 5;
    this.batches = 0;
    this.fetchedTotal = 0;
    this.errors = 0;
    this.lastError = null;
    this.lastSweep = 0;
    this.started = Date.now();
  }

  async ensureAlarm() {
    if ((await this.storage.getAlarm()) == null) {
      await this.storage.setAlarm(Date.now() + 1000);
    }
  }

  async fetchChunk(symbols) {
    const host = pick(HOSTS);
    const url = `https://${host}/v7/finance/spark?symbols=${symbols.map(encodeURIComponent).join(',')}`
              + '&range=1d&interval=5m&includePrePost=true';
    const res = await fetch(url, {
      headers: { 'User-Agent': pick(UA), 'Accept': 'application/json,text/plain,*/*' },
    });
    if (!res.ok) { res.body?.cancel(); throw new Error(`HTTP ${res.status}`); }
    const doc = await res.json();
    const spark = doc.spark || {};
    const results = spark.result || [];
    if (!results.length) throw new Error((spark.error && spark.error.description) || 'spark error');
    const out = [];
    for (const item of results) {
      const resp = item.response && item.response[0];
      const q = parseQuote(resp);
      if (q) out.push([item.symbol, q]);
    }
    return out;
  }

  async sweep() {
    const syms = this.universe.map(s => s.y);
    const chunks = [];
    for (let i = 0; i < syms.length; i += CHUNK) chunks.push(syms.slice(i, i + CHUNK));
    const now = Math.floor(Date.now() / 1000);
    const sets = await Promise.all(chunks.map(c => this.fetchChunk(c).catch(e => {
      this.errors += 1;
      this.lastError = String(e && e.message || e).slice(0, 90);
      return [];
    })));
    for (const set of sets) {
      for (const [sym, q] of set) {
        this.seq += 1;
        this.quotes.set(sym, { ...q, seq: this.seq, f: now });
        this.fetchedTotal += 1;
      }
    }
    this.batches += chunks.length;
    this.lastSweep = now;
  }

  nextDelayMs() {
    const ratio = this.sweepSeconds / 5;
    const state = sessionState();
    const seconds = state === 'REGULAR' ? this.sweepSeconds
      : (state === 'PRE' || state === 'POST') ? Math.max(5, 15 * ratio)
      : Math.max(15, 60 * ratio);
    return Math.round(seconds * 1000);
  }

  async alarm() {
    try {
      await this.ready();
      await this.sweep();
    } catch (e) {
      this.errors += 1;
      this.lastError = String(e && e.message || e).slice(0, 90);
    } finally {
      await this.storage.setAlarm(Date.now() + this.nextDelayMs());
    }
  }

  snapshot(since) {
    const universe = since === 0
      ? this.universe.map(s => ({ s: s.s, y: s.y, n: s.n, sec: s.sec,
                                  ind: s.ind, cap: s.cap, r: s.r }))
      : null;
    const quotes = [];
    let newest = 0;
    for (const s of this.universe) {
      const q = this.quotes.get(s.y);
      if (!q) continue;
      newest = Math.max(newest, q.t || 0);
      if (q.seq > since) quotes.push({ ...q, y: s.y });
    }
    return {
      seq: this.seq,
      serverTime: Date.now() / 1000,
      state: sessionState(),
      et: etString(),
      total: this.universe.length,
      ready: this.quotes.size,
      newestTrade: newest,
      universe,
      quotes,
      engine: {
        sweepSeconds: this.sweepSeconds, batches: this.batches,
        quotesFetched: this.fetchedTotal, errors: this.errors,
        lastError: this.lastError, missing: 0,
        uptime: Math.floor((Date.now() - this.started) / 1000),
      },
    };
  }

  async control(request, url) {
    let value = url.searchParams.get('sweep') || url.searchParams.get('rate')
             || url.searchParams.get('v');
    if (value == null && request.method === 'POST') {
      const text = await request.text();
      if (text.trim()) {
        try {
          const doc = JSON.parse(text);
          value = doc.sweep ?? doc.rate ?? doc.v ?? doc;
        } catch (_) {
          value = text.trim().replace(/^"|"$/g, '');
        }
      }
    }
    if (value == null) return json({ ok: true, sweep: this.sweepSeconds });
    const v = Number(value);
    if (!Number.isFinite(v) || v < 1 || v > 300) {
      return json({ ok: false, error: 'sweep must be 1..300 seconds' }, 400);
    }
    const was = this.sweepSeconds;
    this.sweepSeconds = Math.round(v * 100) / 100;
    await this.storage.put('rate', this.sweepSeconds);
    await this.storage.setAlarm(Date.now() + this.nextDelayMs());
    return json({ ok: true, was, sweep: this.sweepSeconds });
  }

  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      } });
    }
    const url = new URL(request.url);
    await this.ready();
    await this.ensureAlarm();
    if (url.pathname.replace(/\/$/, '') === '/moveyourass') {
      return this.control(request, url);
    }
    if (url.pathname === '/api/heatmap' || url.pathname === '/api/status') {
      const rawSince = Number(url.searchParams.get('since') || 0);
      const since = url.pathname === '/api/status'
        ? Number.MAX_SAFE_INTEGER
        : (Number.isFinite(rawSince) && rawSince >= 0 ? Math.floor(rawSince) : 0);
      return json(this.snapshot(since));
    }
    return new Response('not found', { status: 404 });
  }
}

export default {
  // Also reachable directly at https://heatmap-engine.<account>.workers.dev.
  async fetch(request, env) {
    const id = env.HEATMAP.idFromName('heatmap');
    return env.HEATMAP.get(id).fetch(request);
  },
};
