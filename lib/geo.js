// Offline geography for Germany + Switzerland: city table, commute estimate, optional geocoding.
const CITIES = [
  // Germany
  ['Berlin', 'Germany', 52.520, 13.405], ['Hamburg', 'Germany', 53.551, 9.994],
  ['Munich', 'Germany', 48.137, 11.575, ['münchen', 'muenchen']], ['Cologne', 'Germany', 50.938, 6.960, ['köln', 'koeln']],
  ['Frankfurt', 'Germany', 50.110, 8.682, ['frankfurt am main']], ['Stuttgart', 'Germany', 48.775, 9.182],
  ['Düsseldorf', 'Germany', 51.228, 6.774, ['dusseldorf', 'duesseldorf']], ['Leipzig', 'Germany', 51.340, 12.375],
  ['Dortmund', 'Germany', 51.514, 7.468], ['Essen', 'Germany', 51.455, 7.012], ['Bremen', 'Germany', 53.079, 8.802],
  ['Dresden', 'Germany', 51.050, 13.738], ['Hanover', 'Germany', 52.375, 9.732, ['hannover']],
  ['Nuremberg', 'Germany', 49.452, 11.077, ['nürnberg', 'nuernberg']], ['Duisburg', 'Germany', 51.435, 6.763],
  ['Bochum', 'Germany', 51.482, 7.216], ['Wuppertal', 'Germany', 51.256, 7.150], ['Bielefeld', 'Germany', 52.021, 8.533],
  ['Bonn', 'Germany', 50.737, 7.098], ['Münster', 'Germany', 51.961, 7.629, ['munster', 'muenster']],
  ['Karlsruhe', 'Germany', 49.007, 8.404], ['Mannheim', 'Germany', 49.488, 8.466], ['Augsburg', 'Germany', 48.371, 10.898],
  ['Wiesbaden', 'Germany', 50.083, 8.240], ['Mainz', 'Germany', 49.999, 8.274], ['Heidelberg', 'Germany', 49.399, 8.672],
  ['Darmstadt', 'Germany', 49.873, 8.651], ['Freiburg', 'Germany', 47.999, 7.842], ['Ulm', 'Germany', 48.401, 9.988],
  ['Regensburg', 'Germany', 49.013, 12.101], ['Würzburg', 'Germany', 49.792, 9.953, ['wurzburg', 'wuerzburg']],
  ['Kiel', 'Germany', 54.323, 10.123], ['Potsdam', 'Germany', 52.396, 13.058], ['Erfurt', 'Germany', 50.978, 11.029],
  ['Rostock', 'Germany', 54.092, 12.099], ['Kassel', 'Germany', 51.313, 9.480], ['Aachen', 'Germany', 50.776, 6.084],
  ['Ingolstadt', 'Germany', 48.766, 11.425], ['Heilbronn', 'Germany', 49.142, 9.219], ['Offenbach', 'Germany', 50.100, 8.766],
  ['Ludwigshafen', 'Germany', 49.477, 8.445], ['Leverkusen', 'Germany', 51.046, 6.985], ['Neuss', 'Germany', 51.198, 6.692],
  ['Böblingen', 'Germany', 48.683, 9.013, ['boblingen', 'boeblingen']], ['Walldorf', 'Germany', 49.294, 8.643],
  ['Eschborn', 'Germany', 50.143, 8.571], ['Bad Homburg', 'Germany', 50.227, 8.618, ['bad homburg vor der höhe']],
  // Switzerland
  ['Zurich', 'Switzerland', 47.377, 8.541, ['zürich', 'zuerich']], ['Geneva', 'Switzerland', 46.204, 6.143, ['genf', 'genève', 'geneve']],
  ['Basel', 'Switzerland', 47.558, 7.589], ['Bern', 'Switzerland', 46.948, 7.447, ['berne']],
  ['Lausanne', 'Switzerland', 46.520, 6.633], ['Winterthur', 'Switzerland', 47.499, 8.729],
  ['Lucerne', 'Switzerland', 47.050, 8.309, ['luzern']], ['St. Gallen', 'Switzerland', 47.424, 9.377, ['sankt gallen', 'st gallen']],
  ['Lugano', 'Switzerland', 46.003, 8.951], ['Zug', 'Switzerland', 47.172, 8.517], ['Baden', 'Switzerland', 47.473, 8.307],
  ['Schaffhausen', 'Switzerland', 47.696, 8.634], ['Fribourg', 'Switzerland', 46.806, 7.161, ['freiburg im üechtland']],
  ['Chur', 'Switzerland', 46.850, 9.532], ['Thun', 'Switzerland', 46.758, 7.628], ['Aarau', 'Switzerland', 47.392, 8.044],
  ['Neuchâtel', 'Switzerland', 46.990, 6.931, ['neuchatel']], ['Biel', 'Switzerland', 47.137, 7.247, ['bienne', 'biel/bienne']],
].map(([name, country, lat, lon, aliases = []]) => ({
  name, country, lat, lon,
  keys: [name, ...aliases].map(norm),
}));

function norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

const FRENCH_CITIES = new Set(['Geneva', 'Lausanne', 'Neuchâtel', 'Fribourg', 'Biel']);
const ITALIAN_CITIES = new Set(['Lugano']);

function findCity(name) {
  const n = norm(name);
  if (!n) return null;
  return CITIES.find((c) => c.keys.includes(n)) || null;
}

// Earliest city mention in free text (advert location line usually comes early).
function findCityInText(text) {
  const t = norm(text).slice(0, 4000);
  let best = null;
  for (const c of CITIES) {
    for (const k of c.keys) {
      const m = new RegExp(`(^|[^a-z])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).exec(t);
      if (m && (!best || m.index < best.index)) best = { city: c, index: m.index };
    }
  }
  return best ? best.city : null;
}

function haversineKm(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Door-to-door estimate: 5 min overhead + straight-line km * 1.3 (road factor) at ~60 km/h.
function commuteMinutes(a, b) {
  return Math.round(5 + haversineKm(a, b) * 1.3);
}

function citiesWithin(origin, maxMinutes) {
  return CITIES
    .map((c) => ({ city: c, minutes: c.name === origin.name ? 0 : commuteMinutes(origin, c) }))
    .filter((x) => x.minutes <= maxMinutes)
    .sort((a, b) => a.minutes - b.minutes);
}

// Optional: look up a place that is not in the table (needs network access to OpenStreetMap).
async function geocode(q) {
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'vacancy-agent/1.0' }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const [hit] = await r.json();
    if (!hit) return null;
    return { name: q, country: '', lat: parseFloat(hit.lat), lon: parseFloat(hit.lon), keys: [norm(q)] };
  } catch { return null; }
}

module.exports = {
  CITIES, FRENCH_CITIES, ITALIAN_CITIES, norm, findCity, findCityInText,
  haversineKm, commuteMinutes, citiesWithin, geocode,
};
