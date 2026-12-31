// Saved data lives in this browser. Roommates swap it with a link: the data sits after the #,
// a part of the address that browsers never send to a server.
import { FEATURES } from './score.js';
const KEY = 'stoop-v1';
// The list every tour starts from. Edit it in the app; answers are saved per apartment.
export const TOUR = ['How do we pay rent? Is there a portal?', 'Is renters insurance included, or do we get our own?', 'What’s the move-out policy, and how much notice do we give?',
  'When was the place last checked for rats and other pests?', 'Will you put in writing that there are no known unresolved problems with pests, leaks, heat or hot water?', 'Run the water in every bathroom: does it go from cold to hot?'];
const blank = () => ({ people: [], apts: [], tour: [...TOUR], tourAt: 0, gone: {}, group: '', base: {} });
export const uid = () => crypto.randomUUID().slice(0, 8);

export function load() { try { return { ...blank(), ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return blank(); } }
export function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); return true; } catch { return false; } }

export function toLink(s) {
  // Reports are left out: they're big, and the other browser can look them up again.
  const slim = { tour: s.tour, tourAt: s.tourAt, people: s.people, apts: s.apts.filter(a => !a.mine).map(({ report, ...a }) => a) };   // "Just me" places never go in a link
  const bytes = new TextEncoder().encode(JSON.stringify(slim));
  return location.href.split('#')[0] + '#join=' + btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const str = (v, n = 120) => String(v ?? '').slice(0, n), num = v => Number.isFinite(+v) ? +v : 0;
const isDay = v => /^20\d\d-\d\d-\d\d$/.test(v) && !isNaN(new Date(v + 'T12:00'));
const id = v => /^[\w-]{1,40}$/.test(v) ? v : uid();
// A link can come from anyone, so rebuild each record from known fields only.
export function clean(d) {
  const people = (Array.isArray(d?.people) ? d.people : []).slice(0, 12).map(p => ({
    id: id(p.id), name: str(p.name, 40), maxRent: num(p.maxRent), updated: num(p.updated),
    ...(num(p.walk) >= 3 && num(p.walk) <= 60 && { walk: Math.round(num(p.walk)) }),
    ...(isDay(p.moveIn) && { moveIn: p.moveIn }),
    places: (Array.isArray(p.places) ? p.places : []).slice(0, 12).map(x => ({ id: id(x.id), label: str(x.label, 40), address: str(x.address), lat: num(x.lat), lon: num(x.lon), perWeek: num(x.perWeek) || 1, max: num(x.max) || 45 })),
    near: { church: str(p.near?.church, 30), gym: str(p.near?.gym), grocery: str(p.near?.grocery, 800) },
    must: (Array.isArray(p.must) ? p.must : []).slice(0, 20).map(k => str(k, 20)).filter(k => k in FEATURES), extra: (Array.isArray(p.extra) ? p.extra : []).slice(0, 10).map(t => str(t, 80)).filter(Boolean),
    lines: str(p.lines, 30), stationMax: num(p.stationMax),
    weights: Object.fromEntries(Object.entries(p.weights || {}).filter(([k]) => /^[a-z]+$/.test(k)).map(([k, v]) => [k, Math.max(0, Math.min(3, num(v)))])),
  }));
  const apts = (Array.isArray(d?.apts) ? d.apts : []).slice(0, 60).map(a => ({
    id: id(a.id), label: str(a.label), hood: str(a.hood, 60), zip: str(a.zip, 10), lat: num(a.lat), lon: num(a.lon), bbl: str(a.bbl, 10), bin: str(a.bin, 7), unit: str(a.unit, 12), link: /^https:\/\/[^\s"'<>]+$/.test(a.link) ? str(a.link, 500) : '',
    rent: num(a.rent), beds: num(a.beds), utils: num(a.utils), fee: num(a.fee), notes: str(a.notes, 2000), status: str(a.status, 20), updated: num(a.updated),
    has: Object.fromEntries(Object.entries(a.has || {}).slice(0, 60).filter(([, v]) => ['yes', 'no', 'na'].includes(v)).map(([k, v]) => [str(k, 90), v])),
    tour: Object.fromEntries(Object.entries(a.tour || {}).slice(0, 40).map(([k, v]) => [str(k, 200), { done: !!v?.done, a: str(v?.a, 500) }])),
    split: Object.fromEntries(Object.entries(a.split || {}).map(([k, v]) => [id(k), num(v)])),
  }));
  return { people, apts, tour: (Array.isArray(d?.tour) ? d.tour : []).slice(0, 40).map(t => str(t, 200)).filter(Boolean), tourAt: num(d?.tourAt) };
}
export function fromLink(hash) {
  if (!hash.startsWith('#join=')) return null;
  try {
    const raw = atob(hash.slice(6).replace(/-/g, '+').replace(/_/g, '/'));
    return clean(JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, c => c.charCodeAt(0)))));
  } catch { return null; }
}
// ---------- The same data as separate records, for the live list ----------
const one = { p: v => clean({ people: [v] }).people[0], a: v => clean({ apts: [v] }).apts[0] };
export function records(s) {
  const out = Object.fromEntries(Object.entries(s.gone || {}).map(([k, t]) => [k, { gone: true, updated: t }]));
  for (const p of s.people) out['p_' + p.id] = one.p(p);
  for (const a of s.apts) if (!a.mine) out['a_' + a.id] = one.a(a);   // "Just me" places stay on this device
  if (s.tourAt) out.t_list = { tour: s.tour, updated: s.tourAt };
  return out;
}
export function putRecord(s, name, v) {
  if (name === 't_list') { const c = clean({ tour: v.tour, tourAt: v.updated }); if (c.tour.length) { s.tour = c.tour; s.tourAt = c.tourAt; } return; }
  const kind = name[0], list = kind === 'p' ? 'people' : kind === 'a' ? 'apts' : null, key = name.slice(2); if (!list || !/^[\w-]{1,40}$/.test(key)) return;
  const i = s[list].findIndex(x => x.id === key);
  if (v.gone) { if (i >= 0) s[list].splice(i, 1); s.gone = { ...s.gone, [name]: Number(v.updated) || 1 }; return; }
  const x = one[kind]({ ...v, id: key }); if (s.gone?.[name]) { s.gone = { ...s.gone }; delete s.gone[name]; }
  if (i < 0) s[list].push(x); else s[list][i] = { ...x, ...(s[list][i].report && x.bin === s[list][i].bin && { report: s[list][i].report }) };
}

// Newest version of each person and apartment wins. Nothing is ever removed by a link.
export function merge(mine, theirs) {
  const join = (a, b) => {
    const m = new Map(a.map(x => [x.id, x]));
    for (const x of b) { const old = m.get(x.id); if (!old) m.set(x.id, x); else if (x.updated > (old.updated || 0)) m.set(x.id, { ...x, ...(old.report && { report: old.report }) }); }
    return [...m.values()];
  };
  const newer = theirs.tour?.length && theirs.tourAt > (mine.tourAt || 0);
  return { ...mine, ...(newer && { tour: theirs.tour, tourAt: theirs.tourAt }), people: join(mine.people, theirs.people), apts: join(mine.apts, theirs.apts) };
}
