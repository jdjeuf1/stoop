import { parseListing, fromPage, bookmarklet } from './listing.js';
import { searchAddress, searchBuildingName, addressAt, building, landlord, nearby } from './lookup.js';
import { buildGraph, nearestStations } from './transit.js';
import { scoreApt, costs, FACTORS, DEFAULT_WEIGHTS, FAITHS, FEATURES, nearStores, featureKeys, featureName, WALK, walkLimit, hasFeature, noHistory, buildingScore, landlordScore } from './score.js';
import { load, save, toLink, fromLink, merge, uid, records, putRecord } from './store.js';
import { startSync, newSecret, isSecret, merge3 } from './sync.js';
import { DATABASE } from './config.js';

// ---------- Small helpers ----------
const $ = s => document.querySelector(s);
class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = v => v instanceof Safe ? v.s : Array.isArray(v) ? v.map(esc).join('') : v == null || v === false ? '' : String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
// h`...` escapes every value put into it, so outside text can never become code.
const h = (t, ...v) => new Safe(t.reduce((a, s, i) => a + esc(v[i - 1]) + s));
const put = (el, html) => { el.innerHTML = esc(html); };
const money = n => '$' + Math.round(n).toLocaleString();
const n = v => Number(String(v).replace(/[^\d.]/g, '')) || 0;
const day = d => d ? new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
const tone = s => s == null ? 'soft' : s >= 75 ? 'good' : s >= 50 ? 'mid' : 'bad';
const COLORS = ['#1f5fa8', '#7a3e9d', '#0b7a75', '#b4531a', '#a3245f', '#4c6b1f'];
const color = id => COLORS[Math.max(0, state.people.findIndex(p => p.id === id)) % COLORS.length];
const face = p => h`<span class="face" style="background:${color(p.id)}">${(p.name[0] || '?').toUpperCase()}</span>`;

let state = load(), graph = null, bench = null, picked = null, current = null, map = null;
const loading = new Set();
let sync = null, syncTimer;
const keep = () => { if (!save(state)) $('#msg').textContent = 'This browser would not save your changes.'; };
const persist = () => { keep(); clearTimeout(syncTimer); syncTimer = setTimeout(() => sync?.changed(), 300); };
// Two lists: "group" is shared and scored for everyone. "mine" never leaves this device and is scored only for you.
const view = () => state.view === 'mine' ? 'mine' : 'group';
const listOf = a => a.mine ? 'mine' : 'group';
const best = () => state.apts.filter(a => listOf(a) === view()).map(a => [a.id, score(a).score ?? -1]).sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
// Which roommate is using this device. Never shared.
const me = () => state.people.find(p => p.id === state.me) || (state.people.length === 1 ? state.people[0] : null);
const judges = a => a.mine ? [me()].filter(Boolean) : state.people;
const score = a => scoreApt(a, state.people, graph, bench, judges(a));

// ---------- Address box with suggestions, used for apartments and for each roommate's places ----------
function addressBox(input, list, onPick) {
  let timer, seq = 0, hits = [], at = -1;
  const close = () => { list.hidden = true; at = -1; input.setAttribute('aria-expanded', 'false'); };
  const choose = i => { const x = hits[i]; if (!x) return; seq++; clearTimeout(timer); input.value = x.label; close(); onPick(x); };
  input.addEventListener('input', () => {
    onPick(null); clearTimeout(timer); const my = ++seq, text = parseListing(input.value).address;
    if (text.length < 5) return close();
    timer = setTimeout(async () => {
      try { const found = await searchAddress(text); if (my !== seq) return; hits = found; } catch { return; }
      put(list, hits.map((x, i) => h`<li class="hit" role="option" data-i="${i}">${x.label} <span class="soft sm">${x.hood}</span></li>`));
      list.hidden = !hits.length; input.setAttribute('aria-expanded', String(!!hits.length));
    }, 250);
  });
  input.addEventListener('keydown', e => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length; [...list.children].forEach((li, i) => li.setAttribute('aria-selected', i === at)); }
    else if (e.key === 'Enter' && at >= 0) { e.preventDefault(); choose(at); } else if (e.key === 'Escape') { e.stopPropagation(); close(); }
  });
  list.addEventListener('mousedown', e => { const li = e.target.closest('.hit'); if (li) { e.preventDefault(); choose(+li.dataset.i); } });
  input.addEventListener('blur', () => setTimeout(close, 150));
  // Once the form is sent, ignore any suggestions still on their way.
  input.form?.addEventListener('reset', () => { seq++; clearTimeout(timer); close(); });
}

addressBox($('#address'), $('#hits'), x => { picked = x; });
let draft = {};   // what we learned from the pasted link or page, kept until the apartment is saved
function learn(p) {
  if (p.link) draft = { link: p.link, unit: p.unit, site: p.site }; else if (p.unit) draft.unit = p.unit;
  if (p.rent) $('#rent').value = p.rent; if (p.beds) $('#beds').value = p.beds;
}
$('#address').addEventListener('input', e => learn(parseListing(e.target.value)));

$('#check').addEventListener('submit', async e => {
  e.preventDefault();
  const box = $('#address'), typed = parseListing(box.value), msg = $('#msg');
  const known = typed.link && state.apts.find(x => x.link === typed.link);
  if (known) { finish(); msg.textContent = already(known); return show(known.id); }
  msg.textContent = 'Finding the address…';
  try {
    let place = picked;
    if (!place && typed.address) place = (await searchAddress(typed.address, 1))[0];
    if (!place && typed.name) place = await searchBuildingName(typed.name);
    if (!place && typed.link && !typed.address) {
      // Keep the link and let them add the one missing piece.
      box.value = ''; box.placeholder = 'Type this listing’s address'; box.focus();
      msg.textContent = typed.name ? `Got the link, but “${title(typed.name)}” is a building name I can’t place. Type its street address and I’ll keep the link.` : `Got the link, but ${typed.site || 'it'} doesn’t put the address in it. Type the address and I’ll keep the link, or use the “Send to Stoop” button.`;
      return;
    }
    if (!place) { msg.textContent = 'No NYC address matched. Add the borough and try again.'; return; }
    if (!place.bin) { msg.textContent = `“${place.label}” isn’t a specific building. Add the house number.`; return; }
    const unit = draft.unit || '', link = draft.link || '';
    let a = state.apts.find(x => x.bin === place.bin && (x.unit || '').toLowerCase() === unit.toLowerCase());
    // Never move a place between lists by accident: show the one that's there and let them decide.
    if (a && listOf(a) !== view()) { finish(); msg.textContent = already(a); return show(a.id); }
    if (!a) { a = { id: uid(), ...(view() === 'mine' && { mine: true }), split: {}, has: {}, tour: {}, utils: 0, fee: 0, notes: '', status: 'Looking' }; state.apts.push(a); }
    Object.assign(a, place, { unit, link: link || a.link || '', rent: n($('#rent').value) || a.rent || 0, beds: n($('#beds').value) || a.beds || 0, updated: Date.now() });
    persist(); msg.textContent = ''; finish(); show(a.id); investigate(a);
  } catch (err) { msg.textContent = 'The address service didn’t answer. Try again in a moment.'; console.error(err); }
});
const already = a => a.mine ? 'This one is on your own list. Here it is.' : 'This one is already on the group’s list. Here it is.';
function finish() { $('#check').reset(); picked = null; draft = {}; $('#address').placeholder = 'StreetEasy or Craigslist link, or an address'; }

// A listing sent over by the bookmark button: fill in the form and let the person confirm it.
async function receive() {
  if (!location.hash.startsWith('#add=')) return;
  const p = fromPage(location.hash), msg = $('#msg'), box = $('#address'); history.replaceState(null, '', location.pathname);
  if (!p) { msg.textContent = 'That listing didn’t come through. Paste its link or address instead.'; return; }
  finish(); if (dlg.open) dlg.close(); learn(p); draft.unit = p.unit; scrollTo(0, 0);
  box.value = p.address; let how = 'Check the address and rent, then press “Check it”.';
  try {
    if (!p.address && p.name) { picked = await searchBuildingName(p.name); if (picked) box.value = picked.label; }
    if (!box.value && p.near) { picked = await addressAt(p.near); if (picked) { box.value = picked.label; how = 'This listing hides its address, so this is the closest building to its map pin. Correct it if you know the real one.'; } }
  } catch (err) { console.error(err); }
  if (!box.value) { how = 'I couldn’t find an address in that listing. Type it and I’ll keep the rest.'; box.focus(); }
  msg.textContent = how;
}

$('#setup').addEventListener('click', () => {
  put(dlg, h`<form method="dialog"><h2>Send listings here in one click</h2><p>Drag this button up to your bookmarks bar:</p><p><a class="main mark" href="${bookmarklet(location.href.split('#')[0])}">Send to Stoop</a></p>
    <p>Then, on any StreetEasy or Craigslist listing, click it. Stoop opens with the address, rent and bedrooms filled in for you to confirm.</p><p class="soft sm">No bookmarks bar? Press ⌘ Shift B on a Mac, or Ctrl Shift B on Windows. The button only reads the page you click it on.</p>
    <p><b>On a phone:</b> paste the listing’s link, or select and copy the listing’s text and paste that.</p><div class="row"><button class="plain">Done</button></div></form>`);
  $('.mark').onclick = e => { e.preventDefault(); $('.mark').textContent = 'Drag me to your bookmarks bar'; };
  dlg.onclose = null; dlg.showModal();
});

// ---------- Look everything up ----------
async function investigate(a) {
  if (loading.has(a.id)) return;
  loading.add(a.id); draw();
  const r = { at: Date.now(), errors: [] };
  const homework = building(a).then(async b => {
    r.building = b; if (b.failed.length) r.errors.push('some city records');
    r.landlord = b.registration ? await landlord(b.registration.id, bench.since).catch(() => { r.errors.push('landlord records'); }) : null;
  }).catch(() => { r.errors.push('building records'); });
  await Promise.all([homework, nearby(a).then(x => { r.nearby = x; }).catch(() => { r.errors.push('nearby places'); })]);
  loading.delete(a.id);
  const live = state.apts.find(x => x.id === a.id);
  if (live) {
    // On a refresh, keep the last good answer for anything that failed this time.
    for (const k of ['building', 'landlord', 'nearby']) if (r[k] === undefined && live.report?.[k]) r[k] = live.report[k];
    live.report = r; persist();
  }
  draw();
}

// ---------- Drawing ----------
function show(id) { current = id; const a = state.apts.find(x => x.id === id); if (a && listOf(a) !== view()) { state.view = listOf(a); keep(); } draw(); if (innerWidth < 900) $('#report').scrollIntoView({ block: 'start' }); }
function drawLists() {
  for (const v of ['group', 'mine']) $('#v-' + v).setAttribute('aria-pressed', view() === v);
  if (view() === 'mine' && me()) { put($('#where'), h`Only you see this list. Scored for ${me().name}. ${state.people.length > 1 && h`<button type="button" class="swap" data-do="who">Not you?</button>`}`); return; }
  $('#where').textContent = view() === 'mine' ? 'Only you see what you add here.' : state.group ? 'Everyone in your group sees what you add here.' : 'Shared once you start or join a group.';
}
function draw() { drawLists(); drawPeople(); drawApts(); drawReport(); }

function drawPeople() {
  put($('#people'), h`<h2>Roommates</h2>${state.people.map(p => h`<button class="item row" data-person="${p.id}">${face(p)}<span class="grow"><b>${p.name}${p.id === me()?.id && state.people.length > 1 && ' (you)'}</b><span class="soft sm">${p.maxRent ? `Up to ${money(p.maxRent)}` : 'No budget yet'}, ${p.places.length} place${p.places.length === 1 ? '' : 's'}</span>${p.moveIn && h`<br><span class="soft sm">Move in ${day(p.moveIn)}</span>`}</span></button>`)}
    <button class="plain" data-person="new">Add ${state.people.length ? 'a roommate' : 'yourself'}</button>`);
}

function drawApts() {
  const rows = state.apts.filter(a => listOf(a) === view()).map(a => ({ a, s: score(a) })).sort((x, y) => (y.s.score ?? -1) - (x.s.score ?? -1));
  put($('#apts'), rows.length ? h`<h2>${view() === 'mine' ? 'Your own list' : 'Apartments'}, best first</h2>${rows.map(({ a, s }) => h`<button class="item row" data-apt="${a.id}" aria-current="${a.id === current}"><span class="grow"><b>${short(a)}</b><span class="soft sm">${[a.hood, a.rent && money(a.rent), a.status !== 'Looking' && a.status].filter(Boolean).join(', ')}</span></span><span class="num ${tone(s.score)}">${loading.has(a.id) ? '…' : s.score ?? '–'}</span></button>`)}` : '');
}
const title = t => t.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase());
const short = a => title(a.label.split(',')[0]) + (a.unit ? ` #${a.unit}` : '');

function drawReport() {
  const a = state.apts.find(x => x.id === current), el = $('#report');
  if (map) { map.remove(); map = null; }
  if (view() === 'mine' && !me()) {
    put(el, h`<div class="empty"><h2>Which one is you?</h2><p>Your own list is scored only against your budget, places and must-haves. This stays on this device.</p>
      <div class="who">${state.people.map(p => h`<button class="plain row" data-me="${p.id}">${face(p)} ${p.name}</button>`)}<button class="plain" data-person="me">${state.people.length ? 'I’m not here yet' : 'Add yourself'}</button></div></div>`);
    return;
  }
  if (!a && view() === 'mine') {
    put(el, h`<div class="empty"><h2>Your own list is empty</h2><p>Paste a link or address above to check a place privately. It’s scored against your own budget, places and must-haves, and the others won’t see it until you share it.</p></div>`);
    return;
  }
  if (!a) {
    put(el, h`<div class="empty"><h2>${state.people.length ? 'Now check your first place' : 'Start with who’s moving in'}</h2>
      <p>${state.people.length ? 'Type an address above, or paste the line from a listing. Stoop fills in the rent and bedrooms if they’re in there.' : 'Each roommate enters their budget, work, classes, church and gym once. After that, every address gets scored for all of you.'}</p>
      ${!state.people.length && h`<button class="main" data-person="new">Add yourself</button>`}
      <svg class="stoop" viewBox="0 0 620 230" aria-hidden="true"><rect width="620" height="230" rx="12" fill="#922f1f"/><g fill="#7a2517">${[30, 130, 390, 490].map(x => h`<rect x="${x}" y="30" width="70" height="110" rx="35"/>`)}</g><g fill="#ffd9a0">${[38, 398, 498].map(x => h`<rect x="${x}" y="46" width="54" height="86" rx="27"/>`)}</g><rect x="250" y="20" width="110" height="130" rx="6" fill="#efe2da"/><rect x="264" y="34" width="82" height="116" fill="#24423c"/><circle cx="335" cy="96" r="4" fill="#ffd9a0"/><g fill="#d9c5bb"><rect x="236" y="150" width="138" height="20"/><rect x="216" y="170" width="178" height="20"/><rect x="196" y="190" width="218" height="20"/><rect x="176" y="210" width="258" height="20"/></g></svg></div>`);
    return;
  }
  const s = score(a), r = a.report || {}, busy = loading.has(a.id), c = costs(a, state.people);
  put(el, h`<div class="lead"><div><h2>${short(a)}</h2><p class="soft">${[title(a.label.split(',').slice(1).join(',').trim()), a.zip, a.hood].filter(Boolean).join(', ')}${a.beds ? `, ${a.beds} bed` : ''}</p></div>
      <div class="big ${tone(s.score)}">${s.score ?? '–'}<small>${s.score == null ? (state.people.length ? 'Not scored yet' : 'Add roommates to score') : `${a.mine ? 'your' : 'group'} match, ${s.coverage}% of facts found`}</small></div></div>
    ${a.mine && h`<div class="private"><p><b>Only you can see this,</b> and it’s scored just for you. Sharing it scores it for everyone.</p><button class="main" data-do="publish">Share with the group</button></div>`}
    ${busy && h`<p class="skel" role="status">Checking city records, the landlord’s other buildings and the neighborhood. This takes up to 30 seconds.</p>`}
    ${!busy && !a.report && h`<p class="skel">This one came from a roommate, so it hasn’t been looked up here yet. <button class="plain" data-do="refresh">Look it up</button></p>`}
    ${r.errors?.length > 0 && h`<p class="flags">Couldn’t reach ${r.errors.join(' or ')}. Those parts aren’t in the score. <button class="plain" data-do="refresh">Try again</button></p>`}
    ${s.flags.length > 0 && h`<ul class="flags">${s.flags.map(f => h`<li><b>${f}</b></li>`)}</ul>`}
    <div id="map" role="img" aria-label="Map of the apartment and the places nearest to it"></div>
    ${state.people.length > 0 && h`<section class="sec"><h3>${a.mine ? 'How it fits you' : 'How it fits each of you'}</h3><div class="cards">${s.each.map(personCard)}</div></section>`}
    ${mustSection(a)}${moneySection(a, c)}${buildingSection(r, a)}${landlordSection(r)}${nearSection(r, a)}${tourSection(a)}
    <section class="sec"><h3>Notes and links</h3><div class="two"><div><label for="status">Where it stands</label><select id="status" data-edit="status">${['Looking', 'Tour booked', 'Toured', 'Applied', 'Approved', 'Passed'].map(o => h`<option ${o === a.status && 'selected'}>${o}</option>`)}</select></div></div>
      <label for="notes" style="margin-top:14px">Notes</label><textarea id="notes" data-edit="notes" rows="3">${a.notes}</textarea>
      <div class="links">${links(a, r).map(([t, u]) => h`<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`)}</div>
      <div class="row" style="margin-top:14px;flex-wrap:wrap"><button class="plain" data-do="refresh" ${busy && 'disabled'}>Look everything up again</button><button class="plain" data-do="remove">Remove apartment</button>${r.at && h`<span class="soft sm">Checked ${new Date(r.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</span>`}</div></section>`);
  drawMap(a, s);
}

function personCard(e) {
  return h`<div><div class="row">${face(e.person)}<h4 class="grow" style="margin:0">${e.person.name}</h4><span class="num ${tone(e.score)}">${e.score ?? '–'}</span></div>
    ${Object.entries(e.factors).filter(([, f]) => f.weight).map(([k, f]) => h`<div class="fac"><b>${FACTORS[k]}</b><b class="${tone(f.score)}">${f.score}</b><span class="soft sm">${k === 'commute' ? `${e.trips.length} regular trip${e.trips.length === 1 ? '' : 's'}` : f.note}${k === 'grocery' && shopLines(f)}</span><span class="bar ${tone(f.score)}"><i style="width:${f.score}%"></i></span></div>`)}
    ${e.trips.map(t => h`<div class="trip"><div class="row"><b class="grow">${t.label}</b><b class="${tone(t.score)}">${t.mins} min</b></div><div class="legs">${t.walkOnly ? 'Walk the whole way' : t.legs.map(l => h`${bullet(l.route)}<span>${l.from} to ${l.to}</span>`)}</div></div>`)}</div>`;
}
function shopLines(f) {
  return h`${f.picks.map(s => h`<span class="shop"><b>${s.name}</b> ${s.unknown ? 'isn’t a chain we track' : s.near ? `${s.mins} min walk` : `not in walking distance. Closest: ${s.address}, ${s.mins} min ${s.how}`}</span>`)}${f.missing && f.alts.length > 0 && h`<span class="shop">Nearby instead: ${f.alts.map(x => `${x.name}, ${x.mins} min walk`).join('; ')}</span>`}`;
}
const bullet = r => { const [name, bg, fg] = graph.routes[r] || [r, '#666', '#fff']; return h`<span class="bullet" style="background:${bg};color:${fg}">${name}</span>`; };
const stats = list => h`<dl class="stats">${list.filter(Boolean).map(([k, v, t]) => h`<div><dt>${k}</dt><dd class="${t}">${v}</dd></div>`)}</dl>`;

function mustSection(a) {
  const keys = [...new Set(judges(a).flatMap(featureKeys))]; if (!keys.length) return '';
  return h`<section class="sec"><h3>Must-haves to confirm</h3><p class="soft sm">Check the listing or ask on the tour. Anything unanswered stays out of the score.</p>
    ${keys.map(k => { const v = hasFeature(a, k); return h`<div class="must"><span class="grow"><b>${featureName(k)}</b><br><span class="soft sm">${judges(a).filter(p => featureKeys(p).includes(k)).map(p => p.name).join(', ')}</span></span>
      <span class="seg" role="group" aria-label="${featureName(k)}">${[['yes', 'Yes'], ['no', 'No'], ['na', 'Skip']].map(([o, t]) => h`<button id="h-${keys.indexOf(k)}-${o}" data-has="${k}" data-v="${o}" aria-pressed="${v === o}">${t}</button>`)}</span></div>`; })}</section>`;
}

// What the city already knows, shown beside the tour question it answers.
function hint(q, b) {
  if (!b || !/rat|pest/i.test(q) || /writing/i.test(q)) return /writing/i.test(q) && b?.complaints?.length ? `City complaints in 3 years: ${b.complaints.map(c => `${c.what.toLowerCase()} (${c.n})`).join(', ')}. Ask about each.` : '';
  return b.rats?.[0] ? `City rat inspection: ${b.rats[0].result}, ${day(b.rats[0].date)}. Ask about inside the unit.` : 'No city rat inspection on file.';
}
function tourSection(a) {
  const done = state.tour.filter(q => a.tour?.[q]?.done).length;
  return h`<section class="sec" id="tour"><h3>Tour checklist <span class="soft">${done} of ${state.tour.length}</span></h3>${state.tour.map((q, i) => { const t = a.tour?.[q] || {}, tip = hint(q, a.report?.building);
    return h`<div class="ask"><input type="checkbox" id="t-${i}" data-tour="${i}" ${t.done && 'checked'}><div class="grow"><label for="t-${i}">${q}</label>${tip && h`<p class="soft sm">${tip}</p>`}<input id="ta-${i}" data-answer="${i}" value="${t.a || ''}" placeholder="What they said" aria-label="Answer: ${q}"></div></div>`; })}
    <button class="plain" data-do="tour" style="margin-top:12px">Edit the questions</button></section>`;
}

function moneySection(a, c) {
  return h`<section class="sec"><h3>What it costs</h3>${a.rent ? stats([['Rent each, even split', money(c.even)], ['To move in, each', money(c.upfrontEach)], ['Combined income landlords often want', money(c.income)]]) : h`<p class="soft">Add the rent to see the split.</p>`}
    <div class="two">${[['rent', 'Total rent'], ['utils', 'Utilities a month'], ['fee', 'Broker or other fees']].map(([k, t]) => h`<div><label for="e-${k}">${t}</label><input id="e-${k}" data-edit="${k}" inputmode="numeric" value="${a[k] || ''}" placeholder="$0"></div>`)}</div>
    ${state.people.length > 1 && h`<details ${Object.values(a.split || {}).some(Boolean) && 'open'}><summary>Bedrooms aren’t equal? Set each person’s rent</summary><div class="two">${state.people.map(p => h`<div><label for="s-${p.id}">${p.name}</label><input id="s-${p.id}" data-split="${p.id}" inputmode="numeric" value="${a.split?.[p.id] || ''}" placeholder="${money(c.perPerson[p.id] || 0)}"></div>`)}</div></details>`}
    ${c.splitOff !== 0 && h`<p class="bad" style="margin-top:10px">The split is ${money(Math.abs(c.splitOff))} ${c.splitOff > 0 ? 'short of' : 'more than'} the rent.</p>`}
    ${a.fee > 0 && h`<p class="flags"><b>Ask what this fee is for.</b> Since June 2025, NYC’s FARE Act bars a broker working for the landlord from charging it to you. You only owe a broker you hired yourselves. Report problems to 311.</p>`}
    <p class="soft sm" style="margin-top:12px">Move-in assumes first month plus a one-month deposit, the most a landlord can ask for in New York. The income figure is the common 40 times the rent rule.</p></section>`;
}

function buildingSection(r, a) {
  const b = r.building; if (!b) return '';
  const bs = buildingScore(b), heat = b.complaints?.reduce((t, c) => t + c.n, 0), rat = b.rats?.[0], stab = b.year && b.year < 1974 && b.units >= 6;
  if (noHistory(b)) return h`<section class="sec"><h3>The building <span class="soft">no track record</span></h3><p>The city has no violations, complaints or landlord registration for this building${b.year ? `, built ${b.year}` : ''}. That usually means it’s new, so it isn’t scored. Ask who manages it and look up their other buildings.</p></section>`;
  return h`<section class="sec"><h3>The building ${bs && h`<span class="${tone(bs.score)}">${bs.score}</span>`}</h3>
    ${stats([b.open && ['Open hazardous violations', b.open.B + b.open.C, b.open.C ? 'bad' : b.open.B ? 'mid' : 'good'], heat != null && ['Tenant complaints, 3 years', heat], b.units && ['Homes', b.units], b.year && ['Built', b.year]])}
    <ul>${[
      ...(bs?.why || []).map(([, t]) => t + '.'),
      b.open && !b.open.B && !b.open.C && `No open class B or C violations. ${b.closed} older one${b.closed === 1 ? '' : 's'} (all classes) closed.`,
      b.bedbugs && (b.bedbugs.n == null ? 'No bedbug report on file.' : !b.bedbugs.n && `Landlord reported no bedbugs (${day(b.bedbugs.date)}).`),
      rat && `Latest rat inspection: ${rat.result} (${day(rat.date)}).`,
      b.evictions > 0 && `${b.evictions} eviction${b.evictions > 1 ? 's' : ''} carried out in the last 5 years.`,
      b.dob > 0 && `${b.dob} active Department of Buildings complaint${b.dob > 1 ? 's' : ''}.`,
      !b.registration && !b.failed.includes('reg') && 'No HPD registration found. Buildings with 3 or more homes must have one, so ask why.',
      b.registration && b.registration.until < new Date().toISOString().slice(0, 10) && `HPD registration expired ${day(b.registration.until)}.`,
      stab && 'Old and large enough that it may be rent stabilized. Ask the state (DHCR) for the free rent history.',
    ].filter(Boolean).map(t => h`<li>${t}</li>`)}</ul>
    ${b.complaints?.length > 0 && h`<p class="soft" style="margin-top:10px">Complaints were about ${b.complaints.slice(0, 5).map(c => `${c.what.toLowerCase()} (${c.n})`).join(', ')}.</p>`}
    ${b.list.length > 0 && h`<details><summary>Read the latest ${b.list.length} violations</summary>${b.list.map(v => h`<div class="viol"><b class="${v.open ? 'bad' : 'soft'}">${v.open ? 'Open' : 'Closed'}, class ${v.cls}</b> <span class="soft sm">${day(v.date)}${v.apt && `, apt ${v.apt}`}</span><br>${v.text}</div>`)}</details>`}</section>`;
}

function landlordSection(r) {
  const l = r.landlord; if (!r.building) return '';
  if (!l) return h`<section class="sec"><h3>The landlord</h3><p>No landlord registration to look up${r.building.taxOwner && `. Tax records list ${r.building.taxOwner}`}.</p></section>`;
  const v = landlordScore(l, r.building.boro, bench), top = v && Math.max(v.rate, v.normal);
  return h`<section class="sec"><h3>The landlord ${v && h`<span class="${tone(v.score)}">${v.verdict.toLowerCase()}</span>`}</h3>
    <p>${l.manager && h`Managed by <b>${l.manager}</b>. `}${l.owner && h`Owned by <b>${l.owner}</b>. `}${l.officer && h`Head officer: ${l.officer}.`}</p>
    ${v ? h`<div style="margin:16px 0">${[[l.judged, v.rate], ['Typical for the borough', v.normal]].map(([t, x], i) => h`<div class="fac"><b>${t}</b><b>${x}</b><span class="bar ${i ? 'soft' : tone(v.score)}"><i style="width:${x / top * 100}%"></i></span></div>`)}</div>
      <p class="soft sm">Hazardous violations issued per 100 homes in the last 3 years, across ${l.buildings.toLocaleString()} registered building${l.buildings === 1 ? '' : 's'} with ${l.homes.toLocaleString()} homes. ${l.openC.toLocaleString()} immediately hazardous one${l.openC === 1 ? ' is' : 's are'} still open.${v.thin ? ' That’s a small sample, so don’t lean on it.' : ''} This doesn’t cover how they treat people, so read reviews too.</p>` : h`<p class="soft">There isn’t enough registered under one company name to compare.</p>`}</section>`;
}

function nearSection(r, a) {
  const st = nearestStations(graph, a, 4), x = r.nearby, who = judges(a), shops = nearStores(a, bench.stores, Math.max(WALK * !who.length, ...who.map(walkLimit))) || [];
  const list = (t, items) => h`<div><h4>${t}</h4><ul>${items.length ? items.slice(0, 4).map(i => h`<li><span>${i.name}</span><span>${i.mins} min walk</span></li>`) : h`<li>None within a mile</li>`}</ul></div>`;
  return h`<section class="sec"><h3>Around the block</h3><div class="near"><div><h4>Subway</h4><ul>${st.map(s => h`<li><span>${s.routes.slice().sort().map(bullet)} ${s.name}</span><span>${Math.round(s.mins)} min walk</span></li>`)}</ul></div>
    <div><h4>Groceries</h4><ul>${shops.length ? shops.slice(0, 4).map(i => h`<li><span>${i.name}<br><span class="soft sm where">${i.address}</span></span><span>${i.mins} min walk</span></li>`) : h`<li>No big chain in walking distance</li>`}</ul>
      <a class="more" target="_blank" rel="noopener noreferrer" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('grocery stores near ' + a.label)}">See more on Google Maps</a></div>
    ${x && [['Gyms', x.gym], who.some(p => p.near?.church) && ['Churches', x.church], ['Pharmacies', x.pharmacy], ['Parks', x.park]].filter(Boolean).map(([t, l]) => list(t, l))}</div><p class="soft sm" style="margin-top:12px">Walking times are estimates. Groceries are well-known chains only, from Overture Maps. Other places come from OpenStreetMap, which can be out of date.</p></section>`;
}

function links(a, r) {
  const g = s => 'https://www.google.com/search?q=' + encodeURIComponent(s), who = r.landlord?.judged;
  return [a.link?.startsWith('https://') && ['Open the listing', a.link], ['Google Maps, with buses', `https://www.google.com/maps/dir/?api=1&travelmode=transit&origin=${encodeURIComponent(a.label)}`],
    ['StreetEasy history', g(`site:streeteasy.com ${short(a)} ${a.hood}`)], who && [`Reviews of ${title(who)}`, g(`"${who}" NYC tenant reviews`)],
    ['HPD Online', 'https://hpdonline.nyc.gov/hpdonline/'], ['Request rent history', 'https://hcr.ny.gov/rent-history']].filter(Boolean);
}

function drawMap(a, s) {
  if (!window.L || !$('#map')) return;
  map = L.map('map', { scrollWheelZoom: false }).setView([a.lat, a.lon], 15);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
  const pin = (p, bg, text, label, size = 26) => { const tip = document.createElement('span'); tip.textContent = label;
    L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', iconSize: [size, size], html: esc(h`<div class="pin" style="background:${bg};width:${size}px;height:${size}px">${text}</div>`) }), title: label }).bindTooltip(tip).addTo(map); };
  const seen = new Set();
  for (const st of nearestStations(graph, a, 3)) pin(st, '#222', 'M', `${st.name} station`);
  for (const e of s.each) for (const k of ['church', 'gym', 'grocery']) { const x = e.near[k]; if (x && !seen.has(x.name + x.lat)) { seen.add(x.name + x.lat); pin(x, { church: '#7a3e9d', gym: '#1f5fa8', grocery: '#1c6b43' }[k], { church: 'C', gym: 'G', grocery: 'F' }[k], `${x.name}, ${x.mins} min walk`); } }
  pin(a, '#922f1f', '★', short(a), 36);
}

// ---------- Editing ----------
$('#report').addEventListener('change', e => {
  const a = state.apts.find(x => x.id === current), d = e.target.dataset; if (!a) return;
  if (d.edit) a[d.edit] = ['notes', 'status'].includes(d.edit) ? e.target.value : n(e.target.value);
  else if (d.answer) { const q = state.tour[d.answer]; a.tour = { ...a.tour, [q]: { ...a.tour?.[q], a: e.target.value.slice(0, 500) } }; }
  else if (d.tour) { const q = state.tour[d.tour]; a.tour = { ...a.tour, [q]: { ...a.tour?.[q], done: e.target.checked } }; }
  else if (d.split) a.split = { ...a.split, [d.split]: n(e.target.value) }; else return;
  a.updated = Date.now(); persist();
  if (d.edit === 'notes' || d.answer) return;
  redraw();
});
function redraw() {
  // Redraw after focus has moved, then give it back, so tabbing between fields still works.
  setTimeout(() => { const id = document.activeElement?.id, y = scrollY; draw(); if (id) document.getElementById(id)?.focus({ preventScroll: true }); scrollTo(0, y); });
}
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.apt) show(b.dataset.apt);
  if (b.dataset.person) editPerson(state.people.find(p => p.id === b.dataset.person), b.dataset.person === 'me' || !state.people.length);
  if (b.dataset.me) { state.me = b.dataset.me; keep(); current = best(); draw(); }
  if (b.dataset.do === 'who') { state.me = ''; keep(); draw(); }
  const a = state.apts.find(x => x.id === current);
  if (b.dataset.has && a) { const { has: k, v } = b.dataset; a.has = { ...a.has }; if (a.has[k] === v) delete a.has[k]; else a.has[k] = v; a.updated = Date.now(); persist(); redraw(); }
  if (b.dataset.view) { state.view = b.dataset.view; keep(); $('#msg').textContent = ''; current = best(); draw(); }
  if (b.dataset.do === 'publish' && a) ask(`Share ${short(a)} with the group?`, `${state.group ? 'Everyone in your group will see it' : 'It moves to the group list, and everyone sees it once you start or join a group'}, including your notes, tour answers and rent split.`, 'Share it', () => {
    const x = state.apts.find(y => y.id === a.id); if (!x) return; delete x.mine; x.updated = Date.now(); persist(); show(x.id); });
  if (b.dataset.do === 'tour') editTour();
  if (b.dataset.do === 'refresh' && a) investigate(a);
  if (b.dataset.do === 'remove' && a) ask(`Remove ${short(a)}?`, state.group && !a.mine ? 'It disappears for everyone in your group.' : 'Its notes and report will be deleted from this browser.', 'Remove', () => { state.apts = state.apts.filter(x => x.id !== a.id); if (!a.mine) state.gone = { ...state.gone, ['a_' + a.id]: Date.now() }; current = best(); persist(); draw(); });
});
$('.logo').addEventListener('click', e => { e.preventDefault(); current = null; draw(); });

const dlg = $('#dlg');
function ask(head, text, yes, then) {
  put(dlg, h`<form method="dialog"><h2>${head}</h2><p>${text}</p><div class="row"><button class="main" value="yes">${yes}</button><button class="plain" value="no">Cancel</button></div></form>`);
  dlg.onclose = () => { if (dlg.returnValue === 'yes') then(); }; dlg.returnValue = ''; dlg.showModal();
}

function editTour() {
  put(dlg, h`<form method="dialog"><h2>Tour questions</h2><div><label for="tq">One per line. Every apartment uses this list.</label><textarea id="tq" rows="12">${state.tour.join('\n')}</textarea></div><div class="row"><button class="main" value="yes">Save</button><button class="plain" value="no">Cancel</button></div></form>`);
  dlg.onclose = () => { if (dlg.returnValue === 'yes') { state.tour = [...new Set($('#tq').value.split('\n').map(t => t.trim().slice(0, 200)).filter(Boolean))]; state.tourAt = Date.now(); persist(); draw(); } }; dlg.returnValue = ''; dlg.showModal();
}

function editPerson(old, isMe = false) {
  const p = structuredClone(old || { id: uid(), name: '', maxRent: 0, places: [], near: {}, weights: { ...DEFAULT_WEIGHTS } });
  if (!p.places.length) p.places.push({ id: uid(), label: 'Work', perWeek: 5, max: 45 });
  const weight = k => h`<select id="w-${k}">${['Skip it', 'A little', 'A lot', 'Top priority'].map((o, i) => h`<option value="${i}" ${i === (p.weights?.[k] ?? DEFAULT_WEIGHTS[k]) && 'selected'}>${o}</option>`)}</select>`;
  const row = x => h`<div class="place" data-id="${x.id}"><div class="field"><label for="l${x.id}">Place</label><input id="l${x.id}" data-k="label" value="${x.label}" placeholder="Acting class"></div>
    <div class="field"><label for="a${x.id}">Address</label><input id="a${x.id}" data-k="address" value="${x.address || ''}" placeholder="Start typing an NYC address"><ul class="hits" hidden></ul></div>
    <div class="field"><label for="w${x.id}">Trips a week</label><input id="w${x.id}" data-k="perWeek" inputmode="numeric" value="${x.perWeek}"></div><div class="field"><label for="m${x.id}">Max minutes</label><input id="m${x.id}" data-k="max" inputmode="numeric" value="${x.max}"></div>
    <button type="button" class="plain" data-drop aria-label="Remove this place">✕</button></div>`;
  put(dlg, h`<form><h2>${old ? p.name : 'Add a roommate'}</h2>
    <div class="two"><div><label for="p-name">Name</label><input id="p-name" value="${p.name}" required maxlength="40"></div><div><label for="p-rent">Most you’d pay a month, with utilities</label><input id="p-rent" inputmode="numeric" value="${p.maxRent || ''}" placeholder="$1,500"></div><div><label for="p-move">Ideal move-in date</label><input id="p-move" type="date" value="${p.moveIn || ''}"></div></div>
    <div><h3>Places you go every week</h3><p class="soft sm">Work, classes, your church, family. Anywhere with an address.</p><div id="places">${p.places.map(row)}</div><button type="button" class="plain" id="more" style="margin-top:12px">Add a place</button></div>
    <div><h3 style="margin-bottom:10px">Must-haves</h3><div class="checks">${Object.entries(FEATURES).map(([k, t]) => h`<label><input type="checkbox" value="${k}" ${p.must?.includes(k) && 'checked'}> ${t}</label>`)}</div>
      <div class="two" style="margin-top:14px"><div><label for="p-stop">Longest walk to the subway</label><input id="p-stop" inputmode="numeric" value="${p.stationMax || ''}" placeholder="Minutes"></div><div><label for="p-lines">Which lines count</label><input id="p-lines" value="${p.lines || ''}" placeholder="Any, or A, C"></div></div>
      <label for="p-extra" style="margin-top:14px">Anything else, one per line</label><textarea id="p-extra" rows="2">${(p.extra || []).join('\n')}</textarea></div>
    <div><h3 style="margin-bottom:10px">What you want in walking distance</h3><div class="two"><div><label for="p-walk">Walking distance is under this many minutes</label><input id="p-walk" inputmode="numeric" value="${p.walk || WALK}"></div>
      <div><label for="p-gym">Gym</label><input id="p-gym" value="${p.near.gym || ''}" placeholder="Any, or Blink, Planet"></div></div></div>
    <div><label for="p-shop">Preferred grocery stores</label><p class="soft sm" style="margin-bottom:8px">Pick as many as you like, or none if any store works.</p><div class="chips" id="shops"></div><select id="p-shop"></select></div>
    <div class="checks extra"><label><input type="checkbox" id="p-churchon" ${p.near.church && 'checked'}> Look for a church nearby and count it in my score</label>
      <div class="two" id="churchbox" ${!p.near.church && 'hidden'}><div><label for="p-church">What kind</label><select id="p-church">${Object.entries(FAITHS).filter(([k]) => k).map(([k, [t]]) => h`<option value="${k}" ${k === (p.near.church || 'christian') && 'selected'}>${t}</option>`)}</select></div>
      <div><label for="w-church">How much it matters</label>${weight('church')}</div></div><p class="soft sm">Already have a church? Add it under “Places you go every week” instead.</p></div>
    <div><h3 style="margin-bottom:10px">How much each thing matters</h3><div class="weights">${Object.entries(FACTORS).filter(([k]) => k !== 'church').map(([k, t]) => h`<div><label for="w-${k}">${t}</label>${weight(k)}</div>`)}</div></div>
    <p id="p-err" class="bad" role="alert"></p>
    <div class="row" style="flex-wrap:wrap"><button class="main">Save</button><button type="button" class="plain" data-x>Cancel</button>${old && h`<button type="button" class="plain" data-del>Remove ${p.name}</button>`}</div></form>`);
  // Grocery stores: choosing one from the menu adds a chip, and tapping the chip removes it.
  let shops = (p.near.grocery || '').split(',').map(t => t.trim()).filter(Boolean);
  const chains = [...new Set(bench.stores.map(s => s[0]))].sort((a, b) => a.localeCompare(b));
  const drawShops = () => {
    put($('#shops'), shops.map((t, i) => h`<button type="button" class="chip" data-shop="${i}" aria-label="Remove ${t}">${t} <span aria-hidden="true">✕</span></button>`));
    put($('#p-shop'), h`<option value="">${shops.length ? 'Add another store' : 'Choose a store'}</option>${chains.filter(c => !shops.includes(c)).map(c => h`<option>${c}</option>`)}`);
  };
  drawShops();
  $('#p-churchon').onchange = e => { $('#churchbox').hidden = !e.target.checked; };
  $('#p-shop').onchange = e => { if (e.target.value) { shops.push(e.target.value); drawShops(); } };
  const wire = el => { const x = p.places.find(q => q.id === el.dataset.id); addressBox(el.querySelector('[data-k=address]'), el.querySelector('.hits'), hit => { if (hit) Object.assign(x, { address: hit.label, lat: hit.lat, lon: hit.lon }); else { x.lat = 0; x.lon = 0; } }); };
  dlg.querySelectorAll('.place').forEach(wire);
  $('#more').onclick = () => { const x = { id: uid(), label: '', perWeek: 1, max: 45 }; p.places.push(x); $('#places').insertAdjacentHTML('beforeend', esc(row(x))); wire($('#places').lastElementChild); $('#l' + x.id).focus(); };
  dlg.onclick = e => {
    const drop = e.target.closest('[data-drop]'); if (drop) { const el = drop.closest('.place'); p.places = p.places.filter(x => x.id !== el.dataset.id); el.remove(); }
    const chip = e.target.closest('[data-shop]'); if (chip) { shops.splice(+chip.dataset.shop, 1); drawShops(); $('#p-shop').focus(); }
    if (e.target.closest('[data-x]')) dlg.close();
    if (e.target.closest('[data-del]')) { dlg.close(); setTimeout(() => ask(`Remove ${p.name}?`, state.group ? 'They disappear for everyone in your group.' : 'Their places and preferences will be deleted from this browser.', 'Remove', () => { state.people = state.people.filter(x => x.id !== p.id); state.gone = { ...state.gone, ['p_' + p.id]: Date.now() }; persist(); draw(); })); }
  };
  dlg.querySelector('form').onsubmit = async e => {
    e.preventDefault(); const err = $('#p-err'), save = dlg.querySelector('.main'); err.textContent = '';
    p.name = $('#p-name').value.trim(); p.maxRent = n($('#p-rent').value); if ($('#p-move').value) p.moveIn = $('#p-move').value; else delete p.moveIn;
    p.near = { church: $('#p-churchon').checked ? $('#p-church').value : '', gym: $('#p-gym').value.trim(), grocery: shops.join(', ') };
    p.weights = Object.fromEntries(Object.keys(FACTORS).map(k => [k, +$('#w-' + k).value]));
    const walk = Math.min(60, Math.max(3, Math.round(n($('#p-walk').value)) || WALK)); if (walk === WALK) delete p.walk; else p.walk = walk;
    p.must = [...dlg.querySelectorAll('.checks:not(.extra) input:checked')].map(x => x.value); p.stationMax = n($('#p-stop').value); p.lines = $('#p-lines').value.trim().slice(0, 30);
    p.extra = [...new Set($('#p-extra').value.split('\n').map(t => t.trim().slice(0, 80)).filter(Boolean))].slice(0, 10);
    save.disabled = true;
    try {
      for (const el of dlg.querySelectorAll('.place')) {
        const x = p.places.find(q => q.id === el.dataset.id), v = k => el.querySelector(`[data-k=${k}]`).value.trim();
        x.label = v('label') || 'Place'; x.perWeek = n(v('perWeek')) || 1; x.max = n(v('max')) || 45;
        const text = v('address'); if (!text) { x.address = ''; continue; }
        if (!x.lat) { const hit = (await searchAddress(text, 1))[0]; if (!hit) { err.textContent = `Couldn’t find “${text}” in NYC. Pick it from the list.`; return; } Object.assign(x, { address: hit.label, lat: hit.lat, lon: hit.lon }); }
      }
    } catch { err.textContent = 'The address service didn’t answer. Try saving again.'; return; } finally { save.disabled = false; }
    p.places = p.places.filter(x => x.address); p.updated = Date.now();
    const i = state.people.findIndex(x => x.id === p.id); i < 0 ? state.people.push(p) : state.people[i] = merge3(old, p, state.people[i]);   // keeps changes that arrived while this was open
    if (isMe) state.me = p.id;
    persist(); dlg.close(); draw();
  };
  dlg.onclose = () => { dlg.onclick = null; }; dlg.showModal();
}

// ---------- Sharing ----------
$('#share').addEventListener('click', () => {
  if (DATABASE) return groupDialog();
  const link = toLink(state);
  put(dlg, h`<form method="dialog"><h2>Share with roommates</h2><p>Anyone who opens this link gets your roommates and apartments, and can add their own details. They send their link back, and you open it to combine the two.</p>
    <div><label for="link">Your link</label><input id="link" readonly value="${link}"></div><p class="soft sm">It contains work addresses and budgets, so send it only to people moving in with you. It’s a snapshot: send a new one after changes.</p>
    <div class="row"><button type="button" class="main" id="copy">Copy link</button><button class="plain">Done</button></div></form>`);
  dlg.onclose = null; dlg.showModal();
  $('#copy').onclick = async () => { try { await navigator.clipboard.writeText(link); $('#copy').textContent = 'Copied'; } catch { $('#link').select(); } };
});
function offerJoin() {
  const got = fromLink(location.hash), box = $('#join'); if (!location.hash.startsWith('#join=')) return;
  history.replaceState(null, '', location.pathname);
  if (!got) { $('#msg').textContent = 'That roommate link is damaged. Ask for a new one.'; return; }
  const names = got.people.map(p => p.name).join(', ');
  put(box, h`<div><p style="flex:1 1 280px"><b>Add what your roommate sent?</b> ${names || 'No roommates'}, and ${got.apts.length} apartment${got.apts.length === 1 ? '' : 's'}. Nothing you have gets deleted.</p><button class="main">Add it</button><button class="plain">Ignore</button></div>`);
  box.hidden = false;
  const [yes, no] = box.querySelectorAll('button');
  no.onclick = () => { box.hidden = true; };
  yes.onclick = async () => { state = merge(state, got); persist(); box.hidden = true; draw(); for (const a of state.apts.filter(x => !x.report)) await investigate(a); if (!current) { current = best(); draw(); } };
}
// ---------- The live group list ----------
const LIVE = { connecting: 'Connecting…', live: 'Live', offline: 'Offline', blocked: 'Can’t sync' };
async function connect() {
  sync?.stop(); sync = null; $('#live').textContent = state.group ? LIVE.connecting : ''; $('#share').textContent = state.group ? 'Invite roommates' : 'Share with roommates';
  if (!state.group || !DATABASE) { $('#live').textContent = ''; return; }
  const secret = state.group;
  sync = await startSync({ database: DATABASE, secret, onStatus: s => { $('#live').textContent = LIVE[s]; },
    store: { get base() { return state.base ||= {}; }, saveBase: keep, all: () => records(state), set: (name, v) => { putRecord(state, name, v); keep(); refreshSoon(); } } });
}
// Someone else's change arrived. Don't redraw while a field here has unsaved typing in it.
let refreshTimer, waiting = false;
const typing = () => { const e = document.activeElement; return $('#report').contains(e) && (e.tagName === 'SELECT' || (/^(INPUT|TEXTAREA)$/.test(e.tagName) && e.type !== 'checkbox' && e.value !== e.defaultValue)); };
function refreshSoon() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => {
  if (!state.apts.some(a => a.id === current)) current = best();
  drawLists(); drawPeople(); drawApts(); waiting = typing(); if (waiting) return; redraw(); catchUp();
}, 150); }
$('#report').addEventListener('focusout', () => { if (waiting) refreshSoon(); });
let catching = false;
async function catchUp() { if (catching) return; catching = true; try { let a; const tried = new Set(); while ((a = state.apts.find(x => !x.report && !tried.has(x.id) && !loading.has(x.id)))) { tried.add(a.id); await investigate(a); } } finally { catching = false; } }

function join(secret) { state.group = secret; state.base = {}; keep(); connect(); }
function groupDialog() {
  if (!state.group) {
    put(dlg, h`<form method="dialog"><h2>Share one live list</h2><p>Start a group and everyone sees the same roommates, apartments and tour notes, updated within seconds.</p><p>What’s on the group list on this device becomes the start of it. Places under “Just me” stay private.</p>
      <p class="soft sm">The list is encrypted before it leaves your browser. The key is in your group link, so only people with the link can read it.</p><div class="row"><button class="main" value="yes">Start our group</button><button class="plain" value="no">Not now</button></div></form>`);
    dlg.onclose = () => { if (dlg.returnValue === 'yes') { join(newSecret()); groupDialog(); } }; dlg.returnValue = ''; dlg.showModal(); return;
  }
  const link = location.href.split('#')[0] + '#group=' + state.group;
  put(dlg, h`<form method="dialog"><h2>Invite your roommates</h2><p>Send everyone this link. They open it once on each device they use. Save it for yourself too: it’s the only way back in.</p><div><label for="link">Your group’s private link</label><input id="link" readonly value="${link}"></div>
    <p class="soft sm">Anyone with this link can see and change everything, including budgets and work addresses. Keep it in your group chat.</p><div class="row" style="flex-wrap:wrap"><button type="button" class="main" id="copy">Copy link</button><button class="plain">Done</button><button type="button" class="plain" id="leave">Leave group on this device</button></div></form>`);
  dlg.onclose = null; if (!dlg.open) dlg.showModal();
  $('#copy').onclick = async () => { try { await navigator.clipboard.writeText(link); $('#copy').textContent = 'Copied'; } catch { $('#link').select(); } };
  $('#leave').onclick = () => { dlg.close(); setTimeout(() => ask('Leave the group on this device?', 'You keep a copy of the list here, but it stops updating. You’ll need the link to get back in.', 'Leave', () => { state.group = ''; state.base = {}; keep(); connect(); })); };
}
function offerGroup() {
  if (!location.hash.startsWith('#group=')) return;
  const secret = location.hash.slice(7), box = $('#join'); history.replaceState(null, '', location.pathname);
  if (!isSecret(secret)) { $('#msg').textContent = 'That group link is incomplete. Copy the whole link and try again.'; return; }
  if (!DATABASE) { $('#msg').textContent = 'Live groups aren’t switched on yet.'; return; }
  if (secret === state.group) return;
  const mine = state.people.length + state.apts.filter(a => !a.mine).length;
  put(box, h`<div><p style="flex:1 1 280px"><b>Join your roommates’ live list?</b> ${state.group ? 'This device leaves its current group. ' : ''}${mine ? 'Your group list on this device gets added to it for everyone. Places under “Just me” stay private.' : 'Then add yourself so apartments get scored for you too.'}</p><button class="main">Join</button><button class="plain">Not now</button></div>`);
  box.hidden = false; const [yes, no] = box.querySelectorAll('button');
  yes.onclick = () => { box.hidden = true; join(secret); }; no.onclick = () => { box.hidden = true; };
}
addEventListener('hashchange', () => { offerJoin(); offerGroup(); receive(); });

// ---------- Start ----------
try {
  const [sub, b, shops] = await Promise.all(['subway', 'benchmarks', 'groceries'].map(f => fetch(`data/${f}.json`).then(r => { if (!r.ok) throw r.status; return r.json(); })));
  graph = buildGraph(sub); bench = { ...b, stores: shops.stores }; current = best();
  draw(); offerJoin(); offerGroup(); receive(); connect();
} catch (e) { console.error(e); $('#msg').textContent = 'The page couldn’t load its data files. Refresh, or run it with “npm start”.'; }
