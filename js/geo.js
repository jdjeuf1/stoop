// Distance helpers shared by the lookups and the subway router.
const R = 6371000, rad = d => d * Math.PI / 180;

export function metres(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Streets aren't straight lines: add 25%, then walk at 80 metres a minute (3 mph).
export const walkMins = (a, b) => metres(a, b) * 1.25 / 80;
