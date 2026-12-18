// Sample candidate provider: generates SYNTHETIC but realistic profiles (no real people).
// A real provider (Apollo, People Data Labs, Proxycurl, your ATS...) only has to implement the same
// `search()` signature and be registered in providers/index.js.
const { CITIES, FRENCH_CITIES, ITALIAN_CITIES, norm, citiesWithin, commuteMinutes } = require('../lib/geo');

const DE_FIRST = ['Lukas', 'Anna', 'Jonas', 'Laura', 'Felix', 'Marie', 'Maximilian', 'Sophie', 'Tim', 'Lena', 'Paul', 'Julia', 'Niklas', 'Hannah', 'Jan', 'Katharina', 'Moritz', 'Johanna', 'Florian', 'Clara', 'Stefan', 'Nina', 'Tobias', 'Sarah', 'Matthias', 'Eva', 'Daniel', 'Miriam'];
const DE_LAST = ['Müller', 'Schmidt', 'Schneider', 'Fischer', 'Weber', 'Meyer', 'Wagner', 'Becker', 'Hoffmann', 'Schäfer', 'Koch', 'Richter', 'Klein', 'Wolf', 'Schröder', 'Neumann', 'Schwarz', 'Zimmermann', 'Braun', 'Krüger', 'Hartmann', 'Lange', 'Werner', 'Krause', 'Huber', 'Keller', 'Frei', 'Baumann'];
const FR_FIRST = ['Antoine', 'Camille', 'Julien', 'Chloé', 'Nicolas', 'Léa', 'Thomas', 'Manon', 'Pierre', 'Élodie'];
const FR_LAST = ['Dubois', 'Moreau', 'Laurent', 'Girard', 'Rochat', 'Favre', 'Perrin', 'Bonvin', 'Chevalley', 'Morel'];
const IT_FIRST = ['Marco', 'Giulia', 'Luca', 'Chiara', 'Matteo', 'Francesca'];
const IT_LAST = ['Rossi', 'Bianchi', 'Ferrari', 'Bernasconi', 'Colombo', 'Ricci'];
const INTL_FIRST = ['Arjun', 'Elena', 'Mehmet', 'Aylin', 'Piotr', 'Katarzyna', 'Diego', 'Ioana', 'Omar', 'Mei', 'Andrei', 'Nadia'];
const INTL_LAST = ['Sharma', 'Petrova', 'Yilmaz', 'Kaya', 'Kowalski', 'Nowak', 'Garcia', 'Popescu', 'Haddad', 'Chen', 'Ionescu', 'Rahman'];

// Fallback employers if the advert gave no peer companies.
const GENERIC_EMPLOYERS = ['SAP', 'Siemens', 'Bosch', 'Zalando', 'Swisscom', 'ABB', 'Allianz', 'Deutsche Telekom', 'Roche', 'Zühlke'];

function hash(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return (h ^= h >>> 16) >>> 0; };
}
function prng(seedStr) {
  let a = hash(seedStr)();
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const slug = (s) => norm(s).replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

function namePair(r, city) {
  const x = r();
  if (FRENCH_CITIES.has(city.name) && x < 0.7) return [pick(r, FR_FIRST), pick(r, FR_LAST)];
  if (ITALIAN_CITIES.has(city.name) && x < 0.7) return [pick(r, IT_FIRST), pick(r, IT_LAST)];
  if (x < 0.78) return [pick(r, DE_FIRST), pick(r, DE_LAST)];
  return [pick(r, INTL_FIRST), pick(r, INTL_LAST)];
}

function languagesFor(r, city) {
  const langs = new Set();
  if (FRENCH_CITIES.has(city.name)) { langs.add('French'); langs.add('English'); if (r() < 0.5) langs.add('German'); }
  else if (ITALIAN_CITIES.has(city.name)) { langs.add('Italian'); langs.add('English'); if (r() < 0.45) langs.add('German'); }
  else { langs.add('German'); langs.add('English'); if (city.country === 'Switzerland' && r() < 0.4) langs.add('French'); }
  if (r() < 0.2) langs.add(pick(r, ['Spanish', 'Turkish', 'Polish', 'Romanian', 'Hindi']));
  return [...langs];
}

function skillsFor(r, profile) {
  const req = profile.mustHave?.length ? profile.mustHave : ['Communication', 'Problem solving'];
  const des = profile.niceToHave || [];
  const out = new Set();
  req.forEach((s) => { if (r() < 0.78) out.add(s); });
  if (out.size < 2) req.slice(0, 2).forEach((s) => out.add(s));
  des.forEach((s) => { if (r() < 0.35) out.add(s); });
  if (r() < 0.5) out.add(pick(r, ['Agile', 'Teamwork', 'Stakeholder management', 'Mentoring']));
  return [...out];
}

/**
 * @param {object} q
 * @param {'local'|'dach'} q.tier   local = within commute of the office, dach = all of Germany + Switzerland
 * @param {object} q.profile        job profile from step 1
 * @param {string[]} q.titles       job titles to search for
 * @param {object|null} q.origin    office location {name, lat, lon} or null
 * @param {number} q.commuteMin     commute budget in minutes
 * @param {number} q.limit
 * @param {string} q.seed           makes output reproducible per advert
 * @param {string[]} q.employers
 */
async function search({ tier, profile, titles, origin, commuteMin, limit, seed, employers }) {
  const r = prng(`${seed}|${tier}|${titles.join(',')}`);
  let pool;
  if (tier === 'local') {
    if (!origin) return [];
    const near = citiesWithin(origin, commuteMin);
    // Office city is weighted heavily; commuter towns follow.
    pool = near.flatMap((n, i) => Array(i === 0 ? 4 : 1).fill(n));
    if (!pool.length) return [];
  } else {
    // Weighted toward large hubs, still covers all of Germany + Switzerland.
    const hubs = new Set(['Berlin', 'Munich', 'Hamburg', 'Frankfurt', 'Cologne', 'Stuttgart', 'Zurich', 'Basel', 'Geneva', 'Bern']);
    pool = CITIES.flatMap((c) => Array(hubs.has(c.name) ? 3 : 1).fill({ city: c, minutes: origin ? commuteMinutes(origin, c) : null }));
  }
  const firms = employers?.length ? employers : GENERIC_EMPLOYERS;
  const used = new Set();
  const out = [];
  let guard = 0;
  while (out.length < limit && guard++ < limit * 20) {
    const { city, minutes } = pool[Math.floor(r() * pool.length)];
    const [first, last] = namePair(r, city);
    const key = `${first} ${last}`;
    if (used.has(key)) continue;
    used.add(key);
    const company = pick(r, firms);
    const hasEmail = r() < 0.58;
    out.push({
      name: first,
      surname: last,
      linkedin: `https://www.linkedin.com/in/${slug(first)}-${slug(last)}-${Math.floor(r() * 65535).toString(16).padStart(4, '0')}-sample`,
      jobTitle: pick(r, titles),
      company,
      workEmail: hasEmail ? `${slug(first)}.${slug(last)}@${slug(company)}.example` : '',
      country: city.country,
      city: city.name,
      skills: skillsFor(r, profile),
      languages: languagesFor(r, city),
      tier,
      commuteMin: tier === 'local' ? minutes : null,
      distanceFromOfficeMin: minutes,
      source: 'sample',
    });
  }
  return out;
}

module.exports = { name: 'sample', synthetic: true, search };
