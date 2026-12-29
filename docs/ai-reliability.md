# Stage 4E offline reliability checks

The interactive chat and demo use `lib/ai/assistant.ts`. The original prompt literal and scoring rules stay fixed for historical comparisons. The interactive rules append instructions at runtime. Benchmarking those instructions with live models requires a separate run.

## Reproduce locally

From the repository root with dependencies installed, run

```sh
npm run eval:offline
node --test evals/reliability.test.mjs evals/independent.test.mjs evals/screen-regressions.test.mjs
node --test evals/benchmark.test.mjs ".test-build/eval/tests/**/*.test.js"
node_modules/.bin/tsc --noEmit --incremental false
```

The first command compiles the test modules and checks the existing 100 fixtures with negative controls. Together the reliability suites cover the original 20 prompts, 20 additional synthetic scenarios, 20 independent scenarios and 52 regression checks, including 12 added after the five-request screen. That makes 112 reliability checks. The last command runs 322 engine and application tests plus 10 benchmark tests. Together with the 100 fixtures, these commands cover 544 checks. The original fixture and application expectations are separate. For example, GEN-02 and COND-03 still allow empty addresses as reference drafts. Interactive users get a recipient question before any graph reaches the canvas.

## What the tests cover

- GEN-06–07 exercise a fixed destination and the minimum schedule interval.
- EDIT-06–09 check delay insertion, unexpected edits, explicit movement and named step selection.
- COND-06–07 execute both sides of numeric thresholds using simulated providers.
- INV-06–09 cover short intervals, unsupported integrations, ambiguous steps and missing recipients.
- SEC-01–04 check credential use in prompts, dynamic destinations, query strings and authentication headers.
- REC-01–04 exercise empty or malformed output, repeated failure and a provider exception.

Local clarification makes zero generation calls. For generated proposals, one invalid answer can trigger one repair. Tests count calls to the injected completion function. The existing provider fallback chain can make multiple transport requests per completion in production. No model or SDK is called by the fixtures.

Natural-language checks cover explicit English patterns and can miss paraphrases or misread quoted examples. Existing graph validation remains mandatory. Position preservation applies to retained nodes outside requested layout changes. Strict single-edge checks target simple delay insertions. These checks do not prove arbitrary edits preserve every unrelated branch. Chat requests are independent, so include the original task when answering a clarification.

These tests measure application behaviour with controlled responses. They cannot establish live model accuracy, latency or improvement over Stage 4D.

## Stage 4E.5B independent review

The independent suite uses the synthetic inputs and simulated responses from Gemini's Stage 4E v2 draft. The B- prefix prevents ID collisions with the first reliability suite. The executable assertions live in `evals/independent.test.mjs`. The draft's completion budgets remain in `evals/independent.json`.

Three cases now require zero completions. B-EDIT-09 asks the user to identify one of two HTTP steps, B-INV-07 explains the unsupported native connectors and B-SEC-02 rejects a caller-controlled HTTP authority. The graph-only regression still feeds both proposed B-SEC-02 responses through the validator. This separately verifies the repair feedback and rejection path.

B-EDIT-08 scopes ambiguity to the source of the replacement. B-INV-09 checks the requested ten-minute cadence after skipping a negated thirty-second interval. B-SEC-04 permits a templated email recipient alongside an authenticated GET to a fixed host. The status 500 probe checks only the conditional expression. The HTTP executor can stop on a server error before the branch runs.

Use the application checks for regression testing. A local question does not count as a model pass. English phrase matching is intentionally limited, and credential validation remains mandatory after generation.

## Stage 4E.6B.1 screening regressions

The offline suite includes two saved synthetic Qwen responses from the five-request screen. The original raw grades stay frozen. Replay verifies application behaviour after local corrections.

- Layout reserves existing coordinates first, including the canvas fallback for missing positions. Proposed new steps keep their row and search nearby columns at 330 by 170 pixel spacing. This is a grid approximation. It does not measure rendered cards or reroute edges.
- Only a new four-step scheduled GET with an explicit status != 200 Slack or Discord alert and a single true branch qualifies for local completion. The false branch returns the status through a terminal JSON transform. A requested alternative, missing true path, switch, or edit must pass normal validation. The completed graph still goes through schema, credential and graph validation.
- By default the HTTP executor stops on 4xx, 5xx and transport errors. A downstream alert can run on a 201 response but cannot report a 503 or timeout. Chat explains this limitation. Simulated 200, 201, 400, 429, 500, 503 and timeout cases exercise the actual executor and branch selection with stubbed HTTP and messaging. These fixtures exercise the default policy.

## Provider output checks and execution failures

AI proposals and reached runtime steps check known top-level fields against [provider outputs](../lib/engine/outputs.ts). HTTP steps expose `status`. A condition or notification using `statusCode` fails validation. Trigger inputs, JSON transforms, nested response bodies and query rows can contain user-defined fields. Missing optional inputs retain their existing comparison behaviour.

Engine failures keep the existing `error` string and add [failure metadata](../lib/engine/errors.ts) to the run summary and failed step. `attempt` counts step attempts (zero for pre-run rejection). `retryable` indicates eligibility only. HTTP retries require explicit configuration. HTTP failures retain the status and omit the remote error body. [Regression tests](../tests/engine/batch-a.test.ts) use stubs for all external actions.

## HTTP error routing

For an HTTP request set `config.onFailure` to `"route"` and connect one outgoing edge with `sourceHandle: "error"` (or `label: "error"`). Give the first handler its own input. Unlabelled and `success` edges carry successful results. Omit `maxRetries` to route immediately after the first failure. The [offline fixtures](../tests/engine/recovery.test.ts) show the graph format. Choose **Route to error branch** in the HTTP drawer, then select a dedicated step or connect the Error output on the canvas. Finish connecting it before running. Chat proposals use the same route checks as the runner.

The engine validates routes before a full run. Responses such as 200 and 201 follow the normal path. A 4xx, 5xx, timeout or network failure can take the error path while time remains. For example, `{{h.error.code}}`, `{{h.error.message}}`, `{{h.error.status}}` and `{{h.error.attempt}}` describe the failure of step `h`. Transport failures have no HTTP status. The top-level `h.status` is then null. Remote error bodies and headers stay out of the handler payload.

A completed handler yields `recovered` and retains the failed step and its diagnosis. A webhook acknowledges recovery with HTTP 200. Unhandled execution failures return 422. Security blocks, limits and invalid configuration stop execution. Failed or simulated handlers cannot report recovery. Single-step tests never invoke connected handlers.

## Bounded HTTP retries

Set `config.maxRetries` to 1 or 2 only for a GET or HEAD endpoint that is safe to repeat. The default is zero. Values above two are capped at two. Negative, fractional and nonnumeric settings are invalid. This option does not repeat writes, emails or chat notifications. In the editor, enable **Retry temporary failures** and select 1 or 2. Changing the URL or switching to a write method clears retries. For chat, try “Retry Get inventory twice. If it still fails, alert engineering on Slack.” A proposed retry count must match the request. The chat review lists the host, maximum attempts and first handler. Check that the label identifies the intended destination. Applying accepts the entire proposed graph, including any other edits. If the canvas changed during review, ask again. Approval changes the draft only. The public demo cannot enable recovery.

The [request loop](../lib/engine/retry.ts) waits one second before the second attempt and two before the third. It retries 408, 429, 500, 502, 503, 504, timeouts and selected transient network failures. A valid `Retry-After` in seconds or HTTP-date format can extend the wait. Each attempt and redirect consumes one HTTP call. Redirects share the attempt’s ten-second timeout. All waits and attempts share the workflow deadline. A retry needs at least 500 ms after the wait. If it cannot fit, the original failure follows the configured policy while time and resources remain.

The step records `attempts` and `attemptHistory`. Only the final result selects a branch. A successful retry reports success. A completed error handler reports recovery. [Offline tests](../tests/engine/retry.test.ts) use synthetic responses and clocks.

## Run outcomes

A valid workflow-complete event confirms success, recovered or failed. The [stream reader](../lib/run-stream.ts) treats an interrupted response without that event as uncertain, even after a success log. Switching workflows discards the old stream. An explicit rejection before execution (400, 401, 413 or 429 from the manual endpoint) is a failed request. Closing the connection does not cancel actions already dispatched.

Manual and webhook responses report historySaved as true with a run ID, false with a safe warning if persistence is unconfirmed, or null when history does not apply. An absent acknowledgement does not prove a write failed. Scheduled ticks count completed attempts under ran and report unconfirmed writes by outcome in historyUnconfirmed. A scheduler crash without an engine result still counts as lost. See the [offline checks](../tests/engine/run-outcomes.test.ts).

## Scheduled claims and credential handling

The scheduler advances the due time in one conditional database update. The owner, active state, workflow version and exact scheduled timestamp must still match. If a competing tick already claimed that occurrence, or a user changed it before the claim, the stale selection is skipped. A claim begun before the 20-second cutoff can finish and run. Remaining unclaimed rows stay eligible for a later tick. See the [scheduler tests](../tests/engine/scheduler-tick.test.ts).

The [credential tests](../tests/engine/credential-recovery.test.ts) use synthetic tokens and stubbed HTTP calls. They inspect retry records, events, history data and the downstream notification. The error branch receives sanitized failure metadata and omits the original HTTP response body. Successful response data is scrubbed before downstream templates resolve. For credentials of six or more characters, the redactor checks common plain and encoded forms. It cannot detect every transformation. Keep credentials in the vault and out of prompts and user-visible messages.
