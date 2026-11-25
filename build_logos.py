#!/usr/bin/env python3
"""Build a local logo atlas for the heatmap — real company favicons only.

Sources:
  * domain  : NASDAQ company-profile API (real CompanyUrl field)
  * artwork : Google favicon service (DuckDuckGo icons as fallback)

Output:
  public/logos.png  32x32 grid of 64px cells
  public/logos.js   window.HEATMAP_LOGOS = {map:{ticker:index}, size:64, cols:32}
  data/logo_domains.json  cached domain lookup, so reruns are cheap

The running app makes ZERO network requests for logos.
"""
import hashlib
import io
import json
import os
import re
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageDraw, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
PUBLIC = os.path.join(HERE, "public")
DOMAIN_CACHE = os.path.join(DATA, "logo_domains.json")

UA = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "application/json,text/plain,*/*",
}
CELL = 64
COLS = 32
ART = 40          # artwork inside the baked white circle
DISC = 60         # circle diameter within a 64px cell

# Well-known tickers whose corporate URL does not match the company name.
OVERRIDES = {
    "GOOGL": "google.com", "GOOG": "google.com",
    "META": "meta.com", "FB": "meta.com",
    "BRK.B": "berkshirehathaway.com", "BRK-B": "berkshirehathaway.com",
    "BRK.A": "berkshirehathaway.com", "BRK-A": "berkshirehathaway.com",
    "SPCX": "spacex.com",
    "V": "visa.com", "MA": "mastercard.com",
    "IBM": "ibm.com", "ORCL": "oracle.com", "CRM": "salesforce.com",
    "ABNB": "airbnb.com", "UBER": "uber.com", "LYFT": "lyft.com",
    "SHOP": "shopify.com", "NOW": "servicenow.com", "ADBE": "adobe.com",
    "INTC": "intel.com", "AMD": "amd.com", "QCOM": "qualcomm.com",
    "TXN": "ti.com", "AMAT": "appliedmaterials.com", "LRCX": "lamresearch.com",
    "MU": "micron.com", "AVGO": "broadcom.com", "ARM": "arm.com",
    "NFLX": "netflix.com", "DIS": "thewaltdisneycompany.com",
    "CMCSA": "comcast.com", "TMUS": "t-mobile.com", "VZ": "verizon.com",
    "T": "att.com", "WMT": "walmart.com", "COST": "costco.com",
    "HD": "homedepot.com", "LOW": "lowes.com", "TGT": "target.com",
    "KO": "coca-colacompany.com", "PEP": "pepsico.com", "PM": "pmi.com",
    "MDLZ": "mondelezinternational.com", "CL": "colgatepalmolive.com",
    "JNJ": "jnj.com", "LLY": "lilly.com", "ABBV": "abbvie.com",
    "MRK": "merck.com", "PFE": "pfizer.com", "AMGN": "amgen.com",
    "GILD": "gilead.com", "UNH": "unitedhealthgroup.com",
    "CVS": "cvshealth.com", "AMZN": "amazon.com", "TSLA": "tesla.com",
    "JPM": "jpmorganchase.com", "BAC": "bankofamerica.com",
    "WFC": "wellsfargo.com", "C": "citigroup.com", "GS": "goldmansachs.com",
    "MS": "morganstanley.com", "V": "visa.com", "BLK": "blackrock.com",
    "SPGI": "spglobal.com", "AAPL": "apple.com", "MSFT": "microsoft.com",
    "NVDA": "nvidia.com", "XOM": "exxonmobil.com", "CVX": "chevron.com",
    "COP": "conocophillips.com", "GE": "ge.com", "CAT": "caterpillar.com",
    "RTX": "rtx.com", "BA": "boeing.com", "HON": "honeywell.com",
    "UPS": "ups.com", "FDX": "fedex.com", "NEE": "nexteraenergy.com",
    "DUK": "duke-energy.com", "SO": "southerncompany.com",
    "LIN": "linde.com", "APD": "airproducts.com", "SHW": "sherwin-williams.com",
    "PLD": "prologis.com", "AMT": "american-tower.com", "EQIX": "equinix.com",
    "SPG": "simon.com", "O": "realtyincome.com", "WELL": "welltower.com",
}


def slug(name):
    s = name.lower()
    s = re.sub(r"\b(incorporated|inc|corporation|corp|company|co|plc|ltd|limited|"
               r"holdings|group|the|class [a-z] common stock|common stock)\b", "", s)
    s = re.sub(r"[^a-z0-9]+", "", s)
    return s


def heuristic(stock):
    s = slug(stock["name"])
    if len(s) >= 4:
        return s + ".com"
    return None


def normalize(raw):
    if not raw or str(raw).startswith("ERR:"):
        return None
    raw = str(raw).strip().lower()
    if not raw or raw in ("none", "n/a", "-"):
        return None
    raw = re.sub(r"^https?://", "", raw)
    raw = re.sub(r"^www\.", "", raw)
    raw = raw.split("/")[0].split("?")[0].strip()
    if "." not in raw or " " in raw:
        return None
    return raw


def fetch_domain(sym):
    try:
        url = f"https://api.nasdaq.com/api/company/{urllib.parse.quote(sym)}/company-profile"
        doc = json.loads(urllib.request.urlopen(
            urllib.request.Request(url, headers=UA), timeout=15).read())
        data = doc.get("data") or {}
        cu = data.get("CompanyUrl")
        return normalize(cu.get("value") if isinstance(cu, dict) else cu)
    except Exception:  # noqa: BLE001
        return None


def get(url, tries=2):
    for _ in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            return urllib.request.urlopen(req, timeout=15).read()
        except Exception:  # noqa: BLE001
            continue
    return None


def generic_hashes():
    out = set()
    for size in (64, 128):
        raw = get("https://www.google.com/s2/favicons?domain="
                  f"zzzqqqxxxvvv-nonsense-xyz.invalid&sz={size}")
        if raw:
            out.add(hashlib.md5(raw).hexdigest())
    return out


def fetch_logo(domain, bad):
    """Pick the crispest available artwork and trim all transparent padding."""
    candidates = [
        f"https://{domain}/apple-touch-icon.png",
        f"https://www.google.com/s2/favicons?domain={domain}&sz=128",
        f"https://icons.duckduckgo.com/ip3/{domain}.ico",
    ]
    best, best_score = None, 0
    for url in candidates:
        raw = get(url, tries=1)
        if not raw or hashlib.md5(raw).hexdigest() in bad:
            continue
        try:
            im = Image.open(io.BytesIO(raw)).convert("RGBA")
            bbox = im.getbbox()
            if not bbox:
                continue
            im = im.crop(bbox)
            w, h = im.size
            if w < 8 or h < 8:
                continue
            score = min(w, h) * (w * h) ** 0.25
            if score > best_score:
                best, best_score = im, score
        except Exception:  # noqa: BLE001
            continue
    if best is None:
        return None
    best.thumbnail((CELL, CELL), Image.Resampling.LANCZOS)
    return best


def main():
    universe = json.load(open(os.path.join(DATA, "universe.json")))["stocks"]
    cache = {}
    if os.path.exists(DOMAIN_CACHE):
        try:
            cache = json.load(open(DOMAIN_CACHE))
        except Exception:  # noqa: BLE001
            cache = {}

    todo = [s for s in universe if s["y"] not in cache]
    if todo:
        print(f"looking up {len(todo)} company domains from NASDAQ…", flush=True)
        t0 = time.time()
        with ThreadPoolExecutor(16) as pool:
            got = list(pool.map(fetch_domain, [s["y"] for s in todo]))
        for s, d in zip(todo, got):
            cache[s["y"]] = d or heuristic(s)
        print(f"  done in {int(time.time()-t0)}s", flush=True)
    json.dump(cache, open(DOMAIN_CACHE, "w"), indent=0)

    bad = generic_hashes()
    print("fetching favicons…", flush=True)
    t0 = time.time()
    jobs = []
    for i, s in enumerate(universe):
        sym = s.get("s") or s["symbol"]
        d = OVERRIDES.get(sym) or OVERRIDES.get(s["y"]) or cache.get(s["y"])
        jobs.append((i, sym, d))

    with ThreadPoolExecutor(12) as pool:
        logos = list(pool.map(lambda j: fetch_logo(j[2], bad) if j[2] else None, jobs))

    sheet = Image.new("RGBA", (COLS * CELL, ((len(universe) + COLS - 1) // COLS) * CELL),
                      (0, 0, 0, 0))
    mapping = {}
    for (i, sym, domain), im in zip(jobs, logos):
        if im is None:
            continue
        # Bake the circle and the artwork into ONE cell so the runtime can
        # never draw them at different positions or sizes.
        tile = Image.new("RGBA", (CELL, CELL), (0, 0, 0, 0))
        pad = (CELL - DISC) // 2
        ImageDraw.Draw(tile).ellipse((pad, pad, pad + DISC - 1, pad + DISC - 1),
                                      fill=(255, 255, 255, 255))
        art = im.copy()
        art.thumbnail((ART, ART), Image.Resampling.LANCZOS)
        tile.alpha_composite(art, ((CELL - art.width) // 2, (CELL - art.height) // 2))
        sheet.alpha_composite(tile, ((i % COLS) * CELL, (i // COLS) * CELL))
        mapping[sym] = i

    sheet.save(os.path.join(PUBLIC, "logos.png"), optimize=True)
    with open(os.path.join(PUBLIC, "logos.js"), "w", encoding="utf-8") as fh:
        fh.write("window.HEATMAP_LOGOS=")
        json.dump({"map": mapping, "size": CELL, "cols": COLS, "art": ART}, fh,
                  separators=(",", ":"))
        fh.write(";\n")
    print(f"{len(mapping)}/{len(universe)} logos in {int(time.time()-t0)}s -> "
          f"public/logos.png ({os.path.getsize(os.path.join(PUBLIC,'logos.png'))//1024} KB)")


if __name__ == "__main__":
    main()
