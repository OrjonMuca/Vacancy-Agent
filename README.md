# Vacancy setup agent

One message in, seven steps out. You send `New role: <job advert link>`; the agent completes the whole process by itself and puts every result on one dashboard.

## How one run works

```
 "New role: https://…"
        │
        ▼
 ┌──────────────┐   advert text + JSON-LD
 │ 1 Read advert │──────────────┐
 └──────────────┘               ▼
                        job profile (title, location, seniority, skills)
        ┌───────────────────────┼───────────────────────┐
        ▼                       ▼                       ▼
 ┌───────────────┐      ┌──────────────┐        ┌──────────────┐
 │ 2 Candidates  │      │ 4 Feeder cos │        │ 6 Skills list│
 │ ≤40 min, then │      │ (web search) │        └──────────────┘
 │ DE + CH       │      └──────────────┘
 └──────┬────────┘
        ▼
 ┌───────────────┐   alternative titles → search again with them
 │ 3 Alt. titles │──────────────┐
 └───────────────┘              ▼
                         ┌──────────────┐
                         │ 5 Two CSVs   │ with email / without email
                         └──────────────┘
                                │
                         ┌──────────────┐
                         │ 7 LinkedIn   │ post (client unnamed) + banner prompt
                         └──────────────┘
```

Steps run strictly in order, one after the other, with no human action in between. Each step sees the output of the earlier ones.

| # | Step | Input | Done by | Output |
|---|------|-------|---------|--------|
| 1 | Read the advert | link (or pasted text) | page fetch + Claude | `job_profile.json` |
| 2 | Find candidates | job profile, office | candidate provider | local tier (within 40 min), then Germany and Switzerland |
| 3 | Alternative titles | job profile | Claude | `alternative_titles.json`, widened candidate search |
| 4 | Where the company recruits from | company, industry | Claude with web search | `feeder_companies.json` |
| 5 | CSV files | all candidates | code | `candidates_with_email.csv`, `candidates_without_email.csv` |
| 6 | Required and desirable skills | advert text | Claude | `skills.md` |
| 7 | LinkedIn post and banner prompt | job profile | Claude, then a code check | `linkedin_post.md`, `banner_prompt.txt` |

Also written: `run_report.md` (everything in one file) and `results.json`.

CSV columns (exact order): `name, surname, LinkedIn URL, job title, company, work email, country, city, skills, languages`.

## Run it

```bash
npm install
cp .env.example .env        # then put your key in ANTHROPIC_API_KEY
export $(grep -v '^#' .env | xargs)
npm start                   # http://localhost:3000
```

Without a key the agent still runs all seven steps in **offline mode** (built-in rules instead of Claude). The badge at the top of the dashboard always says which mode you are in, and each step shows its engine (`claude`, `claude + web search`, `sample data`, `offline`, `built-in`).

Run the automated tests with `npm test`. They run the full pipeline in offline mode and again against a mock Claude API.

## Put it online (the "link to your agent")

The repository has a `Dockerfile`. On Render, Railway or Fly.io: create a web service from the repo, set `ANTHROPIC_API_KEY` as a secret, deploy. Share the URL. Anyone can paste any public job link. `MAX_RUNS_PER_HOUR` (default 20 per IP) protects your key.

## Be honest about the candidate data

- LinkedIn does not allow scraping, and this is personal data under GDPR. The brief allows public or sample data, so the default provider (`providers/sample.js`) generates **synthetic people**. Their LinkedIn URLs end in `-sample` and their emails use the reserved `.example` domain.
- The agent logic is real: commute radius, two tiers, widening with alternative titles, email split. For real people, add a provider file (Apollo, People Data Labs, an ATS export) that exports `search()` with the same shape and set `CANDIDATE_PROVIDER`.
- The 40-minute commute is an estimate from a built-in table of 60+ German and Swiss cities: 5 minutes plus 1.3 × straight-line km at about 60 km/h. Change the limit in the dashboard options.
- Step 4 uses public web sources. The agent is told to lower confidence rather than invent evidence; treat results as leads to verify.

## Recording the 3–5 minute video (one take)

1. Open the dashboard. Show the mode badge and say what is about to happen (10 s).
2. Paste `New role: <real public advert link>` and press **Run agent**. Do not touch anything else (5 s).
3. Narrate while the rail ticks through the seven steps (about 60–120 s in live mode).
4. When it says "All 7 steps done", click through the tabs: Role, Candidates (use the filters), Job titles, Recruits from, Skills, LinkedIn (point out the client is not named), Files (show both CSVs).
5. Open one CSV to show the columns.

The brief says "all 8 steps" in the video section but lists seven. This agent does all seven; mention that in your submission note.

## Files

```
server.js            HTTP, live progress stream, downloads, rate limit
lib/pipeline.js      the 7 steps, in order
lib/llm.js           Claude API wrapper (JSON output, web search, pause_turn handling)
lib/advert.js        fetch + clean a job advert, SSRF guard
lib/geo.js           city table, commute estimate
lib/offline.js       fallback logic when no key is set
lib/csv.js           CSV writer (UTF-8 with BOM for Excel)
providers/           candidate sources (sample today, real ones plug in here)
public/              dashboard
samples/             fictional advert for offline testing
sample-output/       output of one offline run on the sample advert
test/                end-to-end tests + mock Claude API
```
