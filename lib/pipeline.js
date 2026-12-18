// The agent: one message in, seven steps run automatically, results out.
const fs = require('node:fs');
const path = require('node:path');
const { hasLLM, askJSON, MODEL } = require('./llm');
const { readAdvert } = require('./advert');
const { findCity, geocode, citiesWithin } = require('./geo');
const { toCsv, COLUMNS } = require('./csv');
const { getProvider } = require('../providers');
const off = require('./offline');

const STEPS = [
  { id: 'extract', title: 'Read the job advert' },
  { id: 'candidates', title: 'Find matching candidates' },
  { id: 'titles', title: 'Find alternative job titles' },
  { id: 'feeders', title: 'Find where the company recruits from' },
  { id: 'csv', title: 'Build the two candidate CSV files' },
  { id: 'skills', title: 'List required and desirable skills' },
  { id: 'post', title: 'Draft the LinkedIn post and banner prompt' },
];

const arr = (x) => (Array.isArray(x) ? x.filter(Boolean).map(String) : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- anonymisation: the LinkedIn post and banner prompt must never name the client ----
function scrub(text, company) {
  if (!company) return { text, count: 0 };
  const bare = company.replace(/\b(GmbH|AG|SE|KG|Inc\.?|Ltd\.?|Corp\.?|SA|Co\.?|& Co)\b/gi, '').replace(/[,.\s]+$/, '').trim();
  const names = [...new Set([company, bare])].filter((n) => n.length > 2).sort((a, b) => b.length - a.length);
  let count = 0, out = text;
  for (const n of names) {
    out = out.replace(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), () => { count++; return 'our client'; });
  }
  return { text: out, count };
}

function parseInput(message) {
  const msg = String(message || '').trim();
  const url = (msg.match(/https?:\/\/[^\s<>"')]+/i) || [])[0] || null;
  const body = msg.replace(/^\s*new role\s*:?\s*/i, '').trim();
  const withoutUrl = body.replace(/https?:\/\/\S+/gi, '').trim();
  // Long text = the advert itself was pasted (it may still contain links); a short message with a link = fetch the link.
  if (withoutUrl.length > 400) return { url: null, pasted: body };
  return { url, pasted: !url && body.length > 200 ? body : null };
}

async function runPipeline(run, message, options = {}) {
  const emit = (ev) => run.emit(ev);
  const warn = (w) => { run.warnings.push(w); emit({ type: 'warning', message: w }); };
  const live = hasLLM();
  const offlineDelay = live ? 0 : Number(process.env.STEP_DELAY_MS ?? 300);
  const provider = getProvider();
  const commuteMin = Math.min(120, Math.max(10, Number(options.commuteMin) || 40));
  const poolSize = Math.min(150, Math.max(8, Number(options.poolSize) || 24));
  const R = run.results; // accumulating results object

  const writeFile = (name, content, kind) => {
    fs.writeFileSync(path.join(run.dir, name), content);
    const size = Buffer.byteLength(content);
    const existing = run.files.find((f) => f.name === name);
    if (existing) existing.size = size; else run.files.push({ name, size, kind });
    return { name, size, kind };
  };

  // Runs Claude when a key is configured, otherwise (or on failure) the offline fallback.
  async function withClaude(stepEngine, claudeFn, offlineFn) {
    if (live) {
      try { const r = await claudeFn(); stepEngine.engine = r.usedSearch ? 'claude + web search' : 'claude'; return r.value; }
      catch (e) { warn(`${stepEngine.label}: Claude call failed (${e.message}). Used the offline fallback instead.`); }
    }
    stepEngine.engine = live ? 'offline fallback' : 'offline';
    return offlineFn();
  }

  emit({ type: 'start', mode: live ? 'live' : 'offline', model: live ? MODEL() : null, provider: provider.name, synthetic: provider.synthetic, steps: STEPS });

  const input = parseInput(message);
  if (!input.url && !input.pasted) {
    throw new Error('Send a message like “New role: https://…” with a link to a public job advert (or paste the full advert text).');
  }

  for (let i = 0; i < STEPS.length; i++) {
    const step = STEPS[i];
    const t0 = Date.now();
    const se = { engine: 'offline', label: step.title };
    emit({ type: 'step', id: step.id, status: 'running' });
    if (offlineDelay) await sleep(offlineDelay);
    let summary = '', data = {};

    try {
      switch (step.id) {
        // 1 ------------------------------------------------------------------------------------
        case 'extract': {
          let advert;
          if (input.url) {
            const fetchViaClaude = async () => {
              const { text } = await require('./llm').ask({ task: 'advert_fetch', webSearch: true, maxTokens: 4000,
                system: 'Retrieve the full text of the public job advert at the URL and return it verbatim as plain text. If you cannot read the page, reply with exactly: UNREADABLE',
                user: input.url });
              return text.trim() === 'UNREADABLE' ? '' : text;
            };
            const host = (() => { try { return new URL(input.url).hostname; } catch { return 'That site'; } })();
            const PASTE = 'Copy the advert text from the page and paste it after “New role:” instead of the link.';
            try {
              advert = await readAdvert(input.url);
            } catch (e) {
              if (/not a public website|Only http/.test(e.message)) throw e;
              advert = { text: '', jsonld: null, title: null, source: input.url, failure: e.message };
            }
            // Page blocked, empty, or built with JavaScript: in live mode let Claude try to read it via web search.
            if (advert.text.length < 300 && live) {
              try {
                const text = await fetchViaClaude();
                if (text.length > advert.text.length) { advert = { ...advert, text }; warn(`${host} would not serve the page to the agent directly, so Claude read it through web search.`); }
              } catch { /* fall through to the error below */ }
            }
            if (advert.text.length < 150) {
              const why = advert.failure ? `${advert.failure}, so the site is refusing automated readers.` : 'The page returned almost no readable text (it may need a login or be built with JavaScript).';
              throw new Error(`The agent could not read this advert. ${why} ${PASTE}`);
            }
          } else {
            advert = { text: input.pasted, jsonld: null, title: null, source: 'pasted text' };
          }
          R.advertText = advert.text;
          const profile = await withClaude(se, async () => {
            const { json, usedSearch } = await askJSON({
              task: 'job_extract', maxTokens: 2500,
              system: 'You are a recruitment researcher. Extract structured data from the job advert. Never invent facts that are not in the advert, except peer_companies.',
              user: `JOB ADVERT:\n"""\n${advert.text.slice(0, 14000)}\n"""\n\nReturn JSON:\n{"job_title":string,"company":string|null (null if the advert is anonymous),"location":{"city":string|null,"country":string|null,"remote_policy":"onsite|hybrid|remote|unknown"},"seniority":"Intern|Junior|Mid|Senior|Lead|Principal|Manager|Director|Executive","must_have_skills":string[],"nice_to_have_skills":string[],"languages":string[],"industry":string,"employment_type":string,"summary":string (max 40 words),"peer_companies":string[] (8 real employers in Germany/Switzerland that compete for this kind of talent)}`,
            });
            return { value: {
              jobTitle: String(json.job_title || '').trim() || 'Untitled role',
              company: json.company ? String(json.company) : null,
              location: { city: json.location?.city || null, country: json.location?.country || null, remote: json.location?.remote_policy || 'unknown' },
              seniority: json.seniority || 'Mid',
              mustHave: arr(json.must_have_skills), niceToHave: arr(json.nice_to_have_skills), languages: arr(json.languages),
              industry: json.industry || 'General', employmentType: json.employment_type || 'Full-time', summary: json.summary || '',
              peerCompanies: arr(json.peer_companies),
            }, usedSearch };
          }, () => off.extractJobOffline(advert));
          profile.sourceUrl = input.url || null;
          R.profile = profile;
          writeFile('job_profile.json', JSON.stringify(profile, null, 2), 'data');
          summary = `${profile.jobTitle} · ${profile.seniority} · ${[profile.location.city, profile.location.country].filter(Boolean).join(', ') || 'location not stated'} · ${profile.mustHave.length} must-have skills`;
          data = { profile };
          break;
        }
        // 2 ------------------------------------------------------------------------------------
        case 'candidates': {
          const p = R.profile;
          let origin = p.location.city ? findCity(p.location.city) : null;
          if (!origin && p.location.city) origin = await geocode(`${p.location.city} ${p.location.country || ''}`);
          R.origin = origin ? { name: origin.name, country: origin.country, lat: origin.lat, lon: origin.lon } : null;
          const towns = origin ? citiesWithin(origin, commuteMin) : [];
          const seed = `${p.company || ''}|${p.jobTitle}`;
          const employers = p.peerCompanies;
          R.search = { seed, employers };
          const local = await provider.search({ tier: 'local', profile: p, titles: [p.jobTitle], origin, commuteMin, limit: Math.round(poolSize / 3), seed, employers });
          const wide = await provider.search({ tier: 'dach', profile: p, titles: [p.jobTitle], origin, commuteMin, limit: poolSize - local.length, seed, employers });
          R.candidates = [...local, ...wide];
          summary = origin
            ? `${local.length} within ${commuteMin} min of ${origin.name} (${towns.length} towns in reach), ${wide.length} more across Germany and Switzerland`
            : `Office location not found, so no commute search. ${wide.length} candidates across Germany and Switzerland`;
          if (!origin) warn('The office location could not be placed on the map, so the 40-minute commute search was skipped.');
          se.engine = provider.synthetic ? 'sample data' : provider.name;
          data = { candidates: R.candidates, origin: R.origin, towns: towns.map((t) => ({ name: t.city.name, minutes: t.minutes })), commuteMin };
          break;
        }
        // 3 ------------------------------------------------------------------------------------
        case 'titles': {
          const p = R.profile;
          const res = await withClaude(se, async () => {
            const { json, usedSearch } = await askJSON({
              task: 'alt_titles', maxTokens: 2000,
              system: 'You are a technical recruiter who knows how the same job is titled in English, German and French-speaking markets.',
              user: `Job title: ${p.jobTitle}\nSeniority: ${p.seniority}\nIndustry: ${p.industry}\nKey skills: ${p.mustHave.join(', ')}\nMarket: Germany and Switzerland.\n\nGive 10 to 12 alternative job titles a suitable candidate might currently hold (include German-language titles and seniority variants), plus one boolean search string.\nReturn JSON: {"alternative_titles":[{"title":string,"language":"en|de|fr","why":string}],"boolean_search":string}`,
            });
            return { value: { alternativeTitles: (json.alternative_titles || []).filter((t) => t?.title).map((t) => ({ title: String(t.title), language: t.language || 'en', why: t.why || '' })), booleanSearch: json.boolean_search || '' }, usedSearch };
          }, () => off.altTitlesOffline(p));
          R.titles = res;
          writeFile('alternative_titles.json', JSON.stringify(res, null, 2), 'data');
          // Widening pass: search again using the alternative titles.
          const altTitles = res.alternativeTitles.map((t) => t.title);
          const extra = altTitles.length
            ? await provider.search({ tier: 'dach', profile: p, titles: altTitles, origin: R.origin, commuteMin, limit: Math.max(4, Math.round(poolSize / 3)), seed: R.search.seed + '|alt', employers: R.search.employers })
            : [];
          const seen = new Set(R.candidates.map((c) => c.linkedin));
          const added = extra.filter((c) => !seen.has(c.linkedin)).map((c) => ({ ...c, matchedOnAlternativeTitle: true }));
          R.candidates = [...R.candidates, ...added];
          summary = `${res.alternativeTitles.length} alternative titles · widened search added ${added.length} candidates`;
          data = { titles: res, candidates: R.candidates };
          break;
        }
        // 4 ------------------------------------------------------------------------------------
        case 'feeders': {
          const p = R.profile;
          const res = await withClaude(se, async () => {
            const { json, usedSearch } = await askJSON({
              task: 'feeder_companies', webSearch: true, maxTokens: 3500,
              system: 'You are a recruitment researcher. Use public sources only (company team pages, press, conference bios, public LinkedIn snippets, interviews). Never invent evidence. If you cannot verify something, say so and lower the confidence.',
              user: `Company: ${p.company || '(the advert is anonymous)'}\nRole family: ${p.jobTitle}\nIndustry: ${p.industry}\nLocation: ${[p.location.city, p.location.country].filter(Boolean).join(', ')}\nPeer companies: ${p.peerCompanies.join(', ')}\n\nFind which companies this company's current employees (ideally in similar roles) previously worked at, i.e. where it has recruited from. If the company is anonymous or little is public, return the most likely feeder companies among its peers with confidence "low" and say so.\nReturn JSON: {"company_researched":string,"feeder_companies":[{"company":string,"evidence":string,"confidence":"high|medium|low","approx_share":string}],"method":string,"caveats":string}\nGive 6 to 10 companies, strongest first.`,
            });
            return { value: { companyResearched: json.company_researched || p.company || 'Confidential client', feederCompanies: (json.feeder_companies || []).filter((f) => f?.company).map((f) => ({ company: String(f.company), evidence: f.evidence || '', confidence: f.confidence || 'low', approxShare: f.approx_share || '' })), method: json.method || '', caveats: json.caveats || '' }, usedSearch };
          }, () => off.feedersOffline(p));
          R.feeders = res;
          writeFile('feeder_companies.json', JSON.stringify(res, null, 2), 'data');
          summary = `${res.feederCompanies.length} feeder companies${se.engine === 'offline' ? ' (offline estimate)' : ''}`;
          data = { feeders: res };
          break;
        }
        // 5 ------------------------------------------------------------------------------------
        case 'csv': {
          const rank = (c) => (c.tier === 'local' ? 0 : 1);
          const sorted = [...R.candidates].sort((a, b) => rank(a) - rank(b));
          const withMail = sorted.filter((c) => c.workEmail);
          const without = sorted.filter((c) => !c.workEmail);
          const f1 = writeFile('candidates_with_email.csv', toCsv(withMail), 'csv');
          const f2 = writeFile('candidates_without_email.csv', toCsv(without), 'csv');
          R.candidates = sorted;
          se.engine = 'built-in';
          R.counts = { total: sorted.length, withEmail: withMail.length, withoutEmail: without.length, local: sorted.filter((c) => c.tier === 'local').length };
          summary = `${withMail.length} with work email · ${without.length} without · columns: ${COLUMNS.length}`;
          data = { candidates: sorted, files: [f1, f2], counts: R.counts, columns: COLUMNS };
          break;
        }
        // 6 ------------------------------------------------------------------------------------
        case 'skills': {
          const p = R.profile;
          const res = await withClaude(se, async () => {
            const { json, usedSearch } = await askJSON({
              task: 'skills', maxTokens: 2500,
              system: 'You are a recruitment researcher. Classify skills strictly from what the advert says.',
              user: `JOB ADVERT:\n"""\n${R.advertText.slice(0, 14000)}\n"""\n\nList the REQUIRED skills (must-haves, hard requirements, years of experience, qualifications, languages) and DESIRABLE skills (nice-to-have, bonus, preferred). Use short skill names. Do not add skills the advert does not mention.\nReturn JSON: {"required":[{"skill":string,"evidence":string (short paraphrase)}],"desirable":[{"skill":string,"evidence":string}]}`,
            });
            const norm = (l) => (l || []).filter((x) => x?.skill).map((x) => ({ skill: String(x.skill), evidence: x.evidence || '' }));
            return { value: { required: norm(json.required), desirable: norm(json.desirable) }, usedSearch };
          }, () => off.skillsOffline(p));
          R.skills = res;
          const md = [
            `# Skills for: ${p.jobTitle}`, '',
            `Source: ${input.url || 'pasted advert text'}`, '',
            '## Required', '', ...(res.required.length ? res.required.map((s) => `- **${s.skill}**${s.evidence ? ` — ${s.evidence}` : ''}`) : ['_None found._']), '',
            '## Desirable', '', ...(res.desirable.length ? res.desirable.map((s) => `- **${s.skill}**${s.evidence ? ` — ${s.evidence}` : ''}`) : ['_None found._']), '',
          ].join('\n');
          writeFile('skills.md', md, 'doc');
          summary = `${res.required.length} required · ${res.desirable.length} desirable`;
          data = { skills: res };
          break;
        }
        // 7 ------------------------------------------------------------------------------------
        case 'post': {
          const p = R.profile;
          const res = await withClaude(se, async () => {
            const { json, usedSearch } = await askJSON({
              task: 'linkedin_post', maxTokens: 2000,
              system: 'You are a recruitment marketer writing for LinkedIn. The client must stay anonymous: NEVER name the client company, its products, or anything that identifies it. Describe it generically (e.g. "a fast-growing software company in Frankfurt").',
              user: `Role: ${p.jobTitle} (${p.seniority})\nIndustry: ${p.industry}\nLocation: ${[p.location.city, p.location.country].filter(Boolean).join(', ')}\nWork model: ${p.location.remote}\nMust-have skills: ${p.mustHave.join(', ')}\nNice-to-have: ${p.niceToHave.join(', ')}\nAdvert summary: ${p.summary}\n\nWrite (1) a LinkedIn post: strong first line, 90-150 words, short paragraphs, 3-5 bullet points of what the person brings, a clear call to action to message or comment, 4-6 hashtags at the end. (2) A text-to-image prompt for a wide LinkedIn banner (1584x396), with no logos, no readable text and no faces. (3) short alt text for the banner.\nReturn JSON: {"post":string,"hashtags":string[],"banner_prompt":string,"banner_alt_text":string}`,
            });
            return { value: { post: String(json.post || ''), hashtags: arr(json.hashtags), bannerPrompt: String(json.banner_prompt || ''), bannerAlt: String(json.banner_alt_text || '') }, usedSearch };
          }, () => off.postOffline(p));
          // Safety net: remove the client name even if the model slipped.
          const a = scrub(res.post, p.company), b = scrub(res.bannerPrompt, p.company);
          res.post = a.text; res.bannerPrompt = b.text;
          res.anonymised = true; res.clientNameRemoved = a.count + b.count;
          if (res.clientNameRemoved) warn(`The draft mentioned the client ${res.clientNameRemoved} time(s); the name was replaced with “our client”.`);
          R.post = res;
          writeFile('linkedin_post.md', `${res.post}\n`, 'doc');
          writeFile('banner_prompt.txt', `${res.bannerPrompt}\n\nAlt text: ${res.bannerAlt}\n`, 'doc');
          summary = `Post (${res.post.split(/\s+/).length} words) + banner prompt · client name not used`;
          data = { post: res };
          break;
        }
      }
    } catch (e) {
      emit({ type: 'step', id: step.id, status: 'error', message: e.message, ms: Date.now() - t0 });
      throw e;
    }
    emit({ type: 'step', id: step.id, status: 'done', summary, engine: se.engine, ms: Date.now() - t0, data, files: run.files });
  }

  // Final report + machine-readable results.
  const report = buildReport(run, input);
  writeFile('run_report.md', report, 'doc');
  const { advertText, search, ...publicResults } = R;
  writeFile('results.json', JSON.stringify(publicResults, null, 2), 'data');
  emit({ type: 'complete', results: publicResults, files: run.files, warnings: run.warnings, mode: live ? 'live' : 'offline' });
}

function buildReport(run, input) {
  const R = run.results;
  const p = R.profile;
  return [
    `# Vacancy setup report`, '',
    `- Source: ${input.url || 'pasted text'}`,
    `- Mode: ${hasLLM() ? `live (${MODEL()})` : 'offline fallback'}`,
    `- Candidate data: ${getProvider().synthetic ? 'SYNTHETIC sample data, not real people' : getProvider().name}`, '',
    `## 1. Role`, `${p.jobTitle} · ${p.seniority} · ${[p.location.city, p.location.country].filter(Boolean).join(', ')}`, '',
    `## 2. Candidates`, `${R.counts.total} total, ${R.counts.local} within commute range of the office.`, '',
    `## 3. Alternative titles`, ...R.titles.alternativeTitles.map((t) => `- ${t.title}`), '', `Boolean: ${R.titles.booleanSearch}`, '',
    `## 4. Feeder companies`, ...R.feeders.feederCompanies.map((f) => `- ${f.company} (${f.confidence}) ${f.evidence}`), '', R.feeders.caveats ? `Caveats: ${R.feeders.caveats}` : '', '',
    `## 5. Files`, ...run.files.map((f) => `- ${f.name}`), '',
    `## 6. Skills`, `Required: ${R.skills.required.map((s) => s.skill).join(', ')}`, `Desirable: ${R.skills.desirable.map((s) => s.skill).join(', ')}`, '',
    `## 7. LinkedIn post`, '', R.post.post, '', `Banner prompt: ${R.post.bannerPrompt}`, '',
    run.warnings.length ? `## Warnings\n${run.warnings.map((w) => `- ${w}`).join('\n')}\n` : '',
  ].join('\n');
}

module.exports = { runPipeline, STEPS, scrub, parseInput };
