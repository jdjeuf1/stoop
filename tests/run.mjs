// node tests/run.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildGraph, trip, nearestStations } from '../js/transit.js';
import { ramp, costs, buildingScore, landlordScore, scoreApt, nearestMatch } from '../js/score.js';
import { clean, merge } from '../js/store.js';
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
console.log('all tests passed');
