// Fetches a public job advert and turns it into clean text (+ JSON-LD JobPosting if present).
const dns = require('node:dns/promises');
const net = require('node:net');

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v = ip.toLowerCase();
  return v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:127.');
}

// SSRF guard: block private networks. The bundled sample advert on localhost is the one exception.
async function assertSafe(u) {
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) links are supported');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (local && u.pathname.startsWith('/samples/')) return;
  const addrs = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.lookup(u.hostname, { all: true });
  if (addrs.some((a) => isPrivateIp(a.address))) throw new Error('That address is not a public website');
}

function decode(s) {
  return s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
}

function htmlToText(html) {
  return decode(
    html
      .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\s*\/?>/gi, '\n')
      .replace(/<li[^>]*>/gi, '\n- ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/[ \t\f\v]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

function findJobPosting(html) {
  const re = /<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const walk = (o) => {
        if (!o) return null;
        if (Array.isArray(o)) { for (const x of o) { const r = walk(x); if (r) return r; } return null; }
        if (o['@type'] === 'JobPosting' || (Array.isArray(o['@type']) && o['@type'].includes('JobPosting'))) return o;
        return walk(o['@graph']);
      };
      const jp = walk(JSON.parse(m[1]));
      if (jp) return jp;
    } catch { /* ignore broken JSON-LD */ }
  }
  return null;
}

async function fetchPage(url, hops = 0) {
  const u = new URL(url);
  await assertSafe(u);
  const res = await fetch(u, {
    redirect: 'manual',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; VacancyAgent/1.0)', Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en,de;q=0.8' },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
    if (hops >= 3) throw new Error('Too many redirects');
    return fetchPage(new URL(res.headers.get('location'), u).href, hops + 1);
  }
  if (!res.ok) {
    const e = new Error(`${u.hostname} answered HTTP ${res.status}`);
    e.blocked = [401, 403, 429].includes(res.status);
    throw e;
  }
  return (await res.text()).slice(0, 2_000_000);
}

/** @returns {Promise<{text:string, jsonld:object|null, title:string|null, source:string}>} */
async function readAdvert(url) {
  const html = await fetchPage(url);
  const jsonld = findJobPosting(html);
  const title = (/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1];
  let text = htmlToText(html);
  if (jsonld?.description) text = `${decode(String(jsonld.description).replace(/<[^>]+>/g, ' '))}\n\n${text}`;
  return {
    text: text.slice(0, 20000),
    jsonld,
    title: title ? htmlToText(title) : null,
    source: url,
  };
}

module.exports = { readAdvert, htmlToText };
