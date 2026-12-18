// CSV helpers. Column names/order are fixed by the brief.
const COLUMNS = [
  'name', 'surname', 'LinkedIn URL', 'job title', 'company',
  'work email', 'country', 'city', 'skills', 'languages',
];

function esc(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function rowOf(c) {
  return [
    c.name, c.surname, c.linkedin, c.jobTitle, c.company,
    c.workEmail, c.country, c.city,
    (c.skills || []).join('; '),
    (c.languages || []).join('; '),
  ].map(esc).join(',');
}

// UTF-8 BOM so Excel opens umlauts correctly.
function toCsv(candidates) {
  return '\uFEFF' + [COLUMNS.join(','), ...candidates.map(rowOf)].join('\r\n') + '\r\n';
}

module.exports = { COLUMNS, toCsv };
