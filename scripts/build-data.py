#!/usr/bin/env python3
"""Builds the two data files the site ships with. Re-run every few months.

  python3 scripts/build-data.py

data/subway.json      the subway as a graph: stations, ride times, waits, transfers
data/benchmarks.json  what is normal for each borough, so a landlord can be compared
"""
import csv, io, json, statistics, urllib.parse, urllib.request, zipfile
from collections import defaultdict
from datetime import date
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data"
GTFS = "https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip"
DAY_START, DAY_END = 7 * 3600, 19 * 3600  # weekday daytime service


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "stoop-build/1.0"})
    with urllib.request.urlopen(req, timeout=180) as r:
        return r.read()


def soda(dataset, query):
    url = f"https://data.cityofnewyork.us/resource/{dataset}.json?" + urllib.parse.urlencode({"$query": query})
    return json.loads(fetch(url))


def secs(t):
    h, m, s = map(int, t.split(":"))
    return h * 3600 + m * 60 + s


def subway():
    z = zipfile.ZipFile(io.BytesIO(fetch(GTFS)))
    rows = lambda name: csv.DictReader(io.TextIOWrapper(z.open(name), "utf-8-sig"))
    parent, stations = {}, {}
    for s in rows("stops.txt"):
        parent[s["stop_id"]] = s["parent_station"] or s["stop_id"]
        if s["location_type"] == "1":
            stations[s["stop_id"]] = [s["stop_name"], round(float(s["stop_lat"]), 5), round(float(s["stop_lon"]), 5)]
    routes = {r["route_id"]: [r["route_short_name"], "#" + (r["route_color"] or "6D6E71"), "#" + (r["route_text_color"] or "FFFFFF")]
              for r in rows("routes.txt")}
    weekday = {c["service_id"] for c in rows("calendar.txt") if c["wednesday"] == "1"}
    trips = {t["trip_id"]: (t["route_id"], t["direction_id"]) for t in rows("trips.txt") if t["service_id"] in weekday}

    by_trip = defaultdict(list)
    for st in rows("stop_times.txt"):
        if st["trip_id"] in trips:
            by_trip[st["trip_id"]].append((int(st["stop_sequence"]), parent[st["stop_id"]], secs(st["arrival_time"]), secs(st["departure_time"])))

    rides, departures = defaultdict(list), defaultdict(int)
    for tid, stops in by_trip.items():
        route, direction = trips[tid]
        stops.sort()
        for (_, a, _, dep), (_, b, arr, _) in zip(stops, stops[1:]):
            if DAY_START <= dep < DAY_END:
                rides[route, a, b].append(arr - dep)
                departures[route, a, direction] += 1

    wait = {}
    for (route, stop, _), n in departures.items():
        # average wait is half the gap between trains, capped at 10 minutes
        w = min(600, round((DAY_END - DAY_START) / n / 2))
        wait[route, stop] = min(w, wait.get((route, stop), 600))
    transfers = [[t["from_stop_id"], t["to_stop_id"], int(t["min_transfer_time"] or 180)]
                 for t in rows("transfers.txt") if t["from_stop_id"] != t["to_stop_id"]]
    # Drop one-off trips (fewer than 4 a day) so the router never relies on them.
    edges = [[r, a, b, round(statistics.median(v))] for (r, a, b), v in rides.items() if len(v) >= 4]
    waits = [[r, s, w] for (r, s), w in wait.items()]
    return {"built": date.today().isoformat(), "stations": stations, "routes": routes, "edges": edges, "waits": waits, "transfers": transfers}


def benchmarks():
    """Serious (class B and C) violations issued per 100 homes in 3 years, by borough."""
    since = date.today().replace(year=date.today().year - 3, day=1).isoformat()
    codes = {"MN": "1", "BX": "2", "BK": "3", "QN": "4", "SI": "5"}
    homes = {codes[r["borough"]]: int(r["u"]) for r in soda("64uk-42ks", "select borough,sum(unitsres) as u where unitsres>=3 group by borough")}
    viol = {r["boroid"]: int(r["n"]) for r in soda("wvxf-dwi5", f"select boroid,count(*) as n where class in('B','C') and inspectiondate>='{since}' group by boroid")}
    return {"built": date.today().isoformat(), "since": since, "per100": {b: round(viol[b] / homes[b] * 100, 1) for b in homes}}


if __name__ == "__main__":
    for name, build in (("subway", subway), ("benchmarks", benchmarks)):
        path = OUT / f"{name}.json"
        path.write_text(json.dumps(build(), separators=(",", ":")))
        print(path.name, path.stat().st_size // 1024, "KB")
