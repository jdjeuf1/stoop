// Turns whatever someone pastes into {address, unit, rent, beds, link, name, near}.
// It handles a plain address, a line or page of listing text, a listing link, or a page sent by the bookmark button.
const TYPES = 'street|st|avenue|ave|av|road|rd|place|pl|boulevard|blvd|drive|dr|parkway|pkwy|lane|ln|court|ct|terrace|ter|broadway|plaza|plz|square|sq|highway|hwy|walk|way|row|slip|concourse|turnpike';
const STREET = new RegExp(`\\b\\d{1,5}(?:-\\d{1,4})?[a-z]?\\s+(?:(?:[nsew]|[a-z0-9.’']+)\\s+){0,4}?(?:${TYPES})\\b\\.?`, 'i');
const TOWN = /\b(brooklyn|manhattan|queens|bronx|staten island|new york|astoria|long island city|ridgewood|flushing|jamaica|sunnyside|woodside|elmhurst|jackson heights|forest hills)\b/i;
const num = s => Number(String(s).replace(/[^\d.]/g, '')) || 0;

const findRent = t => { for (const m of t.matchAll(/\$\s*(\d[\d,]{2,})/g)) { const v = num(m[1]); if (v >= 700 && v <= 40000) return v; } return 0; };
const findBeds = t => +(t.match(/\b(\d{1,2})\s*-?\s*(?:br|bd|bdrm|beds?|bedrooms?)\b/i)?.[1] ?? t.match(/\b(\d{1,2})br/i)?.[1] ?? 0);
const findUnit = t => t.match(/(?:#\s*|\b(?:apt|apartment|unit)\.?\s*#?)(\d+[a-z]{0,2}|[a-z]{1,2}\d*|ph\w*)\b/i)?.[1] || '';

export function findAddress(t) {
  const m = t.match(STREET); if (!m) return '';
  // Only trust a borough or neighbourhood named right after the street.
  const town = t.slice(m.index + m[0].length, m.index + m[0].length + 60).match(TOWN);
  return (m[0] + (town ? ', ' + town[0] : '')).replace(/\s+/g, ' ');
}

// "41-26-27-street-long_island_city" is 41-26 27 Street: in Queens the house number itself has a dash.
function unslug(s) {
  const type = `(?:${TYPES})(?:-|_|$)`;
  return s.replace(new RegExp(`^(\\d+)-(\\d+)-(?=\\d+[a-z]*-${type})`, 'i'), '$1~$2 ').replace(/[-_]/g, ' ').replace('~', '-').replace(/\s+/g, ' ').trim();
}

function fromLink(raw) {
  let u; try { u = new URL(raw); } catch { return {}; }
  if (!/^https?:$/.test(u.protocol)) return {};
  const parts = u.pathname.split('/').filter(Boolean).map(p => { try { return decodeURIComponent(p); } catch { return p; } });
  const out = { link: 'https://' + u.host + u.pathname, site: u.hostname.replace(/^www\./, '') };
  if (/(^|\.)streeteasy\.com$/.test(u.hostname) && parts[0] === 'building' && parts[1]) {
    const words = unslug(parts[1]);
    return { ...out, unit: (parts[2] || '').slice(0, 12), ...(/^\d/.test(words) ? { address: words } : { name: words }) };
  }
  if (/craigslist\.org$/.test(u.hostname)) return { ...out, site: 'Craigslist', beds: findBeds(parts.join(' ').replace(/-/g, ' ')) };
  for (const p of parts) { const words = unslug(p), address = /^\d/.test(words) && findAddress(words); if (address) return { ...out, address, unit: findUnit(words) }; }
  return out;
}

export function parseListing(input) {
  const text = String(input || ''), raw = text.match(/https?:\/\/\S+/)?.[0], link = raw ? fromLink(raw) : {};
  const rest = text.replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim(), rent = findRent(rest), beds = findBeds(rest), unit = findUnit(rest);
  let address = findAddress(rest);
  // While someone is still typing there's no street type yet, so use their words as they are.
  if (!address && !raw && rest.length < 80) address = rest.replace(/\$\s*[\d,]+/g, ' ').replace(/(?:#\s*|\b(?:apt|unit)\.?\s*)\w+/gi, ' ').replace(/\s+/g, ' ').trim();
  return { site: '', link: '', name: '', near: null, ...link, address: address || link.address || '', unit: unit || link.unit || '', rent, beds: beds || link.beds || 0 };
}

// ---------- The bookmark button ----------
// It runs on the listing page only when clicked, copies what's on screen, and hands it to Stoop
// after the # in the address, which never leaves the browser.
export const bookmarklet = home => 'javascript:' + encodeURIComponent(`(()=>{const q=s=>document.querySelector(s),m=n=>(q('meta[property="'+n+'"],meta[name="'+n+'"]')||{}).content||'',i=s=>(q(s)||{}).innerText||'',p=q('[data-latitude]');
const d={u:location.href,h:i('h1')+' | '+m('og:title')+' | '+document.title,a:i('.mapaddress'),g:p?p.dataset.latitude+';'+p.dataset.longitude:m('geo.position'),j:[...document.querySelectorAll('script[type="application/ld+json"]')].map(s=>s.textContent).join(' ').slice(0,12000),x:document.body.innerText.slice(0,6000)};
open(${JSON.stringify(home)}+'#add='+encodeURIComponent(JSON.stringify(d)),'stoop')})()`);

export function fromPage(hash) {
  let d; try { d = JSON.parse(decodeURIComponent(hash.slice(5))); } catch { return null; }
  if (!d || typeof d !== 'object') return null;
  const s = k => String(d[k] ?? '').slice(0, 20000), link = fromLink(s('u')), head = s('h'), body = s('x'), data = s('j');
  const street = data.match(/"streetAddress"\s*:\s*"([^"\\]{3,90})"/)?.[1] || '';
  // Most reliable first. The page text comes last because it can hold the broker's office address.
  const address = [street, s('a'), head].map(findAddress).find(Boolean) || link.address || findAddress(body);
  const [lat, lon] = s('g').split(/[;,]/).map(Number), pinned = lat > 40.4 && lat < 41 && lon > -74.3 && lon < -73.6;
  return { name: '', ...link, address, unit: findUnit(street) || link.unit || findUnit(head), rent: findRent(head) || num(data.match(/"price"\s*:\s*"?(\d{3,5})\b/)?.[1]) || findRent(body),
    beds: findBeds(head) || link.beds || findBeds(body), near: !address && pinned ? { lat, lon } : null };
}
