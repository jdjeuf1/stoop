#!/usr/bin/env python3
"""Builds data/groceries.json: well-known grocery chains in NYC. Re-run about once a month.

  pip install duckdb && python3 scripts/build-groceries.py

Source: Overture Maps places (free, open, monthly). It mixes real supermarkets with delis and
mislabelled shops, so only chains named below are kept. To add a chain, add a line.
"""
import json, math, re, urllib.request
from collections import Counter
from datetime import date
from pathlib import Path
import duckdb

CHAINS = {  # name we show: how it appears in the data
    "Key Food": r"key ?foods?\b", "Food Universe": r"food universe", "Foodtown": r"food ?town\b", "CTown": r"c-? ?town\b", "Fine Fare": r"fine ?fare",
    "Associated Supermarket": r"associated (super|fresh|food)", "Bravo Supermarket": r"bravo (super|fresh|food)", "Pioneer Supermarket": r"pioneer super", "Shop Fair": r"shop ?fair",
    "SuperFresh": r"super ?fresh", "Lidl": r"lidl\b", "Aldi": r"aldi\b", "Trader Joe's": r"trader joe", "Whole Foods Market": r"whole foods", "Stop & Shop": r"(the )?(super )?stop (&|and|n) shop",
    "Western Beef": r"western beef", "Met Fresh": r"met ?(fresh|foods?)\b", "Cherry Valley": r"cherry valley", "Gristedes": r"gristede", "D'Agostino": r"d.?agostino", "Morton Williams": r"morton williams",
    "H Mart": r"h[ -]?mart\b", "Wegmans": r"wegmans", "Fairway Market": r"fairway", "Food Bazaar": r"food bazaar", "ShopRite": r"shop ?rite", "Ideal Food Basket": r"ideal (food|market)",
    "Compare Foods": r"compare foods", "NSA Supermarket": r"nsa super", "Brooklyn Fare": r"brooklyn fare", "Westside Market": r"west ?side market", "Union Market": r"union market", "Food Dynasty": r"food dynasty",
    "Costco": r"costco( wholesale)?$", "BJ's": r"bj.?s wholesale( club)?$",
}
KINDS = {"grocery_store", "organic_grocery_store", "asian_grocery_store", "international_grocery_store", "wholesale_grocer", "warehouse_club_store",
         "specialty_foods_store", "discount_store", "shopping"}  # where the data files many Trader Joe's, Whole Foods and Aldi
NOT_THE_STORE = re.compile(r"wine|liquor|beer|cater|pharmac|bakery|deli\b|gas\b|tire|optical|food court|customer|parking", re.I)
OUT = Path(__file__).resolve().parent.parent / "data" / "groceries.json"


def main():
    listing = urllib.request.urlopen("https://overturemaps-us-west-2.s3.amazonaws.com/?list-type=2&prefix=release/&delimiter=/", timeout=30).read().decode()
    release = sorted(re.findall(r"release/(20[\d.-]+)/", listing))[-1]
    db = duckdb.connect()
    db.execute("install httpfs; load httpfs; set s3_region='us-west-2'")
    any_chain = "^(" + "|".join(CHAINS.values()) + ")"
    rows = db.execute(f"""select names.primary, addresses[1].freeform, taxonomy.primary, confidence, (bbox.xmin+bbox.xmax)/2, (bbox.ymin+bbox.ymax)/2
        from read_parquet('s3://overturemaps-us-west-2/release/{release}/theme=places/type=place/*')
        where bbox.xmin between -74.26 and -73.69 and bbox.ymin between 40.49 and 40.92 and addresses[1].region in ('US-NY','NY')
          and confidence >= .8 and coalesce(operating_status,'') not like '%closed%' and regexp_matches(lower(names.primary), ?)""", [any_chain]).fetchall()
    skipped, stores = Counter(), []
    for name, address, kind, conf, lon, lat in sorted(rows, key=lambda r: -r[3]):
        chain = next(c for c, rx in CHAINS.items() if re.match(rx, name.lower()))
        if kind not in KINDS or not address or NOT_THE_STORE.search(name):
            skipped[kind] += 1
            continue
        # The same store often appears twice under slightly different names.
        if any(s[0] == chain and math.hypot((s[2] - lat) * 111320, (s[3] - lon) * 84400) < 150 for s in stores):
            continue
        stores.append([chain, address, round(lat, 5), round(lon, 5)])
    stores.sort()
    OUT.write_text(json.dumps({"built": date.today().isoformat(), "release": release, "stores": stores}, separators=(",", ":"), ensure_ascii=False))
    print(len(stores), "stores from", release, "|", OUT.stat().st_size // 1024, "KB")
    print(Counter(s[0] for s in stores).most_common())
    print("skipped by category:", skipped.most_common(12))


main()
