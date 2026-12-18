// Deterministic fallbacks used when no ANTHROPIC_API_KEY is configured (or a Claude call fails).
// They are intentionally simple: good enough to prove the pipeline end to end, not a replacement for Claude.
const { findCityInText, findCity } = require('./geo');

const SKILL_TERMS = [
  'JavaScript', 'TypeScript', 'Node.js', 'React', 'Angular', 'Vue', 'Python', 'Java', 'Kotlin', 'Go', 'Rust', 'C#', '.NET', 'C++', 'PHP', 'Ruby',
  'SQL', 'PostgreSQL', 'MySQL', 'MongoDB', 'Redis', 'Kafka', 'RabbitMQ', 'Elasticsearch', 'GraphQL', 'REST APIs', 'Microservices',
  'AWS', 'Azure', 'GCP', 'Docker', 'Kubernetes', 'Terraform', 'CI/CD', 'Git', 'Linux', 'Spark', 'Airflow', 'dbt', 'Snowflake', 'Tableau', 'Power BI',
  'Machine Learning', 'Data Analysis', 'Data Engineering', 'Statistics', 'Excel', 'SAP', 'Salesforce', 'HubSpot', 'Jira', 'Scrum', 'Agile',
  'Project Management', 'Stakeholder Management', 'Product Management', 'Roadmapping', 'UX Design', 'Figma', 'Accounting', 'IFRS', 'HGB', 'Controlling',
  'Budgeting', 'Financial Reporting', 'Audit', 'Tax', 'Payroll', 'Recruiting', 'Sales', 'B2B Sales', 'Account Management', 'Negotiation',
  'Marketing', 'SEO', 'Content Marketing', 'Supply Chain', 'Procurement', 'Quality Management', 'ISO 9001', 'Lean', 'Six Sigma',
  'CAD', 'PLC', 'Embedded Systems', 'Testing', 'Test Automation', 'Security', 'DevOps', 'Leadership', 'Mentoring', 'Customer Success',
];

const NICE_HEADER = /(nice[- ]to[- ]have|nice to haves|bonus|preferred|a plus|desirable|wünschenswert|von vorteil|would be a plus|plus points|beneficial)/i;
const SENIORITY = [
  [/\b(intern|praktikum|working student|werkstudent)\b/i, 'Intern'], [/\b(junior|graduate|entry[- ]level|berufseinsteiger)\b/i, 'Junior'],
  [/\b(head of|director|vp|vice president|leiter)\b/i, 'Director'], [/\b(principal|staff|architect)\b/i, 'Principal'],
  [/\b(lead|team lead|tech lead)\b/i, 'Lead'], [/\b(senior|sr\.?)\b/i, 'Senior'], [/\bmanager\b/i, 'Manager'],
];

const DE_PEERS = ['SAP', 'Siemens', 'Bosch', 'Zalando', 'Delivery Hero', 'Celonis', 'Personio', 'Deutsche Telekom'];
const CH_PEERS = ['Swisscom', 'UBS', 'ABB', 'Roche', 'Zühlke', 'Sonova', 'Google Zurich', 'Swiss Re'];

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unique = (a) => [...new Set(a)];

function cleanTitle(t) {
  return (t || '').split(/\s[-|–—@]\s|\sat\s|\sbei\s/i)[0].replace(/\s*\(m\/w\/d\)|\s*\(f\/m\/d\)|\s*\(m\/f\/d\)/gi, '').trim();
}

function skillsIn(text) {
  const niceAt = text.search(NICE_HEADER);
  const must = [], nice = [];
  for (const s of SKILL_TERMS) {
    const m = new RegExp(`(^|[^A-Za-z0-9+#.])${escRe(s)}($|[^A-Za-z0-9+#])`, 'i').exec(text);
    if (!m) continue;
    (niceAt >= 0 && m.index > niceAt ? nice : must).push(s);
  }
  return { must, nice };
}

function extractJobOffline(advert) {
  const text = advert.text;
  const jp = advert.jsonld || {};
  const title = cleanTitle(jp.title || advert.title) || 'Untitled role';
  const company = jp.hiringOrganization?.name ||
    (/([A-Z][A-Za-z0-9&.\- ]{1,40}\s(?:GmbH|AG|SE|Ltd|Inc|KG|SA|Corp))/.exec(text) || [])[1] || null;
  const jpCity = jp.jobLocation?.address?.addressLocality || (Array.isArray(jp.jobLocation) && jp.jobLocation[0]?.address?.addressLocality);
  const cityObj = (jpCity && findCity(jpCity)) || findCityInText(text);
  const country = cityObj?.country || jp.jobLocation?.address?.addressCountry || null;
  const seniority = (SENIORITY.find(([re]) => re.test(title) || re.test(text.slice(0, 600))) || [null, 'Mid'])[1];
  const { must, nice } = skillsIn(text);
  const languages = [];
  if (/german|deutsch/i.test(text)) languages.push('German');
  if (/english|englisch/i.test(text)) languages.push('English');
  if (/french|französisch|français/i.test(text)) languages.push('French');
  if (/italian|italienisch/i.test(text)) languages.push('Italian');
  const remote = /\bfully remote\b/i.test(text) ? 'remote' : /hybrid|home ?office/i.test(text) ? 'hybrid' : 'unknown';
  const peers = (country === 'Switzerland' ? CH_PEERS : DE_PEERS).filter((p) => p !== company);
  return {
    jobTitle: title,
    company,
    location: { city: cityObj?.name || jpCity || null, country, remote },
    seniority,
    mustHave: must,
    niceToHave: nice,
    languages,
    industry: /bank|insurance|finance/i.test(text) ? 'Financial services' : /software|saas|cloud|data|platform/i.test(text) ? 'Software / IT' : 'General',
    employmentType: jp.employmentType ? String(jp.employmentType).replace(/_/g, '-').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : (/part[- ]time|teilzeit/i.test(text) ? 'Part-time' : 'Full-time'),
    summary: ((text.split('\n').find((l) => l.trim().length > 80) || text).replace(/\s+/g, ' ').trim()).slice(0, 240),
    peerCompanies: peers,
  };
}

const DE_TITLE_MAP = [
  [/engineer/i, ['Software Developer', 'Softwareentwickler', 'Software Engineer', 'Application Developer']],
  [/developer/i, ['Software Engineer', 'Softwareentwickler', 'Programmer']],
  [/data scientist/i, ['Machine Learning Engineer', 'Data Analyst', 'Applied Scientist']],
  [/analyst/i, ['Business Analyst', 'Data Analyst', 'Reporting Specialist']],
  [/manager/i, ['Team Lead', 'Leiter', 'Head of', 'Program Manager']],
  [/accountant|buchhalt/i, ['Financial Accountant', 'Buchhalter', 'Finance Specialist']],
  [/designer/i, ['Product Designer', 'UX Designer', 'UI/UX Designer']],
  [/sales|account executive/i, ['Account Executive', 'Business Development Manager', 'Vertriebsmitarbeiter']],
];

function altTitlesOffline(profile) {
  const base = profile.jobTitle;
  const core = base.replace(/\b(senior|junior|lead|principal|staff|sr\.?)\b\s*/gi, '').trim();
  const out = [];
  for (const [re, alts] of DE_TITLE_MAP) if (re.test(base)) alts.forEach((a) => out.push(a));
  ['Senior', 'Lead', 'Principal'].forEach((p) => out.push(`${p} ${core}`));
  out.push(`${core} Specialist`, `${core} Consultant`);
  const titles = unique(out).filter((t) => t.toLowerCase() !== base.toLowerCase()).slice(0, 10)
    .map((title) => ({ title, language: /entwickler|leiter|buchhalter|vertrieb/i.test(title) ? 'de' : 'en', why: 'Common market equivalent / seniority variant (offline suggestion)' }));
  const boolean = `("${base}" OR ${titles.slice(0, 6).map((t) => `"${t.title}"`).join(' OR ')})` +
    (profile.mustHave.length ? ` AND (${profile.mustHave.slice(0, 4).map((s) => `"${s}"`).join(' OR ')})` : '');
  return { alternativeTitles: titles, booleanSearch: boolean };
}

function feedersOffline(profile) {
  return {
    companyResearched: profile.company || 'Confidential client',
    feederCompanies: profile.peerCompanies.slice(0, 8).map((c) => ({
      company: c, evidence: 'Peer company in the same sector and region (offline estimate, not verified)', confidence: 'low', approxShare: 'unknown',
    })),
    method: 'Offline mode: no web research was run. Peers were taken from a built-in sector list.',
    caveats: 'Set ANTHROPIC_API_KEY to research where this company\u2019s current staff actually came from.',
  };
}

function skillsOffline(profile) {
  return {
    required: profile.mustHave.map((s) => ({ skill: s, evidence: 'Found in requirements section of the advert' })),
    desirable: profile.niceToHave.map((s) => ({ skill: s, evidence: 'Found in nice-to-have section of the advert' })),
  };
}

function postOffline(profile) {
  const where = [profile.location.city, profile.location.country].filter(Boolean).join(', ') || 'Germany / Switzerland';
  const top = profile.mustHave.slice(0, 5);
  const tags = unique(['hiring', 'jobopening', ...profile.jobTitle.toLowerCase().split(/\W+/).filter((w) => w.length > 3), ...(profile.location.city ? [profile.location.city.toLowerCase().replace(/\W/g, '')] : [])]).slice(0, 6);
  const post = [
    `We're hiring: ${profile.jobTitle} \u2014 ${where}`,
    '',
    `One of our clients, a growing company in ${profile.industry}, is looking for ${/^[aeiou]/i.test(profile.jobTitle) ? 'an' : 'a'} ${profile.jobTitle} to join its team${profile.location.remote === 'hybrid' ? ' (hybrid)' : ''}.`,
    '',
    top.length ? 'What you bring:' : '',
    ...top.map((s) => `\u2022 ${s}`),
    '',
    'Interested, or know someone who would be a great fit? Send me a message or comment below and I\u2019ll share the details.',
    '',
    tags.map((t) => `#${t}`).join(' '),
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  const banner = `Wide LinkedIn banner, 1584\u00d7396 px, clean modern recruitment design for a "${profile.jobTitle}" vacancy in ${where}. Soft abstract city skyline or workspace silhouette, calm blue and white palette with one warm accent, generous empty space on the left for text overlay, no logos, no readable text, no people\u2019s faces.`;
  return { post, hashtags: tags, bannerPrompt: banner, bannerAlt: `Banner for a ${profile.jobTitle} vacancy in ${where}` };
}

module.exports = { extractJobOffline, altTitlesOffline, feedersOffline, skillsOffline, postOffline };
