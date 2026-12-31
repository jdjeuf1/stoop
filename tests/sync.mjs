// Several pretend roommates share one list through the pretend Firebase.
import assert from 'node:assert/strict';
import { serve } from '../scripts/dev-server.mjs';
import { startSync, merge3, newSecret, isSecret, unlock, same } from '../js/sync.js';
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(ok, what) { for (let i = 0; i < 200; i++) { if (ok()) return; await wait(25); } assert.fail('timed out: ' + what); }
// Node has no EventSource, so read the stream by hand and reconnect like a browser does.
class Source extends EventTarget {
  constructor(url) { super(); this.url = url; this.stop = new AbortController(); this.run(); }
  async run() { while (!this.stop.signal.aborted) { try {
    const r = await fetch(this.url, { headers: { Accept: 'text/event-stream' }, signal: this.stop.signal }); let buf = ''; const d = new TextDecoder();
    for await (const c of r.body) { buf += d.decode(c, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const [a, b] = buf.slice(0, i).split('\n'); buf = buf.slice(i + 2); this.dispatchEvent(Object.assign(new Event(a.slice(7)), { data: b.slice(6) })); } }
  } catch {} if (!this.stop.signal.aborted) { this.onerror?.(); await wait(60); } } }
  close() { this.stop.abort(); }
}
const b = { rent: 1, has: { a: 'no' }, updated: 1 };
assert.deepEqual(merge3(b, { ...b, rent: 2, updated: 2 }, { ...b, has: { a: 'no', c: 'yes' }, updated: 3 }), { rent: 2, has: { a: 'no', c: 'yes' }, updated: 3 });
assert.equal(merge3(b, { ...b, rent: 2, updated: 9 }, { ...b, rent: 3, updated: 3 }).rent, 2);
assert.deepEqual(merge3(b, { ...b, rent: 2, updated: 9 }, { gone: true, updated: 3 }), { gone: true, updated: 3 });
assert.deepEqual(merge3({ has: { a: 'yes' } }, { has: {}, updated: 2 }, { has: { a: 'yes' }, n: 1, updated: 1 }).has, {});

const s = await serve(0), secret = newSecret(), database = `http://127.0.0.1:${s.port}`; assert(isSecret(secret));
async function roommate(data, key = secret) { const me = { data, base: {}, status: '' };
  me.sync = await startSync({ database, secret: key, Source, onStatus: x => { me.status = x; }, store: { base: me.base, saveBase() {}, all: () => structuredClone(me.data), set: (k, v) => { me.data[k] = structuredClone(v); } } });
  me.edit = (k, change) => { me.data[k] = { ...me.data[k], ...change, updated: Date.now() }; me.sync.changed(); }; return me; }
const A = await roommate({ a_1: { rent: 100, notes: '', updated: 1 } }), B = await roommate({ p_b: { name: 'B', updated: 1 } });
await until(() => A.data.p_b && B.data.a_1, 'both see each other');
// The same apartment edited by both at the same instant
A.edit('a_1', { rent: 4200 }); B.edit('a_1', { notes: 'big windows' });
await until(() => [A, B].every(x => x.data.a_1.rent === 4200 && x.data.a_1.notes === 'big windows'), 'both edits kept');
for (let i = 0; i < 12; i++) { A.edit('a_1', { ['x' + i]: i }); B.edit('a_1', { ['y' + i]: i }); await wait(i % 3); }
await until(() => same(A.data, B.data) && 'x11' in A.data.a_1 && 'y11' in A.data.a_1 && 'x0' in B.data.a_1 && 'y0' in A.data.a_1, 'a burst of edits all survive');
// Edits made while disconnected
s.dropStreams(); await wait(10); A.edit('a_1', { rent: 4000 }); await until(() => B.data.a_1.rent === 4000 && A.status === 'live', 'recovers after losing the connection');
A.data.p_b = { gone: true, updated: Date.now() }; A.sync.changed(); await until(() => B.data.p_b.gone, 'removal reaches everyone');
// Privacy
const stored = JSON.stringify(s.groups); assert(!stored.includes('big windows') && !stored.includes('4000') && !stored.includes(secret), 'only scrambled text is stored');
const C = await roommate({}, newSecret()); await until(() => C.status === 'live', 'stranger connects'); assert.deepEqual(C.data, {});
const box = await unlock(secret), sealed = await box.seal('a_1', 1); await assert.rejects(box.open('a_2', sealed)); await assert.rejects((await unlock(newSecret())).open('a_1', sealed));
for (const x of [A, B, C]) x.sync.stop(); s.close(); console.log('sync tests passed'); process.exit(0);
