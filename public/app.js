(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plain = (s) => String(s || '').replaceAll(' · ', ', ');

  const DEFAULT_STEPS = [
    ['extract', 'Read the job advert'], ['candidates', 'Find matching candidates'], ['titles', 'Find alternative job titles'],
    ['feeders', 'Find where the company recruits from'], ['csv', 'Build the two candidate CSV files'],
    ['skills', 'List required and desirable skills'], ['post', 'Draft the LinkedIn post and banner prompt'],
  ].map(([id, title]) => ({ id, title }));

  const TABS = [
    { id: 'role', label: 'Role', step: 'extract' },
    { id: 'candidates', label: 'Candidates', step: 'candidates' },
    { id: 'titles', label: 'Job titles', step: 'titles' },
    { id: 'feeders', label: 'Recruits from', step: 'feeders' },
    { id: 'skills', label: 'Skills', step: 'skills' },
    { id: 'post', label: 'LinkedIn', step: 'post' },
    { id: 'files', label: 'Files', step: 'csv' },
  ];

  let S;
  function reset() {
    S = { runId: null, steps: DEFAULT_STEPS.map((s) => ({ ...s, status: 'pending' })), R: {}, files: [], warnings: [], tab: 'role', filter: 'all', q: '', es: null, running: false };
  }
  reset();

  // ---------- header badges ----------
  function badges(info) {
    const b = [];
    b.push(info.mode === 'live'
      ? `<span class="badge live">Live: ${esc(info.model || 'Claude')}</span>`
      : '<span class="badge warn">Offline demo: no API key, Claude is not used</span>');
    if (info.synthetic) b.push('<span class="badge warn">Candidate data: synthetic samples</span>');
    $('#badges').innerHTML = b.join('');
  }
  fetch('/api/health').then((r) => r.json()).then(badges).catch(() => {});

  // ---------- rail ----------
  function renderRail() {
    const done = S.steps.filter((s) => s.status === 'done').length;
    const running = S.steps.find((s) => s.status === 'running');
    $('#count').textContent = S.runId ? (done === S.steps.length ? 'All 7 steps done' : `${done} of ${S.steps.length} steps done`) : 'Waiting for a message';
    $('#rail').innerHTML = `<li class="fill" aria-hidden="true" style="height:calc(${done / S.steps.length} * (100% - 28px))"></li>` + S.steps.map((s, i) => `
      <li class="step" data-s="${s.status}">
        <div class="dot" aria-hidden="true"><span>${s.status === 'done' ? '\u2713' : s.status === 'error' ? '!' : i + 1}</span></div>
        <div>
          <h3>${esc(s.title)}</h3>
          ${s.summary ? `<p>${esc(plain(s.summary))}</p>` : s.status === 'running' ? '<p>Working on it</p>' : ''}
          ${s.status === 'error' ? `<p style="color:var(--err)">${esc(s.message)}</p>` : ''}
          ${s.engine ? `<div class="meta"><span class="tag ${s.engine.startsWith('claude') ? 'claude' : ''}">${esc(s.engine)}</span>${s.ms != null ? `<span>${(s.ms / 1000).toFixed(1)} s</span>` : ''}</div>` : ''}
        </div>
      </li>`).join('');
    $('#rail').setAttribute('aria-busy', String(!!running));
    const wb = $('#warnbox');
    wb.hidden = !S.warnings.length;
    $('#warnings').innerHTML = S.warnings.map((w) => `<li>${esc(w)}</li>`).join('');
  }

  // ---------- tabs + panels ----------
  const stepDone = (id) => S.steps.find((s) => s.id === id)?.status === 'done';
  function renderTabs() {
    $('#tabs').innerHTML = TABS.map((t) =>
      `<button class="tab" role="tab" data-tab="${t.id}" aria-selected="${S.tab === t.id}">${t.label}${stepDone(t.step) ? '<span class="ready" title="Ready"></span>' : ''}</button>`).join('');
  }
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) { S.tab = b.dataset.tab; renderTabs(); renderPanel(); }
  });

  const link = (name, label) => `<a class="btn" href="/api/runs/${S.runId}/files/${encodeURIComponent(name)}" download>${esc(label || name)}</a>`;
  const empty = (msg) => `<p class="empty">${msg}</p>`;
  const chips = (a, soft) => `<div class="chips">${(a || []).map((x) => `<span class="chip ${soft ? 'soft' : ''}">${esc(x)}</span>`).join('') || '<span class="empty">None</span>'}</div>`;

  const views = {
    role() {
      const p = S.R.profile;
      if (!p) return empty('<strong>Results appear here as each step finishes.</strong> Start with the message box above: paste a link to any public job advert, or try the sample advert.');
      return `<h3>${esc(p.jobTitle)}</h3>
        <p class="lead">${esc(p.summary)}</p>
        <dl class="facts">
          <dt>Company</dt><dd>${esc(p.company || 'Not named in the advert')} <span class="empty">(never named in the LinkedIn post)</span></dd>
          <dt>Location</dt><dd>${esc([p.location.city, p.location.country].filter(Boolean).join(', ') || 'Not stated')}</dd>
          <dt>Seniority</dt><dd>${esc(p.seniority)}</dd>
          <dt>Work model</dt><dd>${esc(p.location.remote)}</dd>
          <dt>Industry</dt><dd>${esc(p.industry)}</dd>
          <dt>Employment</dt><dd>${esc(p.employmentType)}</dd>
          <dt>Languages</dt><dd>${esc((p.languages || []).join(', ') || 'Not stated')}</dd>
        </dl>
        <h4>Must-have skills</h4>${chips(p.mustHave)}`;
    },
    candidates() {
      const all = S.R.candidates;
      if (!all) return empty('Candidates appear after step 2.');
      const q = S.q.toLowerCase();
      const f = { all: () => true, local: (c) => c.tier === 'local', dach: (c) => c.tier === 'dach', email: (c) => !!c.workEmail, noemail: (c) => !c.workEmail }[S.filter];
      const rows = all.filter(f).filter((c) => !q || `${c.name} ${c.surname} ${c.jobTitle} ${c.company} ${c.city} ${(c.skills || []).join(' ')}`.toLowerCase().includes(q));
      const seg = [['all', 'All'], ['local', `Within ${S.R.commuteMin || 40} min`], ['dach', 'Germany and Switzerland'], ['email', 'With email'], ['noemail', 'Without email']];
      const towns = S.R.towns?.length ? `Towns within reach of ${esc(S.R.origin?.name)}: ${esc(S.R.towns.map((t) => t.name).join(', '))}.` : '';
      const csvs = stepDone('csv') ? `<div class="toolbar">${link('candidates_with_email.csv', `Download with email (${S.R.counts.withEmail})`)}${link('candidates_without_email.csv', `Download without email (${S.R.counts.withoutEmail})`)}</div>` : '';
      return `${S.synthetic ? '<p class="notice">These candidates are synthetic sample profiles generated for the demo. They are not real people. Plug a real data provider into the agent to search real profiles.</p>' : ''}
        ${csvs}
        <p class="lead">${all.length} candidates. ${towns}</p>
        <div class="toolbar">
          <div class="seg" role="group" aria-label="Filter">${seg.map(([k, l]) => `<button data-f="${k}" aria-pressed="${S.filter === k}">${esc(l)}</button>`).join('')}</div>
          <input type="search" id="q" placeholder="Search name, title, skill" value="${esc(S.q)}" aria-label="Search candidates">
        </div>
        <div class="tablewrap"><table>
          <thead><tr><th>Name</th><th>Job title</th><th>Company</th><th>City</th><th>Commute</th><th>Work email</th></tr></thead>
          <tbody>${rows.slice(0, 200).map((c) => `<tr>
            <td>${esc(c.name)} ${esc(c.surname)}</td><td>${esc(c.jobTitle)}${c.matchedOnAlternativeTitle ? ' <span class="tag">alternative title</span>' : ''}</td>
            <td>${esc(c.company)}</td><td>${esc(c.city)}, ${esc(c.country)}</td>
            <td>${c.tier === 'local' ? `<span class="near">${c.commuteMin} min</span>` : 'over limit or wider search'}</td>
            <td class="mail">${esc(c.workEmail || 'none')}</td></tr>`).join('') || '<tr><td colspan="6">No candidates match.</td></tr>'}</tbody>
        </table></div>`;
    },
    titles() {
      const t = S.R.titles;
      if (!t) return empty('Alternative titles appear after step 3.');
      return `<h3>Alternative job titles</h3>
        <p class="lead">Titles the same person might hold today. The agent searched again with these to widen the pool.</p>
        <ul class="plain">${t.alternativeTitles.map((x) => `<li><strong>${esc(x.title)}</strong> <span class="tag">${esc(x.language)}</span>${x.why ? `<small>${esc(x.why)}</small>` : ''}</li>`).join('')}</ul>
        ${t.booleanSearch ? `<h4>Boolean search string</h4><pre class="code">${esc(t.booleanSearch)}</pre><button class="copy" data-copy="${esc(t.booleanSearch)}">Copy search string</button>` : ''}`;
    },
    feeders() {
      const f = S.R.feeders;
      if (!f) return empty('The companies this employer recruits from appear after step 4.');
      return `<h3>Where ${esc(f.companyResearched)} recruits from</h3>
        <p class="lead">${esc(f.method)}</p>
        <div class="tablewrap"><table><thead><tr><th>Company</th><th>Confidence</th><th>Evidence</th></tr></thead>
          <tbody>${f.feederCompanies.map((x) => `<tr><td><strong>${esc(x.company)}</strong></td><td class="conf-${esc(x.confidence)}">${esc(x.confidence)}</td><td>${esc(x.evidence)}</td></tr>`).join('')}</tbody></table></div>
        ${f.caveats ? `<p class="lead" style="margin-top:12px">${esc(f.caveats)}</p>` : ''}`;
    },
    skills() {
      const k = S.R.skills;
      if (!k) return empty('The skills list appears after step 6.');
      const col = (title, list) => `<div><h3>${title}</h3><ul class="plain">${list.map((s) => `<li><strong>${esc(s.skill)}</strong>${s.evidence ? `<small>${esc(s.evidence)}</small>` : ''}</li>`).join('') || '<li class="empty">None found in the advert.</li>'}</ul></div>`;
      return `<div class="cols">${col(`Required (${k.required.length})`, k.required)}${col(`Desirable (${k.desirable.length})`, k.desirable)}</div>
        <p style="margin-top:18px">${link('skills.md', 'Download skills list')}</p>`;
    },
    post() {
      const p = S.R.post;
      if (!p) return empty('The LinkedIn post and banner prompt appear after step 7.');
      return `<h3>LinkedIn post</h3>
        <div class="post">${esc(p.post)}</div>
        <p style="margin:10px 0 0"><button class="copy" data-copy="${esc(p.post)}">Copy post</button>
        <span class="empty" style="margin-left:10px">Client name used: no${p.clientNameRemoved ? ` (removed ${p.clientNameRemoved} mention${p.clientNameRemoved > 1 ? 's' : ''})` : ''}</span></p>
        <h4>Banner image prompt</h4>
        <pre class="code">${esc(p.bannerPrompt)}</pre>
        <button class="copy" data-copy="${esc(p.bannerPrompt)}">Copy prompt</button>
        ${p.bannerAlt ? `<h4>Alt text</h4><p>${esc(p.bannerAlt)}</p>` : ''}`;
    },
    files() {
      if (!S.files.length) return empty('Files appear as the steps create them.');
      const label = { csv: 'Candidate list', doc: 'Document', data: 'Data' };
      return `<h3>Output files</h3><p class="lead">Everything this run produced. The two CSV files and the skills list are the main deliverables.</p>
        <div class="tablewrap"><table><thead><tr><th>File</th><th>Type</th><th>Size</th><th></th></tr></thead>
        <tbody>${S.files.map((f) => `<tr><td>${esc(f.name)}</td><td>${label[f.kind] || ''}</td><td>${(f.size / 1024).toFixed(1)} KB</td><td>${link(f.name, 'Download')}</td></tr>`).join('')}</tbody></table></div>`;
    },
  };

  function renderPanel() {
    $('#panel').innerHTML = views[S.tab]();
    const q = $('#q');
    if (q) q.addEventListener('input', () => { S.q = q.value; const pos = q.selectionStart; renderPanel(); const n = $('#q'); n.focus(); n.setSelectionRange(pos, pos); });
  }
  $('#panel').addEventListener('click', (e) => {
    const f = e.target.closest('[data-f]');
    if (f) { S.filter = f.dataset.f; renderPanel(); return; }
    const c = e.target.closest('[data-copy]');
    if (c) {
      const text = c.dataset.copy;
      (navigator.clipboard?.writeText(text) || Promise.reject()).catch(() => {
        const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
      }).finally(() => { const old = c.textContent; c.textContent = 'Copied'; setTimeout(() => (c.textContent = old), 1500); });
    }
  });

  function renderAll() { renderRail(); renderTabs(); renderPanel(); }

  // ---------- events from the agent ----------
  function merge(d) {
    if (!d) return;
    if (d.profile) S.R.profile = d.profile;
    if (d.candidates) S.R.candidates = d.candidates;
    if (d.origin !== undefined) S.R.origin = d.origin;
    if (d.towns) S.R.towns = d.towns;
    if (d.commuteMin) S.R.commuteMin = d.commuteMin;
    if (d.titles) S.R.titles = d.titles;
    if (d.feeders) S.R.feeders = d.feeders;
    if (d.skills) S.R.skills = d.skills;
    if (d.post) S.R.post = d.post;
    if (d.counts) S.R.counts = d.counts;
  }

  function onEvent(ev) {
    if (ev.type === 'start') {
      S.steps = ev.steps.map((s) => ({ ...s, status: 'pending' }));
      S.synthetic = ev.synthetic;
      badges({ mode: ev.mode, model: ev.model, synthetic: ev.synthetic });
    } else if (ev.type === 'step') {
      const s = S.steps.find((x) => x.id === ev.id);
      Object.assign(s, { status: ev.status, summary: ev.summary ?? s.summary, engine: ev.engine ?? s.engine, ms: ev.ms ?? s.ms, message: ev.message });
      if (ev.status === 'done') { merge(ev.data); if (ev.files) S.files = ev.files; }
    } else if (ev.type === 'warning') {
      if (!S.warnings.includes(ev.message)) S.warnings.push(ev.message);
    } else if (ev.type === 'fatal') {
      const b = $('#fatal'); b.hidden = false; b.textContent = ev.message;
    } else if (ev.type === 'complete') {
      S.files = ev.files; S.warnings = ev.warnings;
    } else if (ev.type === 'end') {
      S.running = false; S.es?.close(); $('#run').disabled = false; $('#run').textContent = 'Run agent';
    }
    renderAll();
  }

  // ---------- start a run ----------
  $('#sample').addEventListener('click', () => {
    $('#msg').value = `New role: ${location.origin}/samples/advert-senior-backend.html`;
    grow();
    $('#msg').focus();
  });

  const msgBox = $('#msg');
  const grow = () => { msgBox.style.height = 'auto'; msgBox.style.height = Math.min(msgBox.scrollHeight, 220) + 'px'; };
  msgBox.addEventListener('input', grow);
  msgBox.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#cmd').requestSubmit(); } });

  $('#cmd').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (S.running) return;
    const message = $('#msg').value.trim();
    if (!message) return;
    S.es?.close();
    reset();
    $('#fatal').hidden = true;
    S.running = true;
    $('#run').disabled = true; $('#run').textContent = 'Running';
    renderAll();
    try {
      const r = await fetch('/api/runs', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, options: { commuteMin: +$('#commute').value, poolSize: +$('#pool').value } }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'The agent could not start.');
      S.runId = j.id;
      S.es = new EventSource(`/api/runs/${j.id}/events`);
      S.es.onmessage = (m) => onEvent(JSON.parse(m.data));
      S.es.onerror = () => { if (S.running) { /* the browser retries automatically; events are replayed */ } };
      renderAll();
    } catch (err) {
      S.running = false; $('#run').disabled = false; $('#run').textContent = 'Run agent';
      const b = $('#fatal'); b.hidden = false; b.textContent = err.message;
    }
  });

  renderAll();
})();
