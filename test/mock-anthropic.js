// Minimal fake of the Anthropic Messages API, used to test the LIVE code path without a key.
// It deliberately returns a post that names the client (to test anonymisation) and a pause_turn once.
const http = require('node:http');

const canned = {
  job_extract: { job_title: 'Senior Backend Engineer', company: 'Meridian Analytics GmbH', location: { city: 'Frankfurt', country: 'Germany', remote_policy: 'hybrid' }, seniority: 'Senior', must_have_skills: ['Java', 'Kotlin', 'PostgreSQL', 'Kafka'], nice_to_have_skills: ['Terraform'], languages: ['English'], industry: 'Software / IT', employment_type: 'Full-time', summary: 'Backend role on an analytics platform.', peer_companies: ['SAP', 'Zalando', 'Celonis'] },
  alt_titles: { alternative_titles: [{ title: 'Softwareentwickler Backend', language: 'de', why: 'German market title' }, { title: 'Platform Engineer', language: 'en', why: 'Adjacent' }], boolean_search: '"Backend Engineer" OR "Platform Engineer"' },
  feeder_companies: { company_researched: 'Meridian Analytics GmbH', feeder_companies: [{ company: 'SAP', evidence: 'Several team members list SAP', confidence: 'medium', approx_share: 'several' }], method: 'mock web research', caveats: 'mock' },
  skills: { required: [{ skill: 'Java', evidence: 'stated' }], desirable: [{ skill: 'Terraform', evidence: 'nice to have' }] },
  linkedin_post: { post: 'Meridian Analytics GmbH is hiring a Senior Backend Engineer in Frankfurt! Join Meridian Analytics today.', hashtags: ['hiring'], banner_prompt: 'Banner for Meridian Analytics recruitment, blue palette', banner_alt_text: 'Banner' },
};

http.createServer((req, res) => {
  let b = '';
  req.on('data', (d) => (b += d)).on('end', () => {
    const body = JSON.parse(b);
    const task = /TASK:(\w+)/.exec(body.system || '')?.[1];
    let out;
    if (task === 'feeder_companies' && body.messages.length === 1) {
      out = { content: [{ type: 'text', text: 'searching' }], stop_reason: 'pause_turn' };
    } else {
      out = { content: [{ type: 'text', text: '```json\n' + JSON.stringify(canned[task] || {}) + '\n```' }], stop_reason: 'end_turn' };
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(out));
  });
}).listen(Number(process.argv[2] || 4010), () => console.log('mock anthropic up'));
