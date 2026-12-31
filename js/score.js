// Turns facts into 0-100 scores. Pure functions: no network, no page, easy to test.
// Rule: something we couldn't find is left out and lowers "coverage". It never counts as good or bad.
import { trip, nearestLine } from './transit.js';
import { walkMins } from './geo.js';

const clamp = n => Math.max(0, Math.min(100, Math.round(n)));
// Straight lines between [input, score] points.
export function ramp(x, pts) {
  if (x <= pts[0][0]) return clamp(pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    if (x <= x1) return clamp(y0 + (y1 - y0) * (x - x0) / (x1 - x0));
  }
  return clamp(pts.at(-1)[1]);
}

export const FACTORS = { must: 'Must-haves', rent: 'Rent', commute: 'Getting around', church: 'Church', gym: 'Gym', grocery: 'Groceries', building: 'Building', landlord: 'Landlord' };
export const DEFAULT_WEIGHTS = { must: 3, rent: 3, commute: 3, church: 2, gym: 1, grocery: 2, building: 3, landlord: 2 };
export const FAITHS = {
  '': ['Not looking', null], christian: ['Any Christian church', /christian/i], catholic: ['Catholic', /catholic/i], baptist: ['Baptist', /baptist/i],
  pentecostal: ['Pentecostal', /pentecostal|assembl|church_of_god/i], nondenominational: ['Non-denominational or unlisted', /non.?denominational|christian$|evangelical/i],
  methodist: ['Methodist or AME', /methodist|ame\b/i], presbyterian: ['Presbyterian', /presbyterian/i], lutheran: ['Lutheran', /lutheran/i],
  episcopal: ['Episcopal', /episcopal|anglican/i], orthodox: ['Orthodox Christian', /christian.*orthodox/i], adventist: ['Seventh-day Adventist', /adventist/i],
  muslim: ['Mosque', /muslim/i], jewish: ['Synagogue', /jewish/i],
};

// Things only a listing or a tour can tell you. Each apartment stores yes, no or "doesn't matter" for them.
export const FEATURES = { laundryUnit: 'Washer and dryer in the unit', laundry: 'Washer and dryer in the unit or building', elevator: 'Elevator', bath: 'Own bathroom',
  desk: 'Room for a desk in the bedroom', living: 'Decent-size living room', thermostat: 'Thermostat in the bedroom', climate: 'Heat and air conditioning', gymIn: 'Gym in the building', outdoor: 'Balcony or outdoor space' };
export const featureKeys = p => [...(p.must || []), ...(p.extra || []).map(t => 'x:' + t.toLowerCase())];
export const featureName = k => FEATURES[k] || (k.startsWith('x:') ? k[2].toUpperCase() + k.slice(3) : k);
export function hasFeature(apt, k) { const v = apt.has?.[k]; return !v && k === 'laundry' && apt.has?.laundryUnit === 'yes' ? 'yes' : v; }

export function costs(apt, people) {
  const n = people.length || 1, rent = +apt.rent || 0, utils = +apt.utils || 0, fee = +apt.fee || 0;
  const custom = apt.split || {}, fixed = people.filter(p => +custom[p.id] > 0);
  const left = rent - fixed.reduce((t, p) => t + +custom[p.id], 0), open = n - fixed.length;
  const share = p => +custom[p.id] > 0 ? +custom[p.id] : open ? left / open : 0;
  return { rent, perPerson: Object.fromEntries(people.map(p => [p.id, Math.round(share(p) + utils / n)])), even: Math.round((rent + utils) / n),
    splitOff: fixed.length === n && n > 0 && Math.abs(left) > 1 ? Math.round(left) : 0,
    upfront: Math.round(rent * 2 + fee), upfrontEach: Math.round((rent * 2 + fee) / n), income: rent * 40 };
}

// Walking distance is each person's own call. At 17: 5 min scores 100, 17 min scores 60, 27 min scores 0.
export const WALK = 17;
export const walkLimit = p => +p?.walk || WALK;
const perWalk = (m, limit = WALK) => ramp(m, [[limit * .3, 100], [limit, 60], [limit * 1.6, 0]]);

// Well-known grocery chains in walking distance, closest first. The list ships with the site (data/groceries.json).
export function nearStores(p, stores, limit = WALK) {
  return stores?.map(([name, address, lat, lon]) => ({ name, address, lat, lon, mins: Math.round(walkMins(p, { lat, lon })) })).filter(s => s.mins < limit).sort((a, b) => a.mins - b.mins);
}

// How well one person's grocery preferences are met. "want" is their chains split by commas, or blank for any.
// Every chain they picked is looked up, shown and scored, and the scores are averaged:
//   in walking distance: scored on the walk
//   too far to walk: scored on the quickest trip there
//   not a chain we track: shown, but left out of the average
// If none are walkable, 60% of the nearest other store's score counts instead when that's higher.
// Nothing picked and no chain nearby: left out, because the list doesn't include independent stores.
export function groceryFit(p, want, stores, graph, limit = WALK) {
  if (!stores) return null;
  const near = nearStores(p, stores, limit), words = (want || '').split(',').map(s => s.trim()).filter(Boolean), key = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!words.length) return near[0] ? { score: perWalk(near[0].mins, limit), note: `${near[0].name}, ${near[0].mins} min walk`, hit: near[0], picks: [], alts: [] } : null;
  const is = (s, w) => key(s).includes(key(w));
  const picks = words.map(w => {
    const close = near.find(s => is(s.name, w)); if (close) return { ...close, how: 'walk', near: true, score: perWalk(close.mins, limit) };
    const few = stores.filter(s => is(s[0], w)).map(([name, address, lat, lon]) => ({ name, address, lat, lon, walk: walkMins(p, { lat, lon }) })).sort((a, b) => a.walk - b.walk).slice(0, 4);
    const far = graph && few.map(s => { const t = trip(graph, p, s); return { ...s, mins: t.mins, how: t.walkOnly ? 'walk' : 'by subway' }; }).sort((a, b) => a.mins - b.mins)[0];
    return far ? { ...far, score: ramp(far.mins, [[15, 60], [30, 40], [60, 0]]) } : { name: w, unknown: true };
  }).sort((a, b) => (b.near || 0) - (a.near || 0) || (a.mins ?? 999) - (b.mins ?? 999));
  const hit = picks.find(s => s.near) || null, scored = picks.filter(s => !s.unknown);
  const alts = hit ? [] : near.filter(s => !words.some(w => is(s.name, w))).slice(0, 3);
  if (!scored.length && !alts.length) return null;
  const average = scored.length ? clamp(scored.reduce((t, s) => t + s.score, 0) / scored.length) : 0;
  return { score: hit ? average : Math.max(average, alts[0] ? Math.round(perWalk(alts[0].mins, limit) * .6) : 0), hit, picks, alts, missing: !hit };
}

export function nearestMatch(list, kind, want) {
  if (!list) return undefined;                       // lookup failed
  if (kind === 'church') { const re = FAITHS[want]?.[1]; return list.find(x => re?.test(x.faith) || (re && want !== 'christian' && re.test(x.name))) || null; }
  const words = (want || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  return list.find(x => !words.length || words.some(w => x.name.toLowerCase().includes(w))) || null;
}

export const noHistory = b => !!b?.open && !b.failed?.length && !b.registration && !b.closed && !b.open.A && !b.open.B && !b.open.C && !b.complaints?.length;

export function buildingScore(b) {
  if (!b?.open) return null;
  // No file at all (a brand-new building, say) means unknown, not spotless.
  if (noHistory(b)) return null;
  const why = [], size = Math.max(1, (b.units || 1) / 10);   // 5 problems mean less in 100 homes than in 3
  let s = 100;
  const take = (pts, text) => { if (pts >= 1) { s -= pts; why.push([-Math.round(pts), text]); } };
  take(Math.min(40, b.open.C * 14 / size), `${b.open.C} open class C (immediately hazardous)`);
  take(Math.min(25, b.open.B * 6 / size), `${b.open.B} open class B (hazardous)`);
  if (b.recent) take(Math.min(15, b.recent * 2 / size), `${b.recent} serious violation${b.recent > 1 ? 's' : ''} issued in 3 years`);
  const heat = (b.complaints || []).filter(c => /heat/i.test(c.what)).reduce((t, c) => t + c.n, 0);
  take(Math.min(15, heat * 3 / size), `${heat} heat or hot water complaint${heat > 1 ? 's' : ''} in 3 years`);
  const cases = (b.cases || []).filter(c => c.date >= String(new Date().getFullYear() - 5)).length;
  take(Math.min(15, cases * 8), `${cases} housing court case${cases > 1 ? 's' : ''} in 5 years`);
  if (b.aep) take(30, 'On the city’s worst-buildings enforcement list');
  if (b.bedbugs?.n > 0) take(12, `${b.bedbugs.n} home${b.bedbugs.n > 1 ? 's' : ''} with bedbugs in the last filing`);
  if (b.rats?.[0] && /rat activity/i.test(b.rats[0].result)) take(10, 'Failed its latest rat inspection');
  return { score: clamp(s), why };
}

// 100 homes with the borough's normal number of violations scores 60.
export function landlordScore(l, boro, bench) {
  if (!l || l.recent == null || !l.homes || !bench?.per100[boro]) return null;
  const rate = l.recent / l.homes * 100, normal = bench.per100[boro], ratio = rate / normal;
  return { score: clamp(100 - 40 * ratio), rate: Math.round(rate), normal: Math.round(normal), ratio,
    verdict: ratio < .75 ? 'Better than typical' : ratio <= 1.25 ? 'About typical' : 'Worse than typical', thin: l.buildings < 3 };
}

export function scorePerson(person, apt, people, graph, bench) {
  const r = apt.report || {}, f = {}, flags = [], money = costs(apt, people).perPerson[person.id];
  if (apt.rent && person.maxRent) {
    f.rent = { score: ramp(money / person.maxRent, [[.75, 100], [1, 70], [1.2, 0]]), note: `$${money.toLocaleString()} of $${(+person.maxRent).toLocaleString()} max` };
    if (money > person.maxRent) flags.push(`$${(money - person.maxRent).toLocaleString()} over budget`);
  }
  const trips = graph ? person.places.filter(p => p.lat).map(p => ({ ...p, ...trip(graph, apt, p) })) : [];
  if (trips.length) {
    let total = 0, w = 0;
    for (const t of trips) {
      const k = +t.perWeek || 1, max = +t.max || 45;
      t.score = ramp(t.mins / max, [[.5, 100], [1, 60], [1.6, 0]]); total += t.score * k; w += k;
      if (t.mins > max) flags.push(`${t.label}: ${t.mins} min, over the ${max} limit`);
    }
    f.commute = { score: clamp(total / w), note: trips.map(t => `${t.label} ${t.mins} min`).join(', ') };
  }
  const near = {};
  for (const kind of ['church', 'gym']) {
    if (kind === 'church' && !person.near?.church) continue;
    const hit = near[kind] = nearestMatch(r.nearby?.[kind], kind, person.near?.[kind]);
    if (hit === undefined) continue;
    f[kind] = hit ? { score: perWalk(hit.mins, walkLimit(person)), note: `${hit.name}, ${hit.mins} min walk` } : { score: 0, note: 'None on the map within a mile' };
  }
  const food = groceryFit(apt, person.near?.grocery, bench?.stores, graph, walkLimit(person));
  if (food) { near.grocery = food.hit; f.grocery = food; }
  const musts = featureKeys(person).map(k => ({ name: featureName(k), v: hasFeature(apt, k) })).filter(m => m.v !== 'na');
  if (person.stationMax && graph) {
    const s = nearestLine(graph, apt, person.lines), ok = !!s && Math.round(s.mins) <= person.stationMax, which = person.lines ? `the ${person.lines.toUpperCase()}` : 'the subway';
    musts.push({ name: `${person.stationMax} min walk to ${which}`, v: ok ? 'yes' : 'no', note: s ? `${s.name} is a ${Math.round(s.mins)} min walk` : '' });
  }
  const known = musts.filter(m => m.v);
  if (known.length) f.must = { score: clamp(known.filter(m => m.v === 'yes').length / known.length * 100), note: `${known.filter(m => m.v === 'yes').length} of ${known.length} met${musts.length > known.length ? `, ${musts.length - known.length} still to confirm` : ''}` };
  for (const m of musts) if (m.v === 'no') flags.push(`misses “${m.name}”${m.note ? ` (${m.note})` : ''}`);
  const b = buildingScore(r.building), l = landlordScore(r.landlord, r.building?.boro, bench);
  if (b) f.building = { score: b.score, note: b.why.length ? b.why[0][1] : 'Nothing serious on record' };
  if (l) f.landlord = { score: l.score, note: l.verdict };

  let got = 0, sum = 0, all = 0;
  for (const k in FACTORS) {
    if (k === 'church' && !person.near?.church) continue;
    if (k === 'commute' && !person.places.length) continue;
    if (k === 'must' && !musts.length) continue;
    const w = person.weights?.[k] ?? DEFAULT_WEIGHTS[k]; all += w;
    // Unanswered must-haves shrink that factor's say and lower coverage.
    const say = k === 'must' ? w * known.length / musts.length : w;
    if (f[k]) { got += say; sum += say * f[k].score; f[k].weight = w; }
  }
  return { score: got ? clamp(sum / got) : null, coverage: all ? Math.round(got / all * 100) : 0, factors: f, flags, trips, near, money, musts };
}

// "who" is whose criteria count. Rent is still split between all the people moving in.
export function scoreApt(apt, people, graph, bench, who = people) {
  const each = who.map(p => ({ person: p, ...scorePerson(p, apt, people, graph, bench) }));
  const ok = each.filter(e => e.score != null);
  return { each, score: ok.length ? clamp(ok.reduce((t, e) => t + e.score, 0) / ok.length) : null,
    coverage: each.length ? Math.round(each.reduce((t, e) => t + e.coverage, 0) / each.length) : 0,
    lowest: ok.length > 1 ? ok.reduce((a, b) => b.score < a.score ? b : a) : null, flags: each.flatMap(e => e.flags.map(t => `${e.person.name}: ${t}`)) };
}
