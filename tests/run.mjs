// node tests/run.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildGraph, trip, nearestStations } from '../js/transit.js';
import { ramp, costs, buildingScore, landlordScore, scoreApt, nearestMatch, nearStores } from '../js/score.js';
import { parseListing, fromPage } from '../js/listing.js';
import { clean, merge, records, putRecord, toLink, fromLink } from '../js/store.js';
const read = f => JSON.parse(readFileSync(new URL('../data/' + f, import.meta.url)));
const g = buildGraph(read('subway.json')), bench = read('benchmarks.json');
const P = { halsey: { lat: 40.68969, lon: -73.911632 }, union: { lat: 40.7359, lon: -73.9906 }, times: { lat: 40.758, lon: -73.9855 }, wtc: { lat: 40.7127, lon: -74.0134 }, flushing: { lat: 40.7596, lon: -73.8301 }, coney: { lat: 40.5755, lon: -73.9707 }, columbia: { lat: 40.8075, lon: -73.9626 } };
const show = (a, b) => { const t = trip(g, P[a], P[b]); console.log(`  ${a} to ${b}: ${t.mins} min  ${t.legs.map(l => `${l.route} ${l.from} > ${l.to}`).join(' | ')}`); return t; };
console.log('trips'); 
let t = show('halsey', 'union'); assert(t.mins >= 25 && t.mins <= 50);
t = show('flushing', 'times'); assert(t.mins >= 33 && t.mins <= 55);
t = show('coney', 'times'); assert(t.mins >= 50 && t.mins <= 80);
t = show('columbia', 'wtc'); assert(t.mins >= 25 && t.mins <= 50);
show('halsey', 'times'); show('halsey', 'wtc');
assert(trip(g, P.union, { lat: 40.7365, lon: -73.9915 }).walkOnly);
console.log('  near halsey:', nearestStations(g, P.halsey).map(s => `${s.name} (${s.routes}) ${Math.round(s.mins)}m`).join(', '));

assert.equal(ramp(1, [[.75, 100], [1, 70], [1.2, 0]]), 70);
const people = [{ id: 'a', name: 'A', maxRent: 1500, places: [], near: {} }, { id: 'b', name: 'B', maxRent: 1000, places: [], near: {} }];
let c = costs({ rent: 3000, utils: 200, split: {} }, people); assert.deepEqual(c.perPerson, { a: 1600, b: 1600 }); assert.equal(c.income, 120000); assert.equal(c.upfront, 6000);
c = costs({ rent: 3000, split: { a: 1800 } }, people); assert.deepEqual(c.perPerson, { a: 1800, b: 1200 });
assert.equal(costs({ rent: 3000, split: { a: 1000, b: 1000 } }, people).splitOff, 1000);

assert.equal(buildingScore({ open: null }), null, 'missing data is not a good score');
assert.equal(buildingScore({ units: 3, closed: 4, registration: { id: '1' }, open: { A: 0, B: 0, C: 0 } }).score, 100);
assert(buildingScore({ units: 3, open: { A: 0, B: 2, C: 3 }, aep: true }).score < 30);
assert(buildingScore({ units: 200, open: { A: 0, B: 2, C: 3 } }).score > 90);
assert.equal(landlordScore({ homes: 100, buildings: 9, recent: 74 }, '3', { per100: { 3: 74 } }).score, 60);
assert.equal(nearestMatch(undefined, 'gym', ''), undefined); assert.equal(nearestMatch([], 'gym', ''), null);
assert.equal(nearestMatch([{ name: 'YMCA' }, { name: 'Planet Fitness' }], 'gym', 'planet, blink').name, 'Planet Fitness');

const s = scoreApt({ rent: 3000, ...P.halsey }, people, g, bench); assert(s.coverage < 50); assert.equal(s.flags.length, 1);
const evil = clean({ people: [{ id: '"><img>', name: 'x'.repeat(99), bogus: 1, extra: 1, places: 'no' }] }); assert(/^[\w-]+$/.test(evil.people[0].id)); assert.equal(evil.people[0].name.length, 40); assert(!('bogus' in evil.people[0])); assert.deepEqual(evil.people[0].extra, []);
const m = merge({ people: [{ id: 'a', name: 'old', updated: 1 }], apts: [{ id: 'z', updated: 1, report: 7 }] }, { people: [{ id: 'a', name: 'new', updated: 2 }], apts: [{ id: 'z', updated: 2 }] });
assert.equal(m.people[0].name, 'new'); assert.equal(m.apts[0].report, 7);
assert.equal(buildingScore({ failed: [], units: 200, open: { A: 0, B: 0, C: 0 }, closed: 0, complaints: [], registration: null }), null, 'a new building is unknown, not perfect');
const picky = [{ id: 'a', name: 'A', places: [], near: {}, must: ['elevator', 'laundry'], extra: ['Quiet street'], stationMax: 5, lines: 'A, C' }];
let v = scoreApt({ ...P.halsey, has: {} }, picky, g, bench).each[0]; assert.equal(v.musts.length, 4); assert(v.flags[0].includes('A, C'));
const cov = v.coverage; v = scoreApt({ ...P.halsey, has: { laundryUnit: 'yes', elevator: 'na' } }, picky, g, bench).each[0]; assert.equal(v.musts.length, 3); assert.equal(v.factors.must.score, 50); assert(v.coverage > cov);
const L = t => { const { address, unit, rent, beds, name } = parseListing(t); return [address, unit, rent, beds, name].join('|'); };
assert.equal(L('1127 Halsey Street #2, Brooklyn $4,200 3 bed'), '1127 Halsey Street, Brooklyn|2|4200|3|');
assert.equal(L('https://streeteasy.com/building/350-east-91-street-new_york/4b?utm=1'), '350 east 91 street new york|4b|0|0|');
assert.equal(L('https://streeteasy.com/building/41-26-27-street-long_island_city/12c'), '41-26 27 street long island city|12c|0|0|');
assert.equal(L('https://streeteasy.com/building/bower/515?showcase=1'), '|515|0|0|bower');
assert.equal(L('https://newyork.craigslist.org/brk/apa/d/brooklyn-sunny-3br-near-train/7801234567.html'), '||0|3|');
assert.equal(L('https://www.zillow.com/homedetails/1127-Halsey-St-APT-2-Brooklyn-NY-11207/1_zpid/').slice(0, 14), '1127 Halsey St');
assert.equal(L('1127 Hals'), '1127 Hals||0|0|'); assert.equal(L('350 5th Ave'), '350 5th Ave||0|0|');
const page = d => fromPage('#add=' + encodeURIComponent(JSON.stringify(d)));
let pg = page({ u: 'https://streeteasy.com/building/bower/515', h: 'Bower #515', j: '{"streetAddress":"2683 Atlantic Avenue #515","price":3300}', x: '2 beds Broker office 10 Main Street' });
assert.deepEqual([pg.address, pg.unit, pg.rent, pg.beds], ['2683 Atlantic Avenue', '515', 3300, 2]);
pg = page({ u: 'https://newyork.craigslist.org/brk/apa/d/x/1.html', h: '$4,200 / 3br - Sunny place (Bushwick)', g: '40.68969;-73.911632' }); assert.equal(pg.address, ''); assert.equal(pg.rent, 4200); assert.equal(pg.beds, 3); assert(pg.near);
assert.equal(fromPage('#add=%7Bbroken'), null); assert.equal(clean({ apts: [{ link: 'javascript:alert(1)' }] }).apts[0].link, '');
// Groceries: chains only, closest first, and "none on the list" is unknown rather than bad
const shops = { ...bench, stores: read('groceries.json').stores }, near = nearStores(P.halsey, shops.stores);
assert(near.length && near.every((s, i) => !i || s.mins >= near[i - 1].mins)); assert(!near.some(s => /your deal|deli|stereo/i.test(s.name)));
const eater = w => [{ id: 'a', name: 'A', places: [], near: { grocery: w } }], sea = { lat: 40.56, lon: -73.88 };
const eat = (p, w) => scoreApt(p, eater(w), g, shops).each[0].factors.grocery;
assert(eat(P.halsey, '').score > 0); assert(!eat(sea, '')); assert.equal(eat(P.halsey, 'key food').hit.name, 'Key Food');
const tj = eat(P.halsey, "Trader Joe's"); assert(tj.missing && !tj.hit && tj.picks[0].mins > 20 && tj.picks[0].how === 'by subway' && tj.alts.length === 3 && tj.score < eat(P.halsey, 'Key Food').score); assert.equal(eat(P.halsey, 'Trader Joes').picks[0].address, tj.picks[0].address);
const many = eat(P.halsey, "Trader Joe's, Aldi, Key Food, Corner Shop"), alone = w => eat(P.halsey, w).picks[0].score;
assert.equal(many.picks.length, 4, 'every pick is reported'); assert.equal(many.picks[0].name, 'Key Food'); assert(many.picks[3].unknown);
assert(Math.abs(many.score - (alone('Key Food') + alone('Aldi') + alone("Trader Joe's")) / 3) <= 1, 'picks are averaged, unknown ones left out');
const walker = w => scoreApt(P.halsey, [{ ...eater('Key Food')[0], walk: w }], g, shops).each[0].factors.grocery; assert(walker(8).missing && walker(9).hit, 'each person sets their own limit'); assert(walker(30).score > walker(12).score);
assert.equal(clean({ people: [{ walk: 12 }] }).people[0].walk, 12); assert(!('walk' in clean({ people: [{ walk: 900 }] }).people[0]));
console.log('  key food, trader joe’s, aldi:', [alone('Key Food'), alone("Trader Joe's"), alone('Aldi')].join(', '), '=>', many.score);
console.log('  groceries near halsey:', near.slice(0, 4).map(s => `${s.name}, ${s.address} ${s.mins}m`).join(' | '));
// "Just me" places are judged by one person, with the rent still split between everyone
const solo = scoreApt({ rent: 3000, ...P.halsey }, people, g, bench, [people[0]]); assert.equal(solo.each.length, 1); assert.equal(solo.each[0].money, 1500); assert.equal(solo.flags.length, 0);
// "Just me" places must never be in what gets shared
const both = { people: [{ id: 'a', name: 'A', moveIn: '2027-02-01' }], apts: [{ id: 'x', label: 'Shared' }, { id: 'y', label: 'Secret', notes: 'hush', mine: true }], gone: {} };
assert.deepEqual(Object.keys(records(both)).sort(), ['a_x', 'p_a']); assert(!JSON.stringify(records(both)).includes('hush'));
globalThis.location = { href: 'https://x/' }; const sent = fromLink(new URL(toLink(both)).hash); assert.deepEqual(sent.apts.map(a => a.id), ['x']); assert.equal(sent.people[0].moveIn, '2027-02-01');
putRecord(both, 'a_x', { label: 'Changed', updated: 5 }); assert.equal(both.apts.find(a => a.id === 'y').mine, true);
assert(!('moveIn' in clean({ people: [{ id: 'a', moveIn: 'soon' }] }).people[0]));
console.log('all tests passed');
