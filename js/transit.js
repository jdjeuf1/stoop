// Subway trip times, worked out in the browser from the MTA's published weekday
// daytime schedule. This is Dijkstra's shortest-path algorithm: keep expanding the
// cheapest place reached so far until every station has its best time.
import { walkMins } from './geo.js';

const ENTER = 90;      // seconds from the street to the platform
const CHANGE = 60;     // seconds to change trains inside one station
const MAX_WALK = 25;   // minutes you'd walk to a station

export function buildGraph(raw) {
  const next = new Map(), waits = new Map(), transfers = new Map();
  const push = (m, k, v) => m.has(k) ? m.get(k).push(v) : m.set(k, [v]);
  for (const [route, a, b, s] of raw.edges) push(next, a + '|' + route, [b, s]);
  for (const [route, stop, s] of raw.waits) push(waits, stop, [route, s]);
  for (const [a, b, s] of raw.transfers) push(transfers, a, [b, s]);
  const stations = Object.entries(raw.stations).map(([id, [name, lat, lon]]) => ({ id, name, lat, lon }));
  return { next, waits, transfers, stations, routes: raw.routes, byId: new Map(stations.map(s => [s.id, s])) };
}

class Heap {
  a = [];
  push(cost, key) {
    const a = this.a; let i = a.push([cost, key]) - 1;
    while (i) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        let c = 2 * i + 1; if (c >= a.length) break;
        if (c + 1 < a.length && a[c + 1][0] < a[c][0]) c++;
        if (a[i][0] <= a[c][0]) break;
        [a[i], a[c]] = [a[c], a[i]]; i = c;
      }
    }
    return top;
  }
}

export function nearestStations(g, p, count = 3) {
  return g.stations.map(s => ({ ...s, mins: walkMins(p, s), routes: (g.waits.get(s.id) || []).map(w => w[0]) }))
    .filter(s => s.routes.length).sort((x, y) => x.mins - y.mins).slice(0, count);
}

// Walk to the closest station served by any of these lines ("A, C"). Blank means any line.
export function nearestLine(g, p, lines) {
  const want = String(lines || '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  return nearestStations(g, p, Infinity).find(s => !want.length || s.routes.some(r => want.includes(g.routes[r]?.[0].toUpperCase()))) || null;
}

// Returns {mins, walkOnly, legs:[{route, from, to}]} for the quickest trip.
export function trip(g, from, to) {
  const direct = walkMins(from, to);
  const best = new Map(), prev = new Map(), heap = new Heap();
  const relax = (key, cost, via) => {
    if (cost < (best.get(key) ?? Infinity)) { best.set(key, cost); prev.set(key, via); heap.push(cost, key); }
  };
  // Three kinds of state: "in|station" just entered, "on|station|route" riding, "off|station" on a platform after a ride.
  for (const s of g.stations) { const m = walkMins(from, s); if (m <= MAX_WALK) relax('in|' + s.id, m * 60 + ENTER, null); }
  let end = null, endCost = direct * 60;
  while (heap.a.length) {
    const [cost, key] = heap.pop();
    if (cost > best.get(key)) continue;
    if (cost >= endCost) break;
    const [kind, stop, route] = key.split('|');
    if (kind === 'on') {
      for (const [b, s] of g.next.get(stop + '|' + route) || []) relax(`on|${b}|${route}`, cost + s, key);
      relax('off|' + stop, cost, key);
    } else {
      const extra = kind === 'off' ? CHANGE : 0;
      for (const [r, w] of g.waits.get(stop) || []) relax(`on|${stop}|${r}`, cost + extra + w, key);
      for (const [b, s] of g.transfers.get(stop) || []) relax('off|' + b, cost + s, key);
      if (kind === 'off') {
        const walk = walkMins(g.byId.get(stop), to);
        if (walk <= MAX_WALK && cost + walk * 60 < endCost) { endCost = cost + walk * 60; end = key; }
      }
    }
  }
  if (!end) return { mins: Math.round(direct), walkOnly: true, legs: [] };
  const path = []; for (let k = end; k; k = prev.get(k)) path.unshift(k.split('|'));
  const legs = [];
  for (const [kind, stop, route] of path) {
    if (kind !== 'on') { legs.open = false; continue; }
    const name = g.byId.get(stop).name;
    if (legs.open) legs.at(-1).to = name; else legs.push({ route, from: name, to: name });
    legs.open = true;
  }
  return { mins: Math.round(endCost / 60), walkOnly: false, legs: [...legs] };
}
