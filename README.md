# DevFlow

[![CI on main](https://github.com/Drimdave/devflow/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Drimdave/devflow/actions/workflows/ci.yml)

Describe a workflow in plain English, inspect the steps on a canvas, then run it and see what each step did. You can edit the graph by hand or ask DevFlow to change one part of it.

[Try the live demo](https://devflow-delta-ruby.vercel.app) · [Read the engineering case study](./CASE_STUDY.md) · [Run the offline checks](#offline-checks)

**Release note**

The 30 December 2026 release is live. Production checks covered account isolation, manual and webhook runs, HTTP recovery, and saved run history.

![Inventory workflow with separate paths for a stock report and an engineering alert](./docs/screenshots/inventory-editor.png)

In this local example, a successful request produces a stock report. If the inventory API keeps returning HTTP 503 after two retries, DevFlow skips the report and runs the alert step once. The test uses a simulated Slack destination.

[See the recovery log on desktop](./docs/screenshots/inventory-recovery.png) · [View the mobile run](./docs/screenshots/inventory-mobile.png)

## Try a refund workflow

> When a refund request arrives by webhook, send the order ID to Slack if the amount is at least 100. Otherwise, email the customer a receipt using Resend.

Use a test payload like this one in the editor.

```json
{"order_id":"R-1042","amount":100,"customer_email":"buyer@example.com"}
```

Follow the two paths out of the **If/Else** step before you run it.

| Condition | Expected action |
| --- | --- |
| `{{input.amount}} >= 100` | Post `Review refund {{input.order_id}}` to a test Slack channel. |
| Otherwise | Send a receipt to `{{input.customer_email}}`. |

Start with `100` to check the boundary. Change it to `99.99` to exercise the email path. For a delivery test, replace the sample address with an inbox you control. Neither path issues a refund.

**Run can send real messages.** Configure a test Slack webhook and a Resend key with an authorised sender. Store credentials in the vault and reference them by name, for example `{{secrets.SLACK_WEBHOOK}}`. Keep the workflow’s `POST /api/hooks/:token` URL private. Anyone with the URL can trigger it.

## What runs

| Step | Behaviour |
| --- | --- |
| JSON transform, If/Else, Filter, Switch, Delay | Run in the engine. A delay can last up to five seconds. |
| HTTP request, AI prompt, Postgres | Call an endpoint, use Groq or query Neon Postgres. Database writes require explicit opt-in. Use parameters for values. |
| Slack, Discord, Resend | Send through configured webhooks or the email API. |
| Gmail, Google Sheets, Notion, GitHub, Stripe, MongoDB, RSS, WordPress | Simulated connectors. Some templates include these to illustrate a workflow. |

**Simulated** means no live action completed. **Partially simulated** means some actions ran and others were simulated. Check the step results before retrying. A missing saved credential stops the affected step and names the credential to add.

### Try a template

| Workflow | Before you run it |
| --- | --- |
| AI lead qualification | Configure Groq. Leads with at least 500 employees also need `SLACK_WEBHOOK`. |
| Support ticket router | The normal sample runs locally. Urgent tickets use `DISCORD_WEBHOOK`. |
| Endpoint health monitor | Enter a URL you control. The schedule checks it every five minutes when active and retries transient failures once. |
| Refund triage | Requests of $100 or more use `SLACK_WEBHOOK`. Smaller requests use `RESEND_API_KEY` and a recipient. |

The other five examples simulate all actions. Their schedules stay inactive. The public animated preview sends no messages or workflow requests to connected tools.

## Run locally

Use a current Node.js 22 release, npm, a development Neon database and a Groq API key for AI features. In a fresh checkout, run the following commands.

```sh
git clone https://github.com/Drimdave/devflow.git
cd devflow
npm ci
cp .env.example .env.local
```

Edit `.env.local` before migrating. Keep it out of version control.

| Variable | Development value |
| --- | --- |
| `DATABASE_URL` | Pooled Neon connection string with `sslmode=require`. Check the database name before migrating. |
| `BETTER_AUTH_SECRET` | Random secret of at least 32 characters. |
| `CREDENTIALS_KEY` | A separate 32-byte key encoded in base64. Keep it stable to decrypt saved credentials. |
| `GROQ_API_KEY`, `GROQ_MODEL` | The chat route initializes the SDK during the production build, so set the key before building. The model override is optional. The default is `openai/gpt-oss-120b`. |
| `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL` | Set both to `http://localhost:3000`. |
| `AUTH_EMAIL_MODE` | Use `console` for local development only. |

Run `openssl rand -base64 32` twice. Use one result for `BETTER_AUTH_SECRET` and the other for `CREDENTIALS_KEY`. Then start the app.

```sh
npm run check:env
npm run db:migrate
npm run dev
```

The migration applies [the database schema](./db/schema.sql). Open [localhost:3000](http://localhost:3000). For a production build, run `npm run build` followed by `npm start`.

The [deployment guide](./DEPLOYMENT.md) covers public URLs and the scheduler. Configure `RESEND_API_KEY` and `EMAIL_FROM` for account emails separately from workflow credentials. Set `NEXT_PUBLIC_LEGAL_NAME` and `NEXT_PUBLIC_CONTACT_EMAIL` for the public site.

## How a run works

The editor uses Next.js 16, React 19 and React Flow. Better Auth handles accounts. Neon Postgres stores workflows and run history. Version checks reject stale saves with HTTP 409.

Manual runs, webhooks and schedules share [one TypeScript engine](./lib/engine/run.ts). The editor receives progress over server-sent events. For saved workflows, history retains up to 100 runs per workflow within 30 days. Large outputs can be trimmed.

If the editor loses the connection before receiving a final result, it shows **Outcome unknown**. Check Runs and the destination before repeating an action. If the result arrives but the history write is unconfirmed, the console keeps the actual outcome and displays a separate warning. Neither event automatically reruns the workflow.

Scheduled workflows need an external caller to invoke `/api/cron/tick` every minute with `CRON_SECRET`. Schedules use UTC with a minimum interval of five minutes. A late tick can delay a run. Each tick considers at most ten workflows and stops making new claims after 20 seconds. The [scheduler](./lib/scheduler-tick.ts) checks the selected revision and due time when claiming a workflow. A crash after a successful claim can still lose that occurrence.

**Execution limits** include 50 nodes, 30 seconds, 10 HTTP requests, five AI calls and three emails per run. HTTP 4xx, 5xx and network failures stop execution by default. The local engine supports an [explicit HTTP error branch](./docs/ai-reliability.md#http-error-routing) for configured graphs. In the local editor, select **Route to error branch** and choose a dedicated handler. Chat can propose a branch and retry limit. Review the proposal and choose **Apply to canvas** or **Discard**. Automatic retries are off by default. A configured GET or HEAD can [retry up to twice](./docs/ai-reliability.md#bounded-http-retries) within the same run budget.

[Outbound request checks](./lib/engine/safe-fetch.ts) check resolved addresses when connecting and recheck each redirect. The [vault](./lib/secrets-crypto.ts) encrypts credentials with AES-256-GCM. The [run log redactor](./lib/engine/redact.ts) masks saved values of six or more characters, including common encoded forms. Keep raw keys out of prompts, sample inputs and message bodies.

## Offline checks

With dependencies installed, run these from the repository root in order. They require no model requests.

```sh
npm test
npm run eval:offline
node --test evals/benchmark.test.mjs
node --test evals/reliability.test.mjs evals/independent.test.mjs evals/screen-regressions.test.mjs
```

The local run passed **573 checks** across those commands. The breakdown was 351 engine and application tests, 100 reference checks with negative controls, 10 benchmark tests and 112 reliability checks. The last group includes 60 workflow scenarios.

The [original baseline](./docs/ai-baseline.md) records the first edit tests. The [reliability guide](./docs/ai-reliability.md) explains how to reproduce the current checks and what they cover.

Use `npm run lint` for linting. See the [evaluation guide](./evals/README.md) for preparing benchmarks and replaying saved answers offline.

## License

[MIT](./LICENSE) · Built by [David Oyelade](https://github.com/Drimdave) with AI coding assistance.
