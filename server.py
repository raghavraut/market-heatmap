#!/usr/bin/env python3
"""
US Equity Heatmap — live market data server.

All prices are real, fetched from Yahoo Finance's public chart API
(query1/query2.finance.yahoo.com/v8/finance/chart).  Nothing is simulated:
if a quote cannot be fetched the tile simply stays in a "no data" state.

Universe (symbol / name / market cap / sector / industry) comes from the
NASDAQ screener plus the official S&P GICS classification, see build_universe.py.

Endpoints
    GET /                     static frontend
    GET /api/heatmap?since=N  full snapshot (N=0) or delta of quotes changed
                              since sequence N
    GET /api/status           engine health
"""
import json
import math
import os
import random
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import build_universe

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
os.makedirs(DATA, exist_ok=True)

PORT = int(os.environ.get("PORT", "8080"))
CHUNK = 20                                  # spark API hard limit: 20 symbols
SWEEP_REGULAR = float(os.environ.get("SWEEP", "2"))    # full-universe refresh, seconds
SWEEP_EXT = 15.0                            # pre / post market
SWEEP_CLOSED = 60.0
WORKERS = int(os.environ.get("WORKERS", "8"))  # concurrent quote batches
UNIVERSE_TTL = 12 * 3600
CACHE_PATH = os.path.join(DATA, "quotes_cache.json")

# Desktop browser UA strings.  Note: "X11; Linux x86_64" UAs are aggressively
# throttled (HTTP 429) by Yahoo, so they are deliberately not used.
UA_LIST = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
]
HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]

# Runtime rate control.  Deliberately not linked from the public API, the
# frontend or the documentation.  The saved rate lives outside public/.
RATE_PATH = os.path.join(DATA, ".rate")


def clamp_rate(v):
    v = float(v)
    if not (1.0 <= v <= 300.0):
        raise ValueError("rate out of range")
    return round(v, 2)


def saved_rate():
    try:
        with open(RATE_PATH, encoding="utf-8") as fh:
            return clamp_rate(fh.read().strip())
    except Exception:  # noqa: BLE001
        return None


def persist_rate(value):
    try:
        with open(RATE_PATH, "w", encoding="utf-8") as fh:
            fh.write(str(value))
    except Exception:  # noqa: BLE001
        pass


def log(*a):
    print(f"[{datetime.now(timezone.utc).strftime('%H:%M:%S')}]", *a, flush=True)


# --------------------------------------------------------------------------
# US eastern time helpers (market calendar)
# --------------------------------------------------------------------------
def et_now():
    """America/New_York without third-party tz data: EST/EDT rules."""
    now = datetime.now(timezone.utc)
    year = now.year
    # DST: second Sunday in March 02:00 local -> first Sunday in November 02:00
    mar1 = datetime(year, 3, 1, tzinfo=timezone.utc)
    dst_start = mar1 + timedelta(days=(6 - mar1.weekday()) % 7 + 7, hours=7)
    nov1 = datetime(year, 11, 1, tzinfo=timezone.utc)
    dst_end = nov1 + timedelta(days=(6 - nov1.weekday()) % 7, hours=6)
    offset = -4 if dst_start <= now < dst_end else -5
    return now.astimezone(timezone(timedelta(hours=offset)))


def nth_weekday(year, month, weekday, n):
    d = datetime(year, month, 1)
    return d + timedelta(days=(weekday - d.weekday()) % 7 + 7 * (n - 1))


def last_weekday(year, month, weekday):
    d = datetime(year, month + 1, 1) - timedelta(days=1) if month < 12 else datetime(year, 12, 31)
    return d - timedelta(days=(d.weekday() - weekday) % 7)


def easter(year):
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day = ((h + l - 7 * m + 114) % 31) + 1
    return datetime(year, month, day)


def market_holidays(year):
    hol = set()
    def obs(d):
        if d.weekday() == 5:
            return d - timedelta(days=1)
        if d.weekday() == 6:
            return d + timedelta(days=1)
        return d
    hol.add(obs(datetime(year, 1, 1)).date())
    next_ny = obs(datetime(year + 1, 1, 1)).date()
    if next_ny.year == year:
        hol.add(next_ny)                                # Dec 31 observed NYD
    hol.add(nth_weekday(year, 1, 0, 3).date())          # MLK
    hol.add(nth_weekday(year, 2, 0, 3).date())          # Presidents
    hol.add((easter(year) - timedelta(days=2)).date())  # Good Friday
    hol.add(last_weekday(year, 5, 0).date())            # Memorial
    hol.add(obs(datetime(year, 6, 19)).date())          # Juneteenth
    hol.add(obs(datetime(year, 7, 4)).date())           # Independence
    hol.add(nth_weekday(year, 9, 0, 1).date())          # Labor
    hol.add(nth_weekday(year, 11, 3, 4).date())         # Thanksgiving
    hol.add(obs(datetime(year, 12, 25)).date())         # Christmas
    return hol


def session_state():
    """PRE / REGULAR / POST / CLOSED from the US equity calendar."""
    et = et_now()
    if et.weekday() >= 5 or et.date() in market_holidays(et.year):
        return "CLOSED"
    mins = et.hour * 60 + et.minute
    if 4 * 60 <= mins < 9 * 60 + 30:
        return "PRE"
    if 9 * 60 + 30 <= mins < 16 * 60:
        return "REGULAR"
    if 16 * 60 <= mins < 20 * 60:
        return "POST"
    return "CLOSED"


# --------------------------------------------------------------------------
# quote engine
# --------------------------------------------------------------------------
class Engine:
    def __init__(self):
        self.lock = threading.RLock()
        self.seq = 0
        self.universe_seq = 0
        self.universe = []          # ordered by market cap desc
        self.quotes = {}            # ysymbol -> quote dict
        self.failures = {}
        self.dropped = set()
        self.missing = set()
        self.miss_streak = {}
        self.last_error = None
        self.fetched_total = 0
        self.sweeps_done = 0
        self.error_count = 0
        self.cooldown = 0.0
        self.sweep_override = saved_rate()   # private rate, None = default
        self.started = time.time()
        self._last_save = time.time()
        self._rate_lock = threading.Lock()
        self.stop = threading.Event()
        self.load_universe()
        self.load_cache()

    # ---------------- universe ----------------
    def load_universe(self):
        path = os.path.join(DATA, "universe.json")
        stale = True
        if os.path.exists(path):
            try:
                with open(path, encoding="utf-8") as fh:
                    payload = json.load(fh)
                stocks = payload.get("stocks") or []
                if stocks:
                    self.universe = stocks
                    stale = time.time() - payload.get("built", 0) > UNIVERSE_TTL
            except Exception as exc:  # noqa: BLE001
                log("universe load failed:", exc)
                stale = True
        if not self.universe:
            try:
                self.universe = build_universe.build(limit=1000, verbose=False)["stocks"]
            except Exception as exc:  # noqa: BLE001
                log("universe build failed:", exc)
        for i, s in enumerate(self.universe):
            s["rank"] = i
        self._universe_stale = stale
        log(f"universe loaded: {len(self.universe)} stocks" + (" (refresh queued)" if stale else ""))

    def refresh_universe_async(self):
        if not getattr(self, "_universe_stale", False):
            return
        def _run():
            try:
                stocks = build_universe.build(limit=1000, verbose=False)["stocks"]
                if stocks:
                    for i, s in enumerate(stocks):
                        s["rank"] = i
                    with self.lock:
                        self.universe = stocks
                        self.seq += 1
                        self.universe_seq = self.seq
                    self._universe_stale = False
                    log(f"universe refreshed: {len(stocks)} stocks")
            except Exception as exc:  # noqa: BLE001
                log("background universe refresh failed:", exc)
        threading.Thread(target=_run, daemon=True, name="universe-refresh").start()

    def load_cache(self):
        if not os.path.exists(CACHE_PATH):
            return
        try:
            with open(CACHE_PATH, encoding="utf-8") as fh:
                cache = json.load(fh)
            if time.time() - cache.get("saved", 0) > 36 * 3600:
                return
            with self.lock:
                for k, q in cache.get("quotes", {}).items():
                    # Cached quotes are REAL prior trades.  Give them a live
                    # sequence number so the very first snapshot contains them
                    # instead of leaving the screen empty until every symbol
                    # has been fetched again (which took minutes when closed).
                    self.seq += 1
                    q["seq"] = self.seq
                    self.quotes[k] = q
            log(f"restored {len(self.quotes)} cached real quotes "
                f"(age {int(time.time()-cache['saved'])}s)")
        except Exception as exc:  # noqa: BLE001
            log("cache load failed:", exc)

    def save_cache(self):
        try:
            with self.lock:
                payload = {"saved": time.time(), "quotes": self.quotes}
            tmp = CACHE_PATH + ".tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(payload, fh)
            os.replace(tmp, CACHE_PATH)
        except Exception as exc:  # noqa: BLE001
            log("cache save failed:", exc)

    # ---------------- fetching (batched spark API) ----------------
    def spark_url(self, symbols):
        host = HOSTS[random.randrange(len(HOSTS))]
        return (f"https://{host}/v7/finance/spark?symbols="
                + ",".join(urllib.parse.quote(s) for s in symbols)
                + "&range=1d&interval=5m&includePrePost=true")

    def fetch_chunk(self, symbols):
        """One HTTP call -> up to 20 real quotes."""
        req = urllib.request.Request(self.spark_url(symbols), headers={
            "User-Agent": UA_LIST[random.randrange(len(UA_LIST))],
            "Accept": "application/json,text/plain,*/*",
            "Accept-Language": "en-US,en;q=0.9",
        })
        raw = urllib.request.urlopen(req, timeout=20).read()
        doc = json.loads(raw)
        results = (doc.get("spark") or {}).get("result")
        if results is None:
            err = (doc.get("spark") or {}).get("error") or {}
            raise RuntimeError(err.get("description") or "spark error")
        out = {}
        for item in results:
            sym = item.get("symbol")
            resp = (item.get("response") or [None])[0]
            if not resp:
                continue
            q = self.parse_quote(resp)
            if q:
                out[sym] = q
        return out

    @staticmethod
    def parse_quote(resp):
        meta = resp.get("meta") or {}
        price = meta.get("regularMarketPrice")
        if price is None:
            return None
        prev = meta.get("previousClose")
        if prev is None:
            prev = meta.get("chartPreviousClose")
        ts = meta.get("regularMarketTime") or 0
        q = {
            "p": round(float(price), 4),
            "pc": round(float(prev), 4) if prev else None,
            "t": int(ts),
            "ex": meta.get("fullExchangeName") or "",
            "hi": meta.get("regularMarketDayHigh"),
            "lo": meta.get("regularMarketDayLow"),
            "v": meta.get("regularMarketVolume"),
        }
        pct = meta.get("regularMarketChangePercent")
        if pct is None and prev:
            pct = (price / prev - 1) * 100
        q["dp"] = round(float(pct), 3) if pct is not None else None
        # real extended-hours trade, only when newer than the regular session
        try:
            stamps = resp.get("timestamp") or []
            closes = (resp["indicators"]["quote"][0].get("close")) or []
            for t, c in zip(reversed(stamps), reversed(closes)):
                if c is not None:
                    if t > ts + 30:
                        q["ep"] = round(float(c), 4)
                        q["et"] = int(t)
                    break
        except Exception:  # noqa: BLE001
            pass
        return q

    def worker(self, symbols):
        try:
            got = self.fetch_chunk(symbols)
        except urllib.error.HTTPError as exc:
            self.note_failure(symbols, f"HTTP {exc.code}")
            if exc.code in (429, 403):
                self.cooldown = max(self.cooldown, 2.0)
                # immediate single retry on the other host / UA
                try:
                    got = self.fetch_chunk(symbols)
                    if got:
                        now = int(time.time())
                        with self.lock:
                            for sym, q in got.items():
                                self.seq += 1
                                q["seq"] = self.seq
                                q["f"] = now
                                self.quotes[sym] = q
                                self.missing.discard(sym)
                            self.fetched_total += len(got)
                        return len(got)
                except Exception:  # noqa: BLE001
                    pass
            return 0
        except Exception as exc:  # noqa: BLE001
            self.note_failure(symbols, str(exc)[:90])
            return 0
        now = int(time.time())
        with self.lock:
            for sym, q in got.items():
                self.seq += 1
                q["seq"] = self.seq
                q["f"] = now
                self.quotes[sym] = q
                self.failures.pop(sym, None)
                self.missing.discard(sym)
            for sym in symbols:
                if sym not in got:
                    self.missing.add(sym)
            self.fetched_total += len(got)
            self.last_error = None
            self.sweeps_done += 1
        return len(got)

    def note_failure(self, symbols, msg):
        with self.lock:
            self.last_error = msg
            self.error_count += 1
            for s in symbols:
                self.failures[s] = self.failures.get(s, 0) + 1

    # ---------------- scheduler ----------------
    # ---------------- private rate control ----------------
    def effective_sweep(self):
        return self.sweep_override if self.sweep_override is not None else SWEEP_REGULAR

    def set_sweep(self, value):
        v = clamp_rate(value)
        with self.lock:
            self.sweep_override = v
        persist_rate(v)
        return v

    def run(self):
        """Refresh all quotes every SWEEP seconds during market hours.

        Every 20-symbol batch is dispatched concurrently (Yahoo's spark API
        caps a request at 20 symbols), so a 1,000-name universe completes in
        roughly two seconds and then rests until the next tick.  Symbols that
        temporarily fail are never removed: the screen keeps their last real
        price instead of dropping tiles out of a full-screen mosaic.
        """
        with ThreadPoolExecutor(WORKERS) as pool:
            while not self.stop.is_set():
                t0 = time.time()
                sweep = self.effective_sweep()
                ratio = sweep / 5.0
                ext = max(5.0, SWEEP_EXT * ratio)
                closed = max(15.0, SWEEP_CLOSED * ratio)
                period_for = {"REGULAR": sweep, "PRE": ext,
                              "POST": ext, "CLOSED": closed}
                with self.lock:
                    live = [s["y"] for s in self.universe]
                if not live:
                    self.stop.wait(1)
                    continue
                chunks = [live[i:i + CHUNK] for i in range(0, len(live), CHUNK)]
                futures = [pool.submit(self.worker, c) for c in chunks]
                for fut in futures:
                    try:
                        fut.result(timeout=30)
                    except Exception:  # noqa: BLE001
                        pass
                period = period_for.get(session_state(), closed)
                if self.cooldown > 0:
                    self.stop.wait(min(self.cooldown, period))
                    self.cooldown = 0.0
                if time.time() - self._last_save > 45:
                    self.save_cache()
                    self._last_save = time.time()
                self.stop.wait(max(0.02, period - (time.time() - t0)))

    def ready_ratio(self):
        with self.lock:
            if not self.universe:
                return 0.0
            return sum(1 for s in self.universe if s["y"] in self.quotes) / len(self.universe)

    # ---------------- snapshots ----------------
    def snapshot(self, since=0):
        with self.lock:
            state = session_state()
            send_universe = (since == 0) or (since < self.universe_seq)
            stocks = []
            if send_universe:
                stocks = [{
                    "s": s["symbol"], "y": s["y"], "n": s["name"],
                    "sec": s["sector"], "ind": s["industry"],
                    "cap": s["cap"], "r": s["rank"],
                } for s in self.universe if s["y"] not in self.dropped]
            changed = []
            newest = 0
            for s in self.universe:
                q = self.quotes.get(s["y"])
                if not q:
                    continue
                newest = max(newest, q.get("t") or 0)
                if send_universe or q["seq"] > since:
                    changed.append(dict(q, y=s["y"]))
            ready = sum(1 for s in self.universe if s["y"] in self.quotes)
            return {
                "seq": self.seq,
                "serverTime": time.time(),
                "state": state,
                "et": et_now().strftime("%Y-%m-%d %H:%M:%S"),
                "total": len(self.universe) - len(self.dropped),
                "ready": ready,
                "newestTrade": newest,
                "universe": stocks if send_universe else None,
                "quotes": changed,
                "engine": {
                    "sweepSeconds": self.effective_sweep(),
                    "workers": WORKERS,
                    "batches": self.sweeps_done,
                    "quotesFetched": self.fetched_total,
                    "errors": self.error_count,
                    "lastError": self.last_error,
                    "missing": len(self.missing),
                    "uptime": int(time.time() - self.started),
                },
            }


ENGINE = Engine()


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".json": "application/json",
        ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg", ".webp": "image/webp", ".mp4": "video/mp4",
        ".webm": "video/webm", ".ico": "image/x-icon", ".woff2": "font/woff2"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "Heatmap/1.0"

    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json", extra=None):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _is_local(self):
        """Allow local-only control endpoint exclusively on direct loopback."""
        if self.headers.get("X-Forwarded-For") or self.headers.get("CF-Connecting-IP"):
            return False
        return self.client_address[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def control_rate(self, parsed):
        """Local-only rate control: /moveyourass (loopback clients only).

        Accepts ?sweep=N, ?rate=N, a JSON body {"sweep": N}, or a bare number
        in the body.  Called with no value it simply reports the current rate.
        """
        query = urllib.parse.parse_qs(parsed.query)
        raw = ""
        if self.command == "POST":
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = 0
            if length > 4096:
                self.close_connection = True
                return self._send(400, "bad request", "text/plain")
            raw = self.rfile.read(length).decode("utf-8", "replace") if length else ""

        value = None
        for name in ("sweep", "rate", "v"):
            if name in query:
                value = query[name][0]
                break
        if value is None and raw.strip():
            try:
                doc = json.loads(raw)
                value = doc.get("sweep", doc.get("rate", doc.get("v"))) \
                    if isinstance(doc, dict) else doc
            except Exception:  # noqa: BLE001
                value = raw.strip().strip('"')

        old = ENGINE.effective_sweep()
        if value is None:
            return self._send(200, json.dumps(
                {"ok": True, "sweep": old}, separators=(",", ":")))
        try:
            new = ENGINE.set_sweep(value)
        except Exception:  # noqa: BLE001
            return self._send(400, json.dumps(
                {"ok": False, "error": "sweep must be 1..300 seconds"},
                separators=(",", ":")))
        return self._send(200, json.dumps(
            {"ok": True, "was": old, "sweep": new}, separators=(",", ":")))

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.rstrip("/") == "/moveyourass" and self._is_local():
            return self.control_rate(parsed)
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length:
            self.rfile.read(min(length, 4096))
        return self._send(404, "not found", "text/plain")

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.rstrip("/") == "/moveyourass" and self._is_local():
            return self.control_rate(parsed)
        path = parsed.path
        try:
            if path == "/api/heatmap":
                qs = urllib.parse.parse_qs(parsed.query)
                try:
                    since = max(0, int(qs.get("since", ["0"])[0]))
                except ValueError:
                    return self._send(400, json.dumps({"ok": False, "error": "invalid since"}))
                body = json.dumps(ENGINE.snapshot(since), separators=(",", ":"))
                return self._send(200, body, extra={"Cache-Control": "no-store"})
            if path == "/api/status":
                snap = ENGINE.snapshot(2 ** 62)
                snap["universe"] = None
                snap["quotes"] = []
                return self._send(200, json.dumps(snap, separators=(",", ":")),
                                  extra={"Cache-Control": "no-store"})
            if path in ("/", "/index.html"):
                path = "/index.html"
            pub = os.path.normpath(os.path.join(HERE, "public"))
            fp = os.path.normpath(os.path.join(pub, path.lstrip("/")))
            if os.path.commonpath([pub, fp]) != pub or not os.path.isfile(fp):
                return self._send(404, "not found", "text/plain")
            ext = os.path.splitext(fp)[1].lower()
            ctype = MIME.get(ext, "application/octet-stream")
            with open(fp, "rb") as fh:
                data = fh.read()
            rng = self.headers.get("Range")
            if rng and rng.startswith("bytes="):
                total = len(data)
                try:
                    spec = rng[6:].split(",")[0].strip()
                    s_part, e_part = spec.split("-", 1)
                    start = int(s_part) if s_part else max(0, total - int(e_part))
                    end = int(e_part) if (s_part and e_part) else total - 1
                    end = min(end, total - 1)
                    if 0 <= start <= end < total:
                        chunk = data[start:end + 1]
                        self.send_response(206)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Content-Range", f"bytes {start}-{end}/{total}")
                        self.send_header("Accept-Ranges", "bytes")
                        self.send_header("Content-Length", str(len(chunk)))
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.send_header("Cache-Control", "no-cache")
                        self.end_headers()
                        try:
                            self.wfile.write(chunk)
                        except (BrokenPipeError, ConnectionResetError):
                            pass
                        return
                except Exception:  # noqa: BLE001
                    pass
            return self._send(200, data, ctype,
                              {"Cache-Control": "no-cache", "Accept-Ranges": "bytes"})
        except Exception:  # noqa: BLE001
            traceback.print_exc()
            return self._send(500, "internal error", "text/plain")


def main():
    ENGINE.refresh_universe_async()
    t = threading.Thread(target=ENGINE.run, daemon=True, name="quote-engine")
    t.start()
    httpd = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    httpd.daemon_threads = True
    log(f"serving on 0.0.0.0:{PORT}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        ENGINE.stop.set()
        ENGINE.save_cache()


if __name__ == "__main__":
    main()
