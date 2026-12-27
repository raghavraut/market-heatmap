#!/usr/bin/env python3
"""
Build the stock universe for the heatmap.

Sources (all real, no synthetic data):
  * NASDAQ screener API  -> full US listing universe: symbol, name, market cap,
                            sector, industry, country
  * S&P 500 constituents (datasets/s-and-p-500-companies) -> official GICS
                            sector / sub-industry for the largest ~500 names
  * NASDAQ industry taxonomy -> rule mapped to GICS-style sectors/industries
                            for everything else

Output: data/universe.json
"""
import csv
import json
import os
import re
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
os.makedirs(DATA, exist_ok=True)

UA = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    "Accept": "application/json,text/plain,*/*",
}

NASDAQ_URL = ("https://api.nasdaq.com/api/screener/stocks"
              "?tableonly=true&limit=10000&offset=0&download=true")
SP500_URL = ("https://raw.githubusercontent.com/datasets/s-and-p-500-companies/"
             "main/data/constituents.csv")


def http_get(url, timeout=20, tries=2):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            return urllib.request.urlopen(req, timeout=timeout).read()
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(1.5 * (i + 1))
    raise RuntimeError(f"GET {url} failed: {last}")


# --------------------------------------------------------------------------
# security filtering: keep ordinary common stock / ADRs / LP units only
# --------------------------------------------------------------------------
BAD_NAME = re.compile(
    r"(warrant|\bunits?\b|\brights?\b|preferred|preference|depositary|"
    r"\bnotes?\b|\bbonds?\b|debenture|\bzones\b|\bstrats\b|when issued|ex-distributed|"
    r"\bfund\b|\betf\b|\betn\b|royalty trust|trust for .*\bseries\b|% )", re.I)
GOOD_NAME = re.compile(r"(american depositary|common units representing)", re.I)
SYMBOL_OK = re.compile(r"^[A-Z]{1,5}(?:[./-][A-Z]{1,2})?$")

# Names that are genuinely common equity even though they trip a keyword
FORCE_KEEP = {"MPLX", "ET", "EPD", "PAA", "PAGP", "WES", "ENLC", "GLP", "SUN",
              "NGL", "DKL", "HEP", "SHLX", "BPMP", "USAC", "CQP", "GEL"}
# Extra listings worth showing that the screener leaves sector-less
MANUAL = {
    "BRK/B": ("Berkshire Hathaway Inc.", "Financials", "Diversified Financials"),
}


def keep(row):
    sym = row["symbol"].strip().upper()
    name = row.get("name") or ""
    if not SYMBOL_OK.match(sym):
        return False
    if row.get("country") != "United States":
        return False
    if sym in FORCE_KEEP:
        return True
    if sym in MANUAL:
        return True
    if GOOD_NAME.search(name):
        return True
    if BAD_NAME.search(name):
        return False
    if not row.get("sector") or not row.get("industry"):
        return False
    try:
        if float(row.get("marketCap") or 0) <= 0:
            return False
    except ValueError:
        return False
    return True


# --------------------------------------------------------------------------
# NASDAQ taxonomy -> GICS-ish sector names (Finviz style)
# --------------------------------------------------------------------------
SECTOR_MAP = {
    "Technology": "Technology",
    "Finance": "Financials",
    "Health Care": "Health Care",
    "Consumer Discretionary": "Consumer Cyclical",
    "Consumer Staples": "Consumer Defensive",
    "Industrials": "Industrials",
    "Energy": "Energy",
    "Utilities": "Utilities",
    "Real Estate": "Real Estate",
    "Basic Materials": "Basic Materials",
    "Telecommunications": "Communication Services",
    "Miscellaneous": "Industrials",
    "": "Other",
}

GICS_MAP = {
    "Information Technology": "Technology",
    "Communication Services": "Communication Services",
    "Consumer Discretionary": "Consumer Cyclical",
    "Consumer Staples": "Consumer Defensive",
    "Financials": "Financials",
    "Health Care": "Health Care",
    "Industrials": "Industrials",
    "Energy": "Energy",
    "Utilities": "Utilities",
    "Real Estate": "Real Estate",
    "Materials": "Basic Materials",
}

# industry keyword -> sector, checked in order
INDUSTRY_SECTOR_RULES = [
    (r"real estate investment trust|real estate", "Real Estate"),
    (r"bank|savings institution|investment manager|investment banker|broker|"
     r"insurance|insurer|reinsurance|finance: consumer|diversified financial|"
     r"credit service|mortgage|specialty finance", "Financials"),
    (r"biotechnology|pharmaceutic|medical|health care|hospital|nursing|"
     r"managed health|drug|diagnostic|life science", "Health Care"),
    (r"oil|gas |natural gas|petroleum|coal|drilling|energy", "Energy"),
    (r"electric utilities|water supply|power generation|gas distribut|"
     r"utility", "Utilities"),
    (r"semiconductor|computer software|computer manufacturing|computer peripheral|"
     r"edp services|computer communications|electronic components|"
     r"data processing|software|internet", "Technology"),
    (r"telecommunications service|cable|broadcasting|advertising|publishing|"
     r"movies/entertainment|newspaper|media", "Communication Services"),
    (r"chemical|metal|mining|steel|aluminum|precious metals|forest products|"
     r"paper|gold|silver|agricultural chemical", "Basic Materials"),
    (r"packaged foods|beverages|farming|food distribut|food chains|meat|"
     r"package goods|cosmetic|tobacco|household|grocery|drug stores|"
     r"specialty stores.*food", "Consumer Defensive"),
    (r"retail|restaurant|hotel|resort|auto manufactur|auto parts|apparel|shoe|"
     r"recreation|leisure|gaming|casino|homebuilding|home furnish|"
     r"catalog|department/specialty|consumer electronics|travel", "Consumer Cyclical"),
    (r"aerospace|military|industrial machinery|airlines|railroad|trucking|"
     r"marine transportation|engineering|construction|waste|business services|"
     r"commercial services|staffing|outsourcing|consulting|security|"
     r"environmental|freight|logistics|electrical products|industrial specialties|"
     r"metal fabrication|tools|hardware|packaging|containers", "Industrials"),
]

# NASDAQ industry string -> short, readable industry label
INDUSTRY_LABEL = {
    "Computer Software: Prepackaged Software": "Software",
    "Computer Software: Programming Data Processing": "Internet & Software",
    "Semiconductors": "Semiconductors",
    "Computer Manufacturing": "Computer Hardware",
    "Computer Communications Equipment": "Communications Equipment",
    "Computer peripheral equipment": "Computer Hardware",
    "EDP Services": "IT Services",
    "Electronic Components": "Electronic Components",
    "Electrical Products": "Electrical Equipment",
    "Real Estate Investment Trusts": "REITs",
    "Major Banks": "Banks",
    "Commercial Banks": "Banks",
    "Savings Institutions": "Banks & Thrifts",
    "Investment Managers": "Asset Management",
    "Investment Bankers/Brokers/Service": "Capital Markets",
    "Finance: Consumer Services": "Consumer Finance",
    "Property-Casualty Insurers": "Insurance",
    "Life Insurance": "Insurance",
    "Specialty Insurers": "Insurance",
    "Insurance Agents, Brokers & Service": "Insurance",
    "Biotechnology: Pharmaceutical Preparations": "Pharmaceuticals",
    "Biotechnology: Biological Products (No Diagnostic Substances)": "Biotechnology",
    "Biotechnology: Laboratory Analytical Instruments": "Life Science Tools",
    "Biotechnology: In Vitro & In Vivo Diagnostic Substances": "Diagnostics",
    "Biotechnology: Commercial Physical & Biological Resarch": "Biotechnology",
    "Medical/Dental Instruments": "Medical Devices",
    "Medical Specialities": "Medical Devices",
    "Medical/Nursing Services": "Health Care Services",
    "Medical Electronics": "Medical Devices",
    "Precision Instruments": "Medical Devices",
    "Ophthalmic Goods": "Medical Devices",
    "Managed Health Care": "Health Care Plans",
    "Hospital/Nursing Management": "Health Care Facilities",
    "Oil & Gas Production": "Oil & Gas E&P",
    "Integrated oil Companies": "Integrated Oil & Gas",
    "Oil Refining/Marketing": "Oil Refining",
    "Oilfield Services/Equipment": "Oil Equipment & Services",
    "Oil & Gas Field Machinery": "Oil Equipment & Services",
    "Natural Gas Distribution": "Gas Utilities",
    "Electric Utilities: Central": "Electric Utilities",
    "Power Generation": "Power Generation",
    "Water, Sewage & Other Systems": "Water Utilities",
    "Industrial Machinery/Components": "Industrial Machinery",
    "Industrial Specialties": "Industrial Specialties",
    "Metal Fabrications": "Metal Fabrication",
    "Military/Government/Technical": "Aerospace & Defense",
    "Aerospace": "Aerospace & Defense",
    "Major Chemicals": "Chemicals",
    "Specialty Chemicals": "Specialty Chemicals",
    "Package Goods/Cosmetics": "Household & Personal Products",
    "Packaged Foods": "Packaged Foods",
    "Beverages (Production/Distribution)": "Beverages",
    "Farming/Seeds/Milling": "Farm Products",
    "Food Distributors": "Food Distribution",
    "Food Chains": "Grocery Stores",
    "Meat/Poultry/Fish": "Packaged Foods",
    "Department/Specialty Retail Stores": "Retail",
    "RETAIL: Building Materials": "Home Improvement Retail",
    "Retail-Apparel and Accessory Stores": "Apparel Retail",
    "Retail-Auto Dealers and Gas Stations": "Auto Dealerships",
    "Retail-Drug Stores and Proprietary Stores": "Drug Stores",
    "Catalog/Specialty Distribution": "Internet Retail",
    "Restaurants": "Restaurants",
    "Hotels/Resorts": "Hotels & Lodging",
    "Hotels/Resorts/Motel": "Hotels & Lodging",
    "Services-Misc. Amusement & Recreation": "Leisure & Recreation",
    "Movies/Entertainment": "Entertainment",
    "Broadcasting": "Broadcasting",
    "Cable & Other Pay Television Services": "Media",
    "Advertising": "Advertising",
    "Publishing": "Publishing",
    "Newspapers/Magazines": "Publishing",
    "Telecommunications Equipment": "Telecom Equipment",
    "Telecommunications Service Providers": "Telecom Services",
    "Auto Manufacturing": "Auto Manufacturers",
    "Auto Parts:O.E.M.": "Auto Parts",
    "Automotive Aftermarket": "Auto Parts",
    "Homebuilding": "Homebuilding",
    "Home Furnishings": "Home Furnishings",
    "Apparel": "Apparel",
    "Shoe Manufacturing": "Footwear",
    "Recreational Games/Products": "Leisure & Recreation",
    "Air Freight/Delivery Services": "Air Freight & Logistics",
    "Air Freight/Couriers": "Air Freight & Logistics",
    "Airlines, Air Couriers": "Airlines",
    "Railroads": "Railroads",
    "Trucking Freight/Courier Services": "Trucking",
    "Marine Transportation": "Marine Shipping",
    "Engineering & Construction": "Engineering & Construction",
    "Environmental Services": "Waste & Environmental",
    "Diversified Commercial Services": "Commercial Services",
    "Business Services": "Business Services",
    "Professional Services": "Professional Services",
    "Diversified Manufacture": "Conglomerates",
    "Steel/Iron Ore": "Steel",
    "Aluminum": "Aluminum",
    "Precious Metals": "Precious Metals",
    "Metal Mining": "Mining",
    "Gold and Silver Ores": "Gold & Silver",
    "Forest Products": "Forest Products",
    "Paper": "Paper & Forest Products",
    "Tobacco": "Tobacco",
    "Investment Grade Bonds": "Fixed Income",
}


def pretty_industry(raw):
    if raw in INDUSTRY_LABEL:
        return INDUSTRY_LABEL[raw]
    s = raw
    s = re.sub(r"^(Biotechnology|Computer Software|RETAIL|Finance|Medical|"
               r"Services|Retail)\s*[:/-]\s*", "", s, flags=re.I)
    s = re.sub(r"\(.*?\)", "", s)
    s = s.replace("&", " & ").replace("  ", " ").strip(" -:")
    s = re.sub(r"\s+", " ", s)
    if len(s) > 30:
        s = s[:29].rstrip() + "…"
    return s.title() if s else "Diversified"


def map_sector(nasdaq_sector, industry):
    for pattern, sector in INDUSTRY_SECTOR_RULES:
        if re.search(pattern, industry, re.I):
            return sector
    return SECTOR_MAP.get(nasdaq_sector, "Other")


def yahoo_symbol(sym):
    """NASDAQ uses BRK/B and OXY.WS; Yahoo uses BRK-B / OXY-WS."""
    return sym.replace("/", "-").replace(".", "-")


# --------------------------------------------------------------------------
# Canonical industry labels: GICS sub-industries and NASDAQ industry strings
# are merged onto one short, human-readable label so the mosaic groups cleanly.
# canonical label -> authoritative sector
# --------------------------------------------------------------------------
CANON = {}


def _canon(label, sector, *aliases):
    CANON[label.lower()] = (label, sector)
    for a in aliases:
        CANON[a.lower()] = (label, sector)


_canon("Semiconductors", "Technology", "Semiconductor Materials & Equipment")
_canon("Software", "Technology", "Systems Software", "Application Software",
       "Internet & Software", "Computer Software & Periphera…",
       "Computer Software & Peripheral Equipment")
_canon("Computer Hardware", "Technology",
       "Technology Hardware, Storage & Peripherals", "Computer Manufacturing")
_canon("Electronic Equipment", "Technology", "Electronic Components",
       "Electronic Equipment & Instruments", "Electronic Manufacturing Services",
       "Technology Distributors", "Computer peripheral equipment")
_canon("IT Services", "Technology", "IT Consulting & Other Services",
       "EDP Services", "Data Processing & Outsourced Services")
_canon("Communications Equipment", "Technology", "Telecom Equipment",
       "Computer Communications Equipment")
_canon("Internet Infrastructure", "Technology",
       "Internet Services & Infrastructure")

_canon("Interactive Media", "Communication Services",
       "Interactive Media & Services")
_canon("Entertainment", "Communication Services", "Movies & Entertainment",
       "Movies/Entertainment", "Interactive Home Entertainment")
_canon("Telecom Services", "Communication Services",
       "Integrated Telecommunication Services", "Wireless Telecommunication Services",
       "Telecommunications Service Providers")
_canon("Media & Broadcasting", "Communication Services", "Media", "Broadcasting",
       "Cable & Satellite", "Radio And Television Broadcas…",
       "Cable & Other Pay Television Services")
_canon("Publishing & Advertising", "Communication Services", "Publishing",
       "Advertising", "Newspapers/Magazines")

_canon("Banks", "Financials", "Diversified Banks", "Regional Banks",
       "Major Banks", "Commercial Banks", "Savings Institutions",
       "Banks & Thrifts")
_canon("Insurance", "Financials", "Property & Casualty Insurance",
       "Life & Health Insurance", "Multi-line Insurance", "Insurance Brokers",
       "Accident & Health Insurance", "Property-Casualty Insurers",
       "Specialty Insurers", "Life Insurance", "Reinsurance",
       "Insurance Agents, Brokers & Service")
_canon("Asset Management", "Financials", "Asset Management & Custody Banks",
       "Investment Managers")
_canon("Capital Markets", "Financials", "Investment Banking & Brokerage",
       "Financial Exchanges & Data", "Investment Bankers/Brokers/Service",
       "Investors Services", "Diversified Financial Services")
_canon("Diversified Financials", "Financials")
_canon("Payments & Processing", "Financials",
       "Transaction & Payment Processing Services")
_canon("Consumer Finance", "Financials", "Finance: Consumer Services",
       "Credit Services")
_canon("Mortgage Finance", "Financials", "Mortgage REITs", "Mortgage Finance")

_canon("Pharmaceuticals", "Health Care",
       "Biotechnology: Pharmaceutical Preparations", "Major Pharmaceuticals")
_canon("Biotechnology", "Health Care",
       "Biotechnology: Biological Products (No Diagnostic Substances)")
_canon("Medical Devices", "Health Care", "Health Care Equipment",
       "Health Care Supplies", "Medical/Dental Instruments", "Medical Specialities",
       "Medical Electronics", "Precision Instruments", "Ophthalmic Goods")
_canon("Life Science Tools", "Health Care", "Life Sciences Tools & Services",
       "Diagnostics", "Biotechnology: Laboratory Analytical Instruments")
_canon("Health Care Services", "Health Care", "Health Care Facilities",
       "Medical/Nursing Services", "Hospital/Nursing Management")
_canon("Health Care Plans", "Health Care", "Managed Health Care")
_canon("Health Care Distributors", "Health Care")
_canon("Health Care Technology", "Health Care")

_canon("Aerospace & Defense", "Industrials", "Military/Government/Technical",
       "Aerospace")
_canon("Industrial Machinery", "Industrials",
       "Industrial Machinery & Supplies & Components", "Industrial Specialties",
       "Fluid Controls", "Tools/Hardware", "Industrial Machinery/Components")
_canon("Heavy Machinery", "Industrials",
       "Construction Machinery & Heavy Transportation Equipment",
       "Agricultural & Farm Machinery", "Construction/Ag Equipment/Tru…")
_canon("Electrical Equipment", "Industrials", "Electrical Components & Equipment",
       "Heavy Electrical Equipment", "Electrical Products")
_canon("Building Products", "Industrials", "Building Materials")
_canon("Construction & Engineering", "Industrials", "Engineering & Construction",
       "Water Sewer Pipeline Comm & P…")
_canon("Environmental Services", "Industrials",
       "Environmental & Facilities Services", "Waste & Environmental",
       "Pollution Control Equipment")
_canon("Business Services", "Industrials", "Diversified Support Services",
       "Commercial Services", "Professional Services", "Research & Consulting Services",
       "Human Resource & Employment Services", "Misc Corporate Leasing Servic…",
       "Diversified Commercial Services", "Rental/Leasing Companies",
       "Specialized Consumer Services", "Other Consumer Services")
_canon("Freight & Logistics", "Industrials", "Air Freight & Logistics",
       "Cargo Ground Transportation", "Trucking", "Transportation Services",
       "Air Freight/Couriers", "Trucking Freight/Courier Services")
_canon("Airlines", "Industrials", "Passenger Airlines", "Airlines, Air Couriers")
_canon("Railroads", "Industrials", "Rail Transportation")
_canon("Marine Shipping", "Industrials", "Marine Transportation")
_canon("Ground Transport", "Industrials", "Passenger Ground Transportation")
_canon("Conglomerates", "Industrials", "Industrial Conglomerates",
       "Multi-Sector Companies", "Diversified Manufacture")
_canon("Distributors", "Industrials", "Trading Companies & Distributors",
       "Electronics Distribution")
_canon("Metal Fabrication", "Industrials", "Metal Fabrications")
_canon("Staffing & Employment", "Industrials")

_canon("Auto Manufacturers", "Consumer Cyclical", "Automobile Manufacturers",
       "Auto Manufacturing")
_canon("Auto Parts", "Consumer Cyclical", "Auto Parts:O.E.M.",
       "Automotive Aftermarket")
_canon("Auto Dealerships", "Consumer Cyclical", "Automotive Retail",
       "Retail-Auto Dealers and Gas Stations")
_canon("Internet & Direct Retail", "Consumer Cyclical", "Broadline Retail",
       "Internet Retail", "Catalog/Specialty Distribution")
_canon("Specialty Retail", "Consumer Cyclical", "Apparel Retail",
       "Clothing/Shoe/Accessory Stores", "Other Specialty Retail",
       "Other Specialty Stores", "Retail", "Homefurnishing Retail",
       "Computer & Electronics Retail", "Retail-Apparel and Accessory Stores")
_canon("Home Improvement Retail", "Consumer Cyclical", "RETAIL: Building Materials")
_canon("Restaurants", "Consumer Cyclical")
_canon("Hotels & Travel", "Consumer Cyclical", "Hotels, Resorts & Cruise Lines",
       "Hotels & Lodging", "Hotels/Resorts", "Hotels/Resorts/Motel")
_canon("Homebuilding", "Consumer Cyclical")
_canon("Household Durables", "Consumer Cyclical", "Home Furnishings",
       "Consumer Electronics/Applianc…", "Durable Goods", "Leisure Products",
       "Recreational Games/Products")
_canon("Apparel & Footwear", "Consumer Cyclical",
       "Apparel, Accessories & Luxury Goods", "Apparel", "Footwear",
       "Garments And Clothing", "Shoe Manufacturing")
_canon("Leisure & Gaming", "Consumer Cyclical", "Casinos & Gaming",
       "Leisure & Recreation", "Services-Misc. Amusement & Recreation")

_canon("Staples Retail", "Consumer Defensive",
       "Consumer Staples Merchandise Retail", "Food Retail", "Grocery Stores",
       "Food Chains", "Department/Specialty Retail Stores")
_canon("Packaged Foods", "Consumer Defensive", "Packaged Foods & Meats",
       "Meat/Poultry/Fish")
_canon("Beverages", "Consumer Defensive", "Soft Drinks & Non-alcoholic Beverages",
       "Distillers & Vintners", "Beverages (Production/Distribution)")
_canon("Household & Personal Products", "Consumer Defensive",
       "Personal Care Products", "Household Products", "Package Goods/Cosmetics")
_canon("Tobacco", "Consumer Defensive")
_canon("Food Distribution", "Consumer Defensive", "Food Distributors")
_canon("Agricultural Products", "Consumer Defensive",
       "Agricultural Products & Services", "Farm Products", "Farming/Seeds/Milling")
_canon("Drug Stores", "Consumer Defensive",
       "Retail-Drug Stores and Proprietary Stores")

_canon("Integrated Oil & Gas", "Energy", "Integrated oil Companies")
_canon("Oil & Gas E&P", "Energy", "Oil & Gas Exploration & Production",
       "Oil & Gas Production")
_canon("Oil Refining & Marketing", "Energy", "Oil & Gas Refining & Marketing",
       "Oil Refining/Marketing")
_canon("Oil Equipment & Services", "Energy", "Oil & Gas Equipment & Services",
       "Oilfield Services/Equipment", "Oil And Gas Field Machinery",
       "Oil & Gas Field Machinery")
_canon("Midstream & Pipelines", "Energy", "Oil & Gas Storage & Transportation",
       "Oil/Gas Transmission")

_canon("Electric Utilities", "Utilities", "Electric Utilities: Central")
_canon("Multi-Utilities", "Utilities")
_canon("Gas Utilities", "Utilities", "Natural Gas Distribution")
_canon("Water Utilities", "Utilities", "Water Supply",
       "Water, Sewage & Other Systems")
_canon("Independent Power", "Utilities",
       "Independent Power Producers & Energy Traders", "Power Generation")

_canon("Chemicals", "Basic Materials", "Major Chemicals", "Commodity Chemicals")
_canon("Specialty Chemicals", "Basic Materials", "Paints/Coatings")
_canon("Industrial Gases", "Basic Materials")
_canon("Steel", "Basic Materials", "Steel/Iron Ore")
_canon("Mining & Metals", "Basic Materials", "Mining", "Copper", "Aluminum",
       "Metal Mining", "Mining & Quarrying Of Nonmeta…")
_canon("Gold & Precious Metals", "Basic Materials", "Gold", "Precious Metals",
       "Gold and Silver Ores")
_canon("Construction Materials", "Basic Materials")
_canon("Fertilizers", "Basic Materials", "Fertilizers & Agricultural Chemicals")
_canon("Paper & Packaging", "Basic Materials",
       "Paper & Plastic Packaging Products & Materials", "Forest Products",
       "Paper", "Containers/Packaging", "Metal, Glass & Plastic Containers",
       "Plastic Products")

_canon("REITs", "Real Estate", "Health Care REITs", "Retail REITs",
       "Data Center REITs", "Telecom Tower REITs", "Industrial REITs",
       "Self-Storage REITs", "Multi-Family Residential REITs", "Office REITs",
       "Hotel & Resort REITs", "Other Specialized REITs",
       "Single-Family Residential REITs", "Timber REITs",
       "Real Estate Investment Trusts", "Real Estate")
_canon("Real Estate Services", "Real Estate")


def canonicalise(industry, sector):
    hit = CANON.get(industry.strip().lower())
    if hit:
        return hit
    return industry, sector


def build(limit=1000, verbose=True):
    raw_path = os.path.join(DATA, "nasdaq_universe_raw.json")
    try:
        rows = json.loads(http_get(NASDAQ_URL).decode())["data"]["rows"]
        with open(raw_path, "w", encoding="utf-8") as fh:
            json.dump(rows, fh)
    except Exception as exc:  # noqa: BLE001
        print("NASDAQ screener unavailable, using cache:", exc)
        with open(raw_path, encoding="utf-8") as fh:
            rows = json.load(fh)

    gics = {}
    gics_path = os.path.join(DATA, "sp500_gics.csv")
    try:
        csv_text = http_get(SP500_URL).decode()
        with open(gics_path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(csv_text.replace("\r\n", "\n"))
    except Exception as exc:  # noqa: BLE001
        print("S&P GICS list unavailable, using cache:", exc)
        with open(gics_path, encoding="utf-8") as fh:
            csv_text = fh.read()
    for r in csv.DictReader(csv_text.splitlines()):
        gics[r["Symbol"].strip().upper().replace(".", "-")] = (
            GICS_MAP.get(r["GICS Sector"].strip(), r["GICS Sector"].strip()),
            r["GICS Sub-Industry"].strip(),
        )

    out = []
    seen = set()
    for row in rows:
        sym = row["symbol"].strip().upper()
        if sym in seen or not keep(row):
            continue
        seen.add(sym)
        name = row["name"]
        name = re.sub(r"\s+(Common Stock|Common Shares|Capital Stock|"
                      r"Class [A-Z] Common Stock|Ordinary Shares).*$", "", name)
        name = re.sub(r"\s*\((The|DE|New|PA)\)\s*$", "", name).strip()
        ysym = yahoo_symbol(sym)
        if sym in MANUAL:
            name, sector, industry = MANUAL[sym]
        elif ysym in gics:
            sector, industry = gics[ysym]
        else:
            sector = map_sector(row["sector"], row["industry"])
            industry = pretty_industry(row["industry"])
        industry, sector = canonicalise(industry, sector)
        out.append({
            "symbol": sym.replace("/", "."),
            "y": ysym,
            "name": name,
            "sector": sector,
            "industry": industry,
            "cap": float(row.get("marketCap") or 0),
        })

    out.sort(key=lambda r: -r["cap"])
    out = out[:limit]
    payload = {"built": time.time(), "source": "NASDAQ screener + S&P GICS",
               "stocks": out}
    path = os.path.join(DATA, "universe.json")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh)
    os.replace(tmp, path)
    if verbose:
        from collections import Counter
        print(f"universe: {len(out)} stocks -> {path}")
        print("sectors:", Counter(s["sector"] for s in out).most_common())
        print("industries:", len(set(s["industry"] for s in out)))
        print("cap range: $%.1fB .. $%.0fB" % (out[-1]["cap"] / 1e9, out[0]["cap"] / 1e9))
        # tile-size sanity check at 1080p for different weight exponents
        for exp in (1.0, 0.9, 0.8, 0.7):
            w = [s["cap"] ** exp for s in out]
            tot = sum(w)
            areas = [x / tot * (1920 * 1080) for x in w]
            small = sorted(areas)[len(areas) // 10]
            print(f"  exp={exp}: median tile {sorted(areas)[len(areas)//2]:7.0f}px² "
                  f"({sorted(areas)[len(areas)//2]**0.5:.0f}x) "
                  f"p10 {small:6.0f}px² ({small**0.5:.0f}x) "
                  f"min {min(areas):5.0f}px² largest {max(areas)/1e3:.0f}k px²")
    return payload


if __name__ == "__main__":
    build(limit=int(sys.argv[1]) if len(sys.argv) > 1 else 1000)
