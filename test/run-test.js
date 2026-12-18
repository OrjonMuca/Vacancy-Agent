// End-to-end test: runs the whole pipeline twice (offline, then live path against a mock Claude API).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function scenario(name, port, env) {
  const out = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'va-'));
  const srv = spawn('node', ['server.js'], { cwd: root, env: { ...process.env, PORT: port, OUTPUT_DIR: out, STEP_DELAY_MS: '0', ...env }, stdio: 'ignore' });
  try {
    const base = `http://localhost:${port}`;
    for (let i = 0; i < 40; i++) { try { await fetch(base + '/api/health'); break; } catch { await wait(100); } }
    const r = await fetch(base + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: `New role: ${base}/samples/advert-senior-backend.html` }) });
    const { id } = await r.json();
    let events = [];
    for (let i = 0; i < 100; i++) {
      const txt = await (await fetch(`${base}/api/runs/${id}/events`)).text();
      events = txt.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
      if (events.some((e) => e.type === 'end')) break;
      await wait(100);
    }
    const fatal = events.find((e) => e.type === 'fatal');
    assert.ok(!fatal, `${name}: fatal ${fatal?.message}`);
    const done = events.filter((e) => e.type === 'step' && e.status === 'done').map((e) => e.id);
    assert.deepEqual(done, ['extract', 'candidates', 'titles', 'feeders', 'csv', 'skills', 'post'], `${name}: all 7 steps`);

    const complete = events.find((e) => e.type === 'complete');
    const res = complete.results;
    if (env.ANTHROPIC_API_KEY) assert.equal(complete.warnings.filter((w) => /offline fallback/.test(w)).length, 0, `${name}: no step fell back to offline`);
    if (env.ANTHROPIC_API_KEY) assert.ok(complete.warnings.some((w) => /client/.test(w)), `${name}: anonymiser caught the client name`);
    const names = complete.files.map((f) => f.name);
    for (const f of ['candidates_with_email.csv', 'candidates_without_email.csv', 'skills.md', 'linkedin_post.md', 'banner_prompt.txt']) assert.ok(names.includes(f), `${name}: ${f}`);

    const read = async (f) => (await (await fetch(`${base}/api/runs/${id}/files/${f}`)).text()).replace(/^\uFEFF/, '');
    const withMail = (await read('candidates_with_email.csv')).trim().split('\r\n');
    const without = (await read('candidates_without_email.csv')).trim().split('\r\n');
    const header = 'name,surname,LinkedIn URL,job title,company,work email,country,city,skills,languages';
    assert.equal(withMail[0], header); assert.equal(without[0], header);
    assert.equal(withMail.length - 1 + without.length - 1, res.counts.total, `${name}: split adds up`);
    assert.ok(withMail.slice(1).every((l) => /@/.test(l.split(',')[5])), `${name}: with-email rows all have an email`);
    assert.ok(without.slice(1).every((l) => l.split(',')[5] === ''), `${name}: without-email rows have none`);
    assert.ok(res.counts.local > 0, `${name}: local tier found people near Frankfurt`);
    assert.ok(res.candidates.filter((c) => c.tier === 'local').every((c) => c.commuteMin <= 40), `${name}: commute limit respected`);

    const post = await read('linkedin_post.md') + await read('banner_prompt.txt');
    assert.ok(!/meridian/i.test(post), `${name}: client name must not appear`);
    assert.ok(res.titles.alternativeTitles.length > 0 && res.feeders.feederCompanies.length > 0);

    // bad input must fail cleanly, not hang
    const bad = await (await fetch(base + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'hello' }) })).json();
    await wait(300);
    const badTxt = await (await fetch(`${base}/api/runs/${bad.id}/events`)).text();
    assert.ok(/"type":"fatal"/.test(badTxt), `${name}: input without a link is rejected with a message`);
    // a site that answers 403 must give a clear "paste the text" message, not hang
    const blocker = require('node:http').createServer((q, r) => { r.statusCode = 403; r.end('no'); }).listen(4020);
    try {
      const blocked = await (await fetch(base + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'New role: http://localhost:4020/samples/blocked' }) })).json();
      await wait(400);
      const blockedTxt = await (await fetch(`${base}/api/runs/${blocked.id}/events`)).text();
      assert.ok(/refusing automated readers/.test(blockedTxt) && /paste/i.test(blockedTxt), `${name}: blocked site gives paste instructions`);
    } finally { blocker.close(); }
    // pasted advert text (with a link inside it) must work without any fetch
    const advertText = require('node:fs').readFileSync(path.join(root, 'samples', 'advert-senior-backend.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, '\n');
    const pasted = await (await fetch(base + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'New role:\n' + advertText + '\nApply at https://example.com/apply' }) })).json();
    let pastedTxt = '';
    for (let i = 0; i < 60 && !/"type":"end"/.test(pastedTxt); i++) { await wait(100); pastedTxt = await (await fetch(`${base}/api/runs/${pasted.id}/events`)).text(); }
    assert.ok(!/"type":"fatal"/.test(pastedTxt) && /"id":"post","status":"done"/.test(pastedTxt), `${name}: pasted text runs all 7 steps`);
    // SSRF guard
    const ssrf = await (await fetch(base + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'New role: http://169.254.169.254/latest/meta-data' }) })).json();
    await wait(300);
    assert.ok(/not a public website/.test(await (await fetch(`${base}/api/runs/${ssrf.id}/events`)).text()), `${name}: private addresses blocked`);

    console.log(`PASS ${name}: 7/7 steps, ${res.counts.total} candidates (${res.counts.withEmail} with email, ${res.counts.withoutEmail} without), engines: ${[...new Set(events.filter((e) => e.engine).map((e) => e.engine))].join(', ')}`);
  } finally { srv.kill(); }
}

(async () => {
  await scenario('offline', 3201, { ANTHROPIC_API_KEY: '' });
  const mock = spawn('node', [path.join(__dirname, 'mock-anthropic.js'), '4010'], { stdio: 'ignore' });
  await wait(400);
  try { await scenario('live path (mock Claude API)', 3202, { ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://localhost:4010' }); }
  finally { mock.kill(); }
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
