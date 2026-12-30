# DevFlow | What a passing workflow test missed

I asked DevFlow to add a three-second delay before an HTTP request. The edited workflow would wait three seconds and then send the request. It passed the logic check.

On the canvas, both steps had the same coordinates.

The model had moved the HTTP step to make room for the delay. My code put it back. Each decision made sense in isolation. Together they put two steps at `(350, 170)`. Anyone trying to inspect the workflow would have to move one to see the other.

That bug changed how I test AI edits in [DevFlow](./README.md), a visual workflow builder I created. I now check what the model proposed, what the application accepted and where the steps ended up.

**Release note**

The 30 December 2026 release is live. Production checks covered account isolation, manual and webhook runs, HTTP recovery, and saved run history.

## What I built

I wanted someone to be able to describe an automation, inspect how it would work and change their mind about one step without rebuilding the rest. In my first prototype, every step waited briefly and reported success. It was easy to draw a convincing workflow and impossible to tell whether a message had gone anywhere.

I built a TypeScript execution engine and connected it to a React Flow editor. Supported steps can call services and send messages. Connectors that still simulate an action show **Simulated** in the run log. I kept them because they help people explore templates, at the cost of having to explain which steps are safe to test with real credentials.

I chose the scope, designed the execution and editing rules, and reviewed the implementation and test results. I used AI coding assistants for implementation, test scaffolding, evaluation tooling and code review.

## Where I put the checks

**When a user asks for an edit.** I use a set of operations on the existing workflow. Replacing an email step with Slack, for example, should preserve the step’s identity and its incoming branch. Regenerating the entire graph makes it too easy to rewrite an unrelated branch. DevFlow applies the proposed changes together and [validates the result](./lib/ai/graph.ts) before the editor receives it. A cycle, a missing branch or a reference to a later step can invalidate the whole edit.

**Before spending another model call.** The [assistant](./lib/ai/assistant.ts) can ask which Slack step to change or flag a schedule below the five-minute minimum. If a generated graph fails validation, the [generation loop](./lib/ai/generate.ts) allows one repair attempt. A provider outage follows a separate error path. Asking a model to rewrite its answer won’t fix an outage.

**When the workflow runs.** The editor, webhook endpoint and scheduler share the [same engine](./lib/engine/run.ts). The editor streams progress, while a scheduled run can finish with no browser open. I keep credentials in an encrypted vault and use named references in the graph. For generated HTTP steps that use credentials, the destination must be a fixed HTTPS host. A field from an incoming webhook shouldn’t get to decide where a key goes.

A fixed hostname alone doesn’t tell me where a request will land. DevFlow [checks the resolved address](./lib/engine/safe-fetch.ts) when it connects and checks again after a redirect. It also [masks saved credentials](./lib/engine/redact.ts) in run logs, including common encoded forms. Values shorter than six characters are excluded because matching them can hide ordinary text.

## Fixing the overlap

I kept the rule that an edit should leave existing steps where the user put them. I changed [how new steps find space](./lib/ai/layout.ts).

| Step | Model proposal | After restoring the original step | After the fix |
| --- | --- | --- | --- |
| HTTP request | (350, 340) | (350, 170) | (350, 170) |
| New delay | (350, 170) | (350, 170) | (680, 170) |

The editor now reserves space for existing steps first. If a new step lands in occupied space, it tries nearby columns on the same row. That keeps the HTTP request in place and gives the delay its own spot.

The check uses a grid approximation. Two distinct positions can still produce a poor layout if a long label changes a card’s height. I’d want to see those cases in a browser before claiming the layout is solved.

## What happens when the service goes down?

Another test asked for a status check every ten minutes and a Slack alert if the status differed from 200. The model got the timing right and connected the alert. It left the other branch empty.

I require both paths of an If/Else step to be explicit. For [this narrow pattern](./lib/ai/alerts.ts), DevFlow now adds a **No alert** step that returns the status as JSON. The rule only applies to a new four-step scheduled GET with a Slack or Discord alert and no requested alternative. I kept it narrow because silence would be the wrong choice if the user had asked for a second action.

That fixed the missing branch. Testing the HTTP step exposed a bigger limitation.

| Simulated HTTP outcome | What the engine did |
| --- | --- |
| 200 | Took the quiet path. |
| 201 | Reached the alert step because 201 differs from 200. |
| 400, 429, 500, 503 or timeout | Stopped before the condition could run. |

The person who asked for this workflow would probably care most about the 503. That’s precisely the case where Slack stays silent. DevFlow now explains this limitation. I wouldn’t use this workflow as an outage monitor.

## How I measured reliability

I compared four models on the same 20 prompts, split evenly across generation, editing, branching and invalid requests. I kept one graded result per model and prompt, for 80 results in all.

| Model | Generate /5 | Edit /5 | Branch /5 | Invalid /5 | Strict total | Median response |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Qwen 3.8 27B | 5 | 4 | 5 | 2 | 16/20 | 2.043 s |
| Gemini Helium | 5 | 4 | 4 | 2 | 15/20 | 38.791 s |
| GPT-OSS 120B | 4 | 2 | 3 | 0 | 9/20 | 1.209 s |
| GPT-OSS 20B | 4 | 2 | 3 | 0 | 9/20 | 0.729 s |

Three provider JSON errors and two empty Gemini responses counted as misses. The medians include empty responses and exclude transport failures, provider JSON errors, retry attempts and waiting between attempts.

One answer could erase Qwen’s lead. Gemini declined an unsafe request and explained both risks, but the checker missed its wording. Giving it credit would tie the top two at 16/20. I kept the original scores and chose Qwen for a smaller follow-up. Every model struggled with invalid requests, which gave me a stronger reason to improve how the app asks for clarification.

### Five live requests, then an offline replay

On five later Qwen requests, **3/5** raw answers passed and **4/5** passed the application logic checks. The delay counted as a logic pass despite the overlap. The missing branch blocked the fifth workflow.

After the two fixes, I replayed the **same five saved answers** locally. All five passed the application checks and had distinct node positions. The model’s original score stayed at 3/5. This replay measured how my code handled known answers. Fresh requests could still expose different failures.

The broader [offline suite](./README.md#offline-checks) passed 573 checks, including 60 workflow scenarios. Those checks cover known behaviour. They don’t estimate the chance that a new user’s prompt will work.

## What I’d build next

I added an [opt-in error path](./lib/engine/recovery.ts) to the local engine. In an offline test, a 503 reached the stubbed alert once and skipped the success step. The engine returned `recovered` and the history record kept the failed request. The original workflow still stops on failure unless someone configures that path. I then tested a request that returned 503 twice. When the third attempt succeeded, the workflow sent one success message to a stub. When it failed, the workflow sent one alert instead. The local editor now shows both paths and lets users choose a retry limit. I verified the settings with an in-memory draft in Chromium.

I used a scripted model response to test the review step. Discarding it kept the original three steps. Accepting it added the alert, and moving a node first invalidated the proposal.

I saved the workflow to an in-memory Postgres database (PGlite), reloaded it in Chromium and saved it again. The retry limit, error branch and credential reference survived both saves. When the test endpoint returned three 503s, the workflow sent one alert to a simulated destination.

![A local run handles three HTTP 503 responses and routes one alert to a simulated Slack destination](./docs/screenshots/inventory-recovery.png)

Next I’d repeat the model comparison on unseen prompts. The question I care about is whether someone can come back to a workflow, change one thing and still trust the rest of it.

[Back to DevFlow](./README.md) · [Evaluation harness](./evals/README.md) · [Regression tests](./evals/screen-regressions.test.mjs)
