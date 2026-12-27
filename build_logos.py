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
from collections import deque
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageDraw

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
ART = 56          # artwork fitted cleanly inside a transparent 64px cell

# Known ticker collisions or non-equity entries to omit from logo lookups.
SKIP = {"JAN", "GJS", "CET"}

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
    "LEN.B": "lennar.com", "LEN-B": "lennar.com",
    "UHAL.B": "uhaul.com", "UHAL-B": "uhaul.com",
}


def slug(name):
    s = name.lower()
    s = re.sub(r"american depositary shares.*$", "", s)
    s = re.sub(r"\b(incorporated|inc|corporation|corp|company|co|plc|ltd|limited|"
               r"holdings|holding|group|the|reit|non-voting|nonvoting|"
               r"series [a-z0-9-]+|class [a-z0-9-]+ common stock|"
               r"class [a-z0-9-]+|common stock|common shares|ordinary shares)\b", "", s)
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


def get(url, tries=2, timeout=6):
    for _ in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            return urllib.request.urlopen(req, timeout=timeout).read()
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


def is_blank_or_solid(im):
    """Reject empty images or flat solid-color squares with no logo detail."""
    px = list(im.get_flattened_data() if hasattr(im, "get_flattened_data") else im.getdata())
    opaque = [(r, g, b) for r, g, b, a in px if a > 64]
    if len(opaque) < 16:
        return True
    # Check luminance spread (also catches blank white/black squares).
    lums = [0.299 * r + 0.587 * g + 0.114 * b for r, g, b in opaque]
    if (max(lums) - min(lums)) < 12 and len(opaque) > len(px) * 0.85:
        return True
    return False


def remove_bg(im):
    """Flood-fill remove uniform light/white/off-white opaque outer background."""
    im = im.convert("RGBA")
    w, h = im.size
    if w < 4 or h < 4:
        return im
    px = im.load()
    border = []
    for x in range(w):
        border.append(px[x, 0])
        border.append(px[x, h - 1])
    for y in range(1, h - 1):
        border.append(px[0, y])
        border.append(px[w - 1, y])
    opaque_border = [p for p in border if p[3] > 200]
    if len(opaque_border) < len(border) * 0.4:
        return im
    rs = sorted(p[0] for p in opaque_border)
    gs = sorted(p[1] for p in opaque_border)
    bs = sorted(p[2] for p in opaque_border)
    bg = (rs[len(rs) // 2], gs[len(gs) // 2], bs[len(bs) // 2])
    lum = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2]
    # Only strip light neutral backgrounds (white / off-white / light gray).
    if lum < 200 or (max(bg) - min(bg)) > 22:
        return im

    def dist(c):
        return max(abs(c[0] - bg[0]), abs(c[1] - bg[1]), abs(c[2] - bg[2]))

    if sum(1 for p in opaque_border if dist(p) <= 28) / len(opaque_border) < 0.70:
        return im

    seen = [[False] * w for _ in range(h)]
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            c = px[x, y]
            if c[3] == 0 or dist(c) <= 32:
                seen[y][x] = True
                q.append((x, y))
    for y in range(1, h - 1):
        for x in (0, w - 1):
            c = px[x, y]
            if c[3] == 0 or dist(c) <= 32:
                seen[y][x] = True
                q.append((x, y))
    cleared = set()
    while q:
        x, y = q.popleft()
        cleared.add((x, y))
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h and not seen[ny][nx]:
                c = px[nx, ny]
                if c[3] == 0 or dist(c) <= 32:
                    seen[ny][nx] = True
                    q.append((nx, ny))
    for x, y in cleared:
        px[x, y] = (0, 0, 0, 0)

    # Soften 1px anti-aliased edge fringe so no white halo remains.
    fringe = []
    for y in range(h):
        for x in range(w):
            c = px[x, y]
            if c[3] > 0 and dist(c) <= 75 and (max(c[0], c[1], c[2]) - min(c[0], c[1], c[2])) <= 30:
                if any((nx, ny) in cleared for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1))):
                    alpha = int(min(1.0, max(0.0, (dist(c) - 20) / 55.0)) * c[3])
                    fringe.append((x, y, (c[0], c[1], c[2], alpha)))
    for x, y, nc in fringe:
        px[x, y] = nc
    return im


def is_full_bleed(im):
    w, h = im.size
    if w < 16 or h < 16:
        return False
    corners = [im.getpixel((0, 0)), im.getpixel((w - 1, 0)),
               im.getpixel((0, h - 1)), im.getpixel((w - 1, h - 1))]
    if not all(c[3] > 235 for c in corners):
        return False
    return 0.78 <= (w / h) <= 1.28


def bake_cell(im):
    """Center the transparent logo inside a CELLxCELL tile with no background disc."""
    tile = Image.new("RGBA", (CELL, CELL), (0, 0, 0, 0))
    art = im.copy()
    art.thumbnail((ART, ART), Image.Resampling.LANCZOS)
    if is_full_bleed(art):
        w, h = art.size
        r = max(3, int(min(w, h) * 0.16))
        mask = Image.new("L", (w * 4, h * 4), 0)
        ImageDraw.Draw(mask).rounded_rectangle(
            (0, 0, w * 4 - 1, h * 4 - 1), radius=r * 4, fill=255)
        mask = mask.resize((w, h), Image.Resampling.LANCZOS)
        rounded = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        rounded.paste(art, (0, 0), mask)
        art = rounded
    tile.alpha_composite(art, ((CELL - art.width) // 2, (CELL - art.height) // 2))
    return tile


def fetch_logo(domain, bad, ysym=None):
    """Pick the crispest transparent-friendly artwork and strip light outer bg."""
    candidates = []
    if domain:
        candidates += [
            f"https://{domain}/apple-touch-icon.png",
            f"https://www.google.com/s2/favicons?domain={domain}&sz=128",
            f"https://www.google.com/s2/favicons?domain=www.{domain}&sz=128",
            f"https://icons.duckduckgo.com/ip3/{domain}.ico",
        ]
    if ysym:
        candidates += [
            f"https://images.financialmodelingprep.com/symbol/{ysym}.png",
            f"https://assets.parqet.com/logos/symbol/{ysym}?format=png",
        ]
    best, best_score = None, 0
    for url in candidates:
        raw = get(url, tries=1, timeout=5)
        if not raw or hashlib.md5(raw).hexdigest() in bad:
            continue
        try:
            im = remove_bg(Image.open(io.BytesIO(raw)).convert("RGBA"))
            bbox = im.getbbox()
            if not bbox:
                continue
            im = im.crop(bbox)
            w, h = im.size
            if w < 8 or h < 8 or is_blank_or_solid(im):
                continue
            corners_t = sum(
                1 for c in (im.getpixel((0, 0)), im.getpixel((w - 1, 0)),
                            im.getpixel((0, h - 1)), im.getpixel((w - 1, h - 1)))
                if c[3] < 128
            )
            score = min(w, h) * (w * h) ** 0.25 * (1.25 if corners_t >= 3 else 1.0)
            if score > best_score:
                best, best_score = im, score
        except Exception:  # noqa: BLE001
            continue
    if best is None:
        return None
    best.thumbnail((CELL, CELL), Image.Resampling.LANCZOS)
    return best


def main():
    with open(os.path.join(DATA, "universe.json"), encoding="utf-8") as fh:
        universe = json.load(fh)["stocks"]
    cache = {}
    if os.path.exists(DOMAIN_CACHE):
        try:
            with open(DOMAIN_CACHE, encoding="utf-8") as fh:
                cache = json.load(fh)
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
    with open(DOMAIN_CACHE, "w", encoding="utf-8") as fh:
        json.dump(cache, fh, indent=0)

    bad = generic_hashes()
    print("fetching favicons…", flush=True)
    t0 = time.time()
    jobs = []
    for i, s in enumerate(universe):
        sym = s.get("s") or s["symbol"]
        if sym in SKIP:
            continue
        d = OVERRIDES.get(sym) or OVERRIDES.get(s["y"]) or cache.get(s["y"])
        jobs.append((i, sym, s["y"], d))

    # Try fast reliable CDNs alongside corporate apple-touch-icon.
    # Avoid duplicating dead www. calls when the bare domain returns 404.
    with ThreadPoolExecutor(32) as pool:
        logos = list(pool.map(lambda j: fetch_logo(j[3], bad, j[2]), jobs))

    sheet = Image.new("RGBA", (COLS * CELL, ((len(universe) + COLS - 1) // COLS) * CELL),
                      (0, 0, 0, 0))
    mapping = {}
    for (i, sym, _y, _domain), im in zip(jobs, logos):
        if im is None:
            continue
        sheet.alpha_composite(bake_cell(im), ((i % COLS) * CELL, (i // COLS) * CELL))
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
