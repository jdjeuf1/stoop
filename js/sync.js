// The live shared list. Every person, apartment and the tour list is one encrypted record in
// Firebase Realtime Database, reached over plain web requests:
//   - a stream (EventSource) tells us the moment anyone changes something
//   - a save says "only if nobody changed it since I looked" (an ETag), so edits can't silently vanish
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = bytes => { let s = ''; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

export const newSecret = () => b64(crypto.getRandomValues(new Uint8Array(32)));
export const isSecret = s => /^[\w-]{43}$/.test(s || '');

// One secret makes two things: the record's location and the key. Knowing the location doesn't reveal the key.
export async function unlock(secret) {
  const hash = label => crypto.subtle.digest('SHA-256', enc.encode(label + secret));
  const key = await crypto.subtle.importKey('raw', await hash('stoop-key:'), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { id: b64(await hash('stoop-id:')),
    async seal(name, value) { const iv = crypto.getRandomValues(new Uint8Array(12)), body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(name) }, key, enc.encode(JSON.stringify(value)))), all = new Uint8Array(12 + body.length); all.set(iv); all.set(body, 12); return b64(all); },
    async open(name, text) { const all = unb64(text); return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12), additionalData: enc.encode(name) }, key, all.slice(12)))); } };
}

const plain = v => v && typeof v === 'object' && !Array.isArray(v);
const sorted = v => Array.isArray(v) ? v.map(sorted) : plain(v) ? Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, sorted(v[k])])) : v;
export const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

// Combine two people's edits by comparing both with the last version they agreed on.
// Different fields: keep both. Same field: the newer edit wins. A removal beats an edit.
export function merge3(base, mine, theirs, mineNewer = (mine?.updated || 0) > (theirs?.updated || 0)) {
  if (same(mine, theirs) || same(mine, base)) return theirs;
  if (same(theirs, base)) return mine;
  if (mine?.gone || theirs?.gone) return mine?.gone ? mine : theirs;
  if (!plain(mine) || !plain(theirs)) return mineNewer ? mine : theirs;
  const out = {};
  for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const v = k === 'updated' ? Math.max(mine[k] || 0, theirs[k] || 0) : merge3(plain(base) ? base[k] : undefined, mine[k], theirs[k], mineNewer);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

// store: { all() -> {name: value}, set(name, value), base: {name: value}, saveBase() }
export async function startSync({ database, secret, store, onStatus = () => {}, Source = globalThis.EventSource }) {
  const box = await unlock(secret), root = `${database}/groups/${box.id}`, busy = new Set(), again = new Set();
  let stopped = false, live = false, retry;
  const status = s => { if (!stopped) onStatus(s); };
  const read = async (name, raw) => { try { return raw?.v ? await box.open(name, raw.v) : undefined; } catch { return null; } };  // null: there, but not readable
  const agree = (name, value) => { store.base[name] = value; store.saveBase(); };

  async function push(name) {
    if (busy.has(name)) { again.add(name); return; }
    busy.add(name);
    try {
      for (let tries = 0; tries < 6 && !stopped; tries++) {
        const url = `${root}/${name}.json`, got = await fetch(url, { headers: { 'X-Firebase-ETag': 'true' }, signal: AbortSignal.timeout(15000) });
        if (!got.ok) throw new Error('read ' + got.status);
        const tag = got.headers.get('ETag'), theirs = await read(name, await got.json());
        if (theirs === null || stopped) return;
        const mine = store.all()[name]; if (mine === undefined) return;
        const value = theirs === undefined ? mine : merge3(store.base[name], mine, theirs);
        if (!same(value, theirs)) {
          const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'if-match': tag }, body: JSON.stringify({ v: await box.seal(name, value), t: Date.now() }), signal: AbortSignal.timeout(15000) });
          if (put.status === 412) continue;                    // someone saved first: look again and combine
          if (!put.ok) throw new Error('save ' + put.status);
        }
        // Typing may have continued while we were saving, so fold that in too.
        const now = store.all()[name]; agree(name, value);
        const next = merge3(mine, now, value); if (!same(next, now)) store.set(name, next);
        if (!same(next, value)) again.add(name);
        break;
      }
      if (live) status('live');
    } catch (e) { console.warn('Stoop sync:', e.message); status('offline'); clearTimeout(retry); retry = setTimeout(changed, 5000); }
    finally { busy.delete(name); if (again.delete(name) && !stopped) push(name); }
  }

  async function receive(name, raw) {
    const theirs = await read(name, raw); if (!theirs || stopped) return;
    if (busy.has(name)) { again.add(name); return; }          // the save in progress will pick this up
    const mine = store.all()[name], value = mine === undefined ? theirs : merge3(store.base[name], mine, theirs);
    agree(name, theirs);
    if (!same(value, mine)) store.set(name, value);
    if (!same(value, theirs)) push(name);
  }

  function changed() { if (stopped) return; const all = store.all(); for (const name in all) if (!same(all[name], store.base[name])) push(name); }

  // Handle messages strictly one at a time, in order.
  let line = Promise.resolve();
  const es = new Source(root + '.json');
  const take = e => { line = line.then(async () => {
    const { path, data } = JSON.parse(e.data), name = path.slice(1).split('/')[0];
    if (name) await receive(name, data); else { for (const k in data || {}) await receive(k, data[k]); live = true; status('live'); changed(); }
  }).catch(err => console.warn('Stoop sync:', err.message)); };
  es.addEventListener('put', take);
  es.addEventListener('patch', e => { const { path, data } = JSON.parse(e.data); for (const k in data) take({ data: JSON.stringify({ path: (path === '/' ? '' : path) + '/' + k, data: data[k] }) }); });
  es.addEventListener('cancel', () => status('blocked'));
  es.onerror = () => { live = false; status('offline'); };
  return { changed, stop() { stopped = true; clearTimeout(retry); es.close(); } };
}
