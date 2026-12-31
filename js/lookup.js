// Everything we fetch about an address. All sources are free and need no key:
//   NYC GeoSearch (addresses), NYC Open Data (HPD, DOB, rats, bedbugs, PLUTO), OpenStreetMap (places).
import { walkMins } from './geo.js';

const get = async (url, opts = {}, ms = 25000) => {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.json();
};
const soda = (id, query) => get(`https://data.cityofnewyork.us/resource/${id}.json?${new URLSearchParams({ $query: query })}`);
const q = s => "'" + String(s).replace(/'/g, "''") + "'";          // quote a value for a query
const digits = s => String(s ?? '').replace(/\D/g, '');
const yearsAgo = n => { const d = new Date(); d.setFullYear(d.getFullYear() - n); return d.toISOString().slice(0, 10); };
const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const num = v => Number(v) || 0;

export async function searchAddress(text, size = 6) {
  const d = await get(`https://geosearch.planninglabs.nyc/v2/autocomplete?${new URLSearchParams({ text, size })}`, {}, 10000);
  return d.features.map(toPlace);
}
function toPlace(f) {
    const p = f.properties, pad = p.addendum?.pad || {};
    return { label: p.label.replace(/, NY, USA$/, ''), hood: p.neighbourhood || p.borough || '', zip: p.postalcode || '',
      lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], bbl: digits(pad.bbl), bin: digits(pad.bin) };
}

// The closest real address to a map pin.
export async function addressAt({ lat, lon }) {
  const d = await get(`https://geosearch.planninglabs.nyc/v2/reverse?${new URLSearchParams({ 'point.lat': lat, 'point.lon': lon, size: 1 })}`, {}, 10000);
  return d.features[0] ? toPlace(d.features[0]) : null;
}

// "The Brooklyner" to 111 Lawrence Street, when OpenStreetMap knows the building by name.
export async function searchBuildingName(name) {
  const d = await get(`https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q: `${name}, New York City`, format: 'json', addressdetails: 1, limit: 5, viewbox: '-74.26,40.92,-73.69,40.49', bounded: 1 })}`, {}, 10000);
  const hit = d.find(x => x.address?.house_number && x.address?.road && (x.name || '').toLowerCase().includes(name.toLowerCase().replace(/^the /, '')));
  return hit ? (await searchAddress(`${hit.address.house_number} ${hit.address.road}, ${hit.address.suburb || hit.address.city || ''}`, 1))[0] || null : null;
}

// ---------- The building ----------
export async function building({ bin, bbl }) {
  bin = digits(bin); bbl = digits(bbl);
  if (!bin || !bbl) throw new Error('No building record for this address');
  const boro = bbl[0], block = String(num(bbl.slice(1, 6))), lot = String(num(bbl.slice(6)));
  const since = yearsAgo(3);
  const jobs = {
    facts: soda('64uk-42ks', `select unitsres,yearbuilt,numfloors,ownername where bbl=${bbl}`),
    counts: soda('wvxf-dwi5', `select violationstatus,class,count(*) as n where bin=${q(bin)} group by violationstatus,class`),
    recent: soda('wvxf-dwi5', `select count(*) as n where bin=${q(bin)} and class in('B','C') and inspectiondate>=${q(since)}`),
    list: soda('wvxf-dwi5', `select violationstatus,class,inspectiondate,novdescription,apartment where bin=${q(bin)} and class in('A','B','C') order by violationstatus desc,inspectiondate desc limit 30`),
    complaints: soda('ygpa-z7cr', `select major_category as what,count(*) as n where bin=${q(bin)} and received_date>=${q(since)} group by major_category order by n desc`),
    cases: soda('59kj-x8nc', `select casetype,caseopendate,casestatus where bin=${q(bin)} order by caseopendate desc limit 20`),
    aep: soda('hcir-3275', `select current_status where bin=${q(bin)}`),
    bedbugs: soda('wz6d-d3jb', `select filing_date,infested_dwelling_unit_count as n where bin=${q(bin)} order by filing_date desc limit 1`),
    rats: soda('p937-wjvj', `select inspection_date,result where boro_code=${q(boro)} and block=${q(block)} and lot=${q(lot)} and inspection_type='Initial' order by inspection_date desc limit 5`),
    evictions: soda('6z8x-wfk4', `select count(*) as n where bin=${q(bin)} and residential_commercial_ind='Residential' and executed_date>=${q(yearsAgo(5))}`),
    dob: soda('eabe-havv', `select count(*) as n where bin=${q(bin)} and status='ACTIVE'`),
    reg: soda('tesw-yqqr', `select registrationid,registrationenddate where bin=${q(bin)} order by registrationenddate desc limit 1`),
  };
  // One slow or broken source must not lose the rest, so failures are recorded, not thrown.
  const keys = Object.keys(jobs), res = await Promise.allSettled(Object.values(jobs)), d = {}, failed = [];
  keys.forEach((k, i) => res[i].status === 'fulfilled' ? d[k] = res[i].value : (d[k] = null, failed.push(k)));

  const tally = (s, c) => num(d.counts?.find(r => r.violationstatus === s && r.class === c)?.n);
  const f = d.facts?.[0], reg = d.reg?.[0];
  return {
    boro, failed, units: f ? num(f.unitsres) : null, year: num(f?.yearbuilt) || null, floors: num(f?.numfloors) || null, taxOwner: f?.ownername || '',
    open: d.counts && { A: tally('Open', 'A'), B: tally('Open', 'B'), C: tally('Open', 'C') },
    closed: d.counts && ['A', 'B', 'C'].reduce((t, c) => t + tally('Close', c), 0),
    recent: d.recent && num(d.recent[0]?.n),
    list: (d.list || []).map(v => ({ open: v.violationstatus === 'Open', cls: v.class, date: v.inspectiondate?.slice(0, 10), apt: v.apartment || '', text: tidy(v.novdescription) })),
    complaints: d.complaints?.map(c => ({ what: c.what, n: num(c.n) })) ?? null,
    cases: d.cases?.map(c => ({ type: c.casetype, date: c.caseopendate?.slice(0, 10), open: !/closed/i.test(c.casestatus) })) ?? null,
    aep: d.aep && d.aep.some(a => /active/i.test(a.current_status)),
    bedbugs: d.bedbugs && (d.bedbugs[0] ? { date: d.bedbugs[0].filing_date?.slice(0, 10), n: num(d.bedbugs[0].n) } : { n: null }),
    rats: d.rats?.map(r => ({ date: r.inspection_date?.slice(0, 10), result: r.result })) ?? null,
    evictions: d.evictions && num(d.evictions[0]?.n), dob: d.dob && num(d.dob[0]?.n),
    registration: reg ? { id: reg.registrationid, until: reg.registrationenddate?.slice(0, 10) } : null,
  };
}

// City text is shouty and starts with a legal citation. Keep the useful part.
function tidy(t = '') {
  t = t.replace(/^.*?(ADM(?:IN)?\.? CODE|M\/D LAW|HMC)[:.]?\s*(?:&\s*309 M\/D LAW\s*)?/i, '').trim() || t;
  t = t.replace(/[\x00-\x1f]/g, '’').toLowerCase(); return t[0] ? t[0].toUpperCase() + t.slice(1) : '';
}

// ---------- The landlord: every building the same company runs ----------
export async function landlord(registrationId, since) {
  if (!registrationId) return null;
  const people = await soda('feu5-w2e2', `select type,corporationname,firstname,lastname where registrationid=${q(registrationId)}`);
  const by = t => people.find(p => p.type === t);
  const full = p => p ? [p.firstname, p.lastname].filter(Boolean).join(' ') : '';
  const agent = by('Agent'), owner = by('CorporateOwner'), officer = by('HeadOfficer') || by('IndividualOwner');
  const pick = agent?.corporationname ? agent : owner?.corporationname ? owner : null;
  const out = { manager: agent?.corporationname || full(agent), owner: owner?.corporationname || full(by('IndividualOwner')), officer: full(officer),
    judged: pick?.corporationname || '', buildings: 0, homes: 0, recent: null, openC: null };
  if (!pick) return out;

  const name = pick.corporationname.toUpperCase();
  const regs = (await soda('feu5-w2e2', `select distinct registrationid where upper(corporationname)=${q(name)} and type=${q(pick.type)} limit 3000`)).map(r => digits(r.registrationid)).filter(Boolean);
  const blds = (await Promise.all(chunks(regs, 300).map(c => soda('tesw-yqqr', `select buildingid,boroid,block,lot where registrationid in(${c.map(q)}) limit 5000`)))).flat();
  const ids = [...new Set(blds.map(b => digits(b.buildingid)))];
  const bbls = [...new Set(blds.map(b => b.boroid + b.block.padStart(5, '0') + b.lot.padStart(4, '0')).map(digits))];
  const sum = async (list, size, ask) => (await Promise.all(chunks(list, size).map(ask))).flat().reduce((t, r) => t + num(r.n), 0);
  const [homes, recent, openC] = await Promise.all([
    sum(bbls, 300, c => soda('64uk-42ks', `select sum(unitsres) as n where bbl in(${c})`)),
    sum(ids, 400, c => soda('wvxf-dwi5', `select count(*) as n where buildingid in(${c.map(q)}) and class in('B','C') and inspectiondate>=${q(since)}`)),
    sum(ids, 400, c => soda('wvxf-dwi5', `select count(*) as n where buildingid in(${c.map(q)}) and class='C' and violationstatus='Open'`)),
  ]);
  return Object.assign(out, { buildings: ids.length, homes, recent, openC });
}

// ---------- The neighbourhood ----------
const MAPS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
export const RADIUS = 1600;

export async function nearby(p) {
  const at = `(around:${RADIUS},${Number(p.lat)},${Number(p.lon)})`;
  const query = `[out:json][timeout:25];(nwr["amenity"="place_of_worship"]${at};nwr["leisure"="fitness_centre"]${at};nwr["shop"~"^(supermarket|greengrocer)$"]${at};nwr["shop"="laundry"]${at};nwr["amenity"="pharmacy"]${at};nwr["leisure"="park"]["name"]${at};);out center tags;`;
  let data, err;
  // This free service is sometimes busy, so go back to the first one after a short wait.
  for (const [i, url] of [...MAPS, MAPS[0]].entries()) {
    if (i === MAPS.length) await new Promise(r => setTimeout(r, 5000));
    try { data = await get(url, { method: 'POST', body: new URLSearchParams({ data: query }) }, 30000); break; } catch (e) { err = e; }
  }
  if (!data) throw err;
  const kind = t => t.amenity === 'place_of_worship' ? 'church' : t.leisure === 'fitness_centre' ? 'gym' : t.shop === 'laundry' ? 'laundry'
    : t.shop ? 'grocery' : t.amenity === 'pharmacy' ? 'pharmacy' : 'park';
  const out = { church: [], gym: [], grocery: [], laundry: [], pharmacy: [], park: [] };
  for (const e of data.elements) {
    const t = e.tags || {}, lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (lat == null || (!t.name && !t.brand)) continue;
    out[kind(t)].push({ name: t.name || t.brand, faith: [t.religion, t.denomination].filter(Boolean).join(' '), lat, lon, mins: Math.round(walkMins(p, { lat, lon })) });
  }
  for (const k in out) out[k] = out[k].sort((a, b) => a.mins - b.mins).slice(0, k === 'church' ? 150 : 40);
  return out;
}
