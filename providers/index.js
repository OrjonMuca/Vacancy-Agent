// Candidate provider registry.
// To use real data, add a file exporting { name, synthetic:false, search(query) } and select it with
// CANDIDATE_PROVIDER=<name>. `search` must return objects shaped like providers/sample.js output.
const providers = {
  sample: require('./sample'),
};

function getProvider() {
  const want = process.env.CANDIDATE_PROVIDER || 'sample';
  return providers[want] || providers.sample;
}

module.exports = { getProvider };
