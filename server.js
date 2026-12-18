// HTTP layer: dashboard, run API, live progress (Server-Sent Events) and file downloads.
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { runPipeline } = require('./lib/pipeline');
const { hasLLM, MODEL } = require('./lib/llm');
const { getProvider } = require('./providers');

const app = express();
const PORT = process.env.PORT || 3000;
const OUT = process.env.OUTPUT_DIR || path.join(__dirname, 'outputs');
fs.mkdirSync(OUT, { recursive: true });

app.set('trust proxy', 1);
app.use(express.json({ limit: '200kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/samples', express.static(path.join(__dirname, 'samples')));

// ---- tiny in-memory run store + per-IP rate limit (protects the API key on a public deployment) ----
const runs = new Map();
const hits = new Map();
const MAX_PER_HOUR = Number(process.env.MAX_RUNS_PER_HOUR || 20);
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  if (list.length >= MAX_PER_HOUR) { hits.set(ip, list); return true; }
  list.push(now); hits.set(ip, list); return false;
}

function newRun() {
  const id = crypto.randomBytes(6).toString('hex');
  const dir = path.join(OUT, id);
  fs.mkdirSync(dir, { recursive: true });
  const run = {
    id, dir, status: 'running', events: [], subs: new Set(), files: [], warnings: [], results: {}, createdAt: Date.now(),
    emit(ev) {
      ev.t = Date.now(); run.events.push(ev);
      run.subs.forEach((res) => { res.write(`data: ${JSON.stringify(ev)}\n\n`); if (ev.type === 'end') res.end(); });
      if (ev.type === 'end') run.subs.clear();
    },
  };
  runs.set(id, run);
  // keep memory bounded
  if (runs.size > 200) runs.delete(runs.keys().next().value);
  return run;
}

app.get('/api/health', (_req, res) => {
  const p = getProvider();
  res.json({ ok: true, mode: hasLLM() ? 'live' : 'offline', model: hasLLM() ? MODEL() : null, provider: p.name, synthetic: p.synthetic });
});

app.post('/api/runs', (req, res) => {
  const message = req.body?.message;
  if (typeof message !== 'string' || !message.trim()) return res.status(400).json({ error: 'Send a message such as “New role: https://…”.' });
  if (message.length > 30000) return res.status(400).json({ error: 'The message is too long.' });
  if (limited(req.ip)) return res.status(429).json({ error: 'Too many runs from this address. Try again later.' });
  const run = newRun();
  res.status(202).json({ id: run.id });
  // Fire and forget: the whole process runs by itself, progress is streamed to the dashboard.
  runPipeline(run, message, req.body.options || {})
    .then(() => { run.status = 'done'; })
    .catch((e) => { run.status = 'failed'; run.emit({ type: 'fatal', message: e.message }); console.error(`[run ${run.id}]`, e.message); })
    .finally(() => run.emit({ type: 'end', status: run.status }));
});

app.get('/api/runs/:id/events', (req, res) => {
  const run = runs.get(req.params.id);
  if (!run) return res.status(404).end();
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  run.events.forEach((ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`)); // replay for late joiners
  if (run.status !== 'running' && run.events.at(-1)?.type === 'end') return res.end();
  run.subs.add(res);
  const beat = setInterval(() => res.write(': keep-alive\n\n'), 15000);
  req.on('close', () => { clearInterval(beat); run.subs.delete(res); });
});

app.get('/api/runs/:id/files/:name', (req, res) => {
  const run = runs.get(req.params.id);
  const file = run?.files.find((f) => f.name === req.params.name);
  if (!file) return res.status(404).json({ error: 'File not found' });
  res.download(path.join(run.dir, file.name), file.name);
});

app.get('/api/runs/:id/results', (req, res) => {
  const run = runs.get(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  const { advertText, search, ...pub } = run.results;
  res.json({ status: run.status, files: run.files, warnings: run.warnings, results: pub });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Vacancy agent on http://localhost:${PORT}  (${hasLLM() ? 'live: ' + MODEL() : 'offline mode: set ANTHROPIC_API_KEY for Claude'})`));
}
module.exports = app;
