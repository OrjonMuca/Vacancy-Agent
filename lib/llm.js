// Thin Claude API wrapper. Uses plain fetch, no SDK.
// Live mode needs ANTHROPIC_API_KEY. Without it every step falls back to a deterministic offline mode.
const BASE = () => process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
const MODEL = () => process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
const SEARCH_TOOL = () => process.env.WEB_SEARCH_TOOL || 'web_search_20250305';

const hasLLM = () => !!process.env.ANTHROPIC_API_KEY;

async function post(body, attempt = 0) {
  const res = await fetch(`${BASE()}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  });
  if ((res.status === 429 || res.status >= 500) && attempt < 2) {
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    return post(body, attempt + 1);
  }
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Claude API ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return JSON.parse(text);
}

const textOf = (content) => (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');

/**
 * @param {{task:string, system?:string, user:string, webSearch?:boolean, maxTokens?:number}} o
 * @returns {Promise<{text:string, usedSearch:boolean}>}
 */
async function ask({ task, system = '', user, webSearch = false, maxTokens = 3000 }) {
  const sys = `TASK:${task}\n${system}`.trim();
  const messages = [{ role: 'user', content: user }];
  let tools = webSearch ? [{ type: SEARCH_TOOL(), name: 'web_search', max_uses: 5 }] : undefined;
  let usedSearch = !!tools;
  let collected = '';

  for (let turn = 0; turn < 4; turn++) {
    let data;
    try {
      data = await post({ model: MODEL(), max_tokens: maxTokens, system: sys, messages, ...(tools ? { tools } : {}) });
    } catch (e) {
      // Search tool not enabled for this key/org: retry once without it.
      if (tools && e.status === 400) { tools = undefined; usedSearch = false; turn--; continue; }
      throw e;
    }
    collected += (collected ? '\n' : '') + textOf(data.content);
    if (data.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: data.content });
      continue;
    }
    break;
  }
  return { text: collected, usedSearch };
}

function parseJSON(text) {
  const clean = String(text).replace(/```json|```/g, '').trim();
  try { return JSON.parse(clean); } catch { /* fall through */ }
  const s = clean.indexOf('{'), e = clean.lastIndexOf('}');
  if (s >= 0 && e > s) {
    try { return JSON.parse(clean.slice(s, e + 1)); } catch { /* fall through */ }
  }
  throw new Error('Claude did not return valid JSON');
}

async function askJSON(opts) {
  const { text, usedSearch } = await ask({
    ...opts,
    system: `${opts.system || ''}\nReturn ONLY one valid JSON object. No prose, no markdown fences.`,
  });
  return { json: parseJSON(text), usedSearch };
}

module.exports = { hasLLM, ask, askJSON, parseJSON, MODEL };
