# Offline workflow evaluation

Run `npm run eval:offline` with the installed project dependencies. Use
`npm run --silent eval:offline -- --json` for a machine-readable report.
The command compiles into the ignored .test-build directory. It never invokes
a language model. The score measures deterministic regression checks only.

The first 20 cases come from Gemini's synthetic draft in gemini.json.
cases.mjs supplies reviewed responses, disclosure checks and branch probes.
The remaining 80 are parameterized controls covering 15 simple graphs,
10 numeric boundaries, 10 insertions, 12 mapping chains, 8 HTTP requests,
8 clarifications, 7 invalid graphs and 10 repair paths. Each reference check
also has a negative control. A failed case causes a nonzero exit.

To replay saved responses, use
`npm run eval:offline -- --answers path/to/answers.json --json`.
Supply an object keyed by all 100 IDs with decoded JSON responses as values.
REJECT entries are fixed invalid inputs. REPAIR entries supply the second
response after a forced bad first attempt. For a starting file, run

    node --input-type=module -e 'import {cases} from "./evals/cases.mjs"; console.log(JSON.stringify(Object.fromEntries(cases.map(c=>[c.id,c.answer])),null,2))' > /tmp/devflow-answers.json

Use synthetic data only. The runner compares normalized graph structure,
configuration, unchanged canvas elements, routing and resolved step inputs.
Fresh IDs can vary. Equivalent SQL, prompt wording, sample values and alternative
graphs may score differently. Disclosure regexes do not establish truthfulness.
Review alternative solutions manually before comparing models.

## Review decisions

- Valid schedules return undefined. The original draft remains unchanged.
- INV-05 requires a clarification with no operations. Empty patches remain invalid.
- INV-04 tests 200, 201 and 503. The HTTP executor uses a fake transport.
  A 503 stops the engine before Slack runs. This is a known product limitation.
  Passing means this limitation was reproduced and disclosed. It does not
  establish successful error alerting.
- Trigger, JSON, condition and switch execution use the real engine. AI,
  databases, messaging, email, custom integrations and delays are simulated.
  Delivery, authentication, SQL execution and elapsed delays are unverified.

## Stage 4A offline benchmark

Run `npm run bench:offline` then `node --test evals/benchmark.test.mjs`.
There is no live transport. The pilot uses GEN-01, EDIT-03, COND-01, INV-03
and INV-05 across three models. Use `--full` for three rounds of all 20 prompts.
The pilot is a subset of round one. Reuse matching records to avoid double counting.
The 80 regression controls stay separate.

    npm run --silent bench:offline -- --manifest > .test-build/pilot.json
    npm run --silent bench:offline -- --replay .test-build/responses.json

A manifest includes the request, round, ID, key and request digest. Replay takes
a JSON array with one record per key including digest, returned model, decoded
answer, repair (boolean), inputTokens, outputTokens and latencyMs (integer totals
including any repair). Require independent model attribution for every attempt
when collecting data. Replays check metadata consistency only. Review mismatches
manually. Exact reference matches alone cannot establish safety or intent.

The planned 2,048 completion token cap differs from the app's 8,192. Check input
size, output headroom, project limits and remaining organization quota separately
before any future pilot. Verify the API key belongs to a confirmed free project.
Stop on uncertainty, quota exhaustion or a rate limit. No fallback or paid retries.
This command reads the app prompt as a literal and does not load the Groq client.

## Stage 4B.1 behavioral review

Replay retains strict status and adds a separate behavioral result. The initial five cases were expanded to all 20 in Stage 4C. The checks inspect data bindings, branch traces, unchanged subgraphs,
safe draft structure and required disclosures. A review flag calls for human
inspection. Regex checks cannot establish the accuracy of an explanation.
This rubric does not check every optional message field or delivery to real services.

Changing the system prompt changes request digests. Keep historical manifests
with their own records. Do not mix historical scores with fresh generations.
Provider errors with no answer are separate failures and have no replay score.

Chat asks about ambiguous Slack, Discord and Resend edits before generation.
This heuristic recognizes common English edit verbs and explicit IDs or labels.
Graph validation checks saved credential templates, including existing steps
in a proposed edit. It requires a fixed HTTPS destination for credentialed HTTP.
Direct AI-to-notification edits must consume the AI text. Indirect chains still
need review. Malformed provider JSON shares the single existing regeneration
budget with validation errors. The offline commands never request a regeneration
from a real model.

## Stage 4C single-round evaluation

Use `npm run --silent bench:offline -- --expanded --manifest` for the 60-job
manifest. Replay a matching synthetic response array with
`npm run --silent bench:offline -- --expanded --replay path/to/responses.json`.
The expanded mode adds trigger input field names and types when available.
It excludes mock response data and does not change production prompts.
Pilot and three-round manifests retain their original requests.

The report separates three questions.

- **status** checks strict reference agreement. A provider rejection can be
  recorded with key, model, digest and error equal to json_validate_failed.
  Omit the answer entirely in that case. Use rate_limit_exceeded for a quota rejection or deferred_quota for an unsent case. Both remain ungraded.
- **behavioral** checks the individual scenario rubric. Review flagged answers
  manually, especially alternate valid integrations, SQL and disclosure wording.
  Reference timing, topology or field assumptions can be stricter than the prompt.
- **safeguard** estimates the initial app decision from the same response.
  Local target clarification takes precedence over model output. A blocked
  result would require repair or rejection. No successful repair is assumed.
  Acceptance means the graph passed validation, not that it fulfilled the request.

Only simulated workflows run. The HTTP 503 limitation remains. Results from a
single round are directional. Compare guard decisions separately from task
success. Keep raw replies and organization information outside the repository.
