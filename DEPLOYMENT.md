# Deploying DevFlow

A checklist from an empty account to a running, monitored production app. It takes about 30 minutes. Everything marked **required** must be done; the rest is recommended.

## What you need

| Service | For | Cost |
|---|---|---|
| [Neon](https://neon.tech) | PostgreSQL database | Free plan works |
| [Vercel](https://vercel.com) (or any Node host) | Running the app | Free (Hobby) works, with the limits below |
| [Groq](https://console.groq.com) | AI workflow generation and AI steps | Free tier works |
| [Resend](https://resend.com) | Email verification and "Forgot password" (recommended) | Free tier; needs a domain you own |
| GitHub Actions *or* any cron caller | Running scheduled workflows | Free |

## 1. Database (required)

1. Create a Neon project. **Pick the region closest to where the app will run.** Vercel's `pdx1` (Portland) pairs with Neon's `us-west-2` (Oregon), which is what `vercel.json` assumes. If you pick another Neon region, change `regions` in `vercel.json` to the matching Vercel region; a database 3,000 km away adds 100-300 ms to every query.
2. Copy the **pooled** connection string (the host contains `-pooler`) and keep `?sslmode=require` on the end.
3. Create the tables:

   ```bash
   DATABASE_URL="postgresql://..." node scripts/migrate.mjs
   ```

   (or put it in `.env.local` and run `npm run db:migrate`). It is safe to run again whenever `db/schema.sql` changes.

## 2. Generate your secrets (required)

```bash
openssl rand -base64 32     # BETTER_AUTH_SECRET
openssl rand -base64 32     # CREDENTIALS_KEY   <- back this up somewhere safe
openssl rand -hex 24        # CRON_SECRET
```

`CREDENTIALS_KEY` encrypts the API keys and webhook URLs users save. **If it is lost or changed, every saved credential becomes unreadable** and users must enter them again. Store a copy in a password manager.

## 3. Environment variables

Set these in your host (Vercel: Project → Settings → Environment Variables). `.env.example` has the same list with comments.

| Variable | Required | What it is |
|---|---|---|
| `DATABASE_URL` | yes | Neon pooled connection string |
| `BETTER_AUTH_SECRET` | yes | 32+ random characters (signs sessions) |
| `CREDENTIALS_KEY` | yes | 32 random bytes, base64 |
| `BETTER_AUTH_URL` | yes | Public address, `https://app.example.com` |
| `NEXT_PUBLIC_APP_URL` | yes | Same address as above |
| `GROQ_API_KEY` | yes* | Without it AI generation and AI steps don't work |
| `CRON_SECRET` | for schedules | Authenticates the scheduler (step 5) |
| `RESEND_API_KEY` + `EMAIL_FROM` | recommended | Turns on email verification and password reset |
| `NEXT_PUBLIC_LEGAL_NAME`, `NEXT_PUBLIC_CONTACT_EMAIL` | recommended | Shown on the Privacy Policy and Terms pages |
| `GROQ_MODEL` | no | Override the default model |

Check your setup before and after deploying. It never prints a secret:

```bash
npm run check:env                     # reads .env.local
NODE_ENV=production npm run check:env # applies the stricter production rules
```

In production the server also checks this when it starts and **refuses to boot** with a clear `[config]` message if something essential is wrong, instead of failing strangely later.

## 4. Deploy the app

1. Push the repository to GitHub and import it in Vercel. The framework (Next.js) is detected automatically.
2. Add the environment variables, then deploy.
3. `vercel.json` pins the functions to `pdx1`. Long-running routes (runs, webhooks, the scheduler) ask for up to 60 seconds; on Vercel's free plan that is the ceiling, and a workflow that needs longer will be cut off.

## 5. Scheduled workflows (recommended)

The app has no timer of its own. **Something must call `GET /api/cron/tick` about once a minute** with `Authorization: Bearer $CRON_SECRET`. Pick one:

- **cron-job.org** or similar (recommended, free): a request every minute to `https://YOUR-APP/api/cron/tick` with the header above. This is the only option here that fires on time.
- **GitHub Actions (free, best effort):** `.github/workflows/scheduler.yml` is included. Add repository secrets `APP_URL` and `CRON_SECRET`. GitHub does not honour a `*/5` schedule reliably: on this project the runs were 3 to 10 hours apart (median about 6), so schedules can fire hours late. GitHub also pauses scheduled workflows after 60 days without repository activity. Keep it as a backup, not the only caller.
- **Vercel Cron:** per-minute schedules need a paid (Pro) plan. The free plan only allows daily cron jobs, and a more frequent `vercel.json` cron makes the deploy fail, which is why none is included.

Open any workflow with a Schedule trigger: its settings say **Active** when a scheduler has checked in recently, and explain what's wrong when it hasn't. The same call also deletes expired run history about once an hour.

A successful GitHub job confirms one valid tick receipt. Check its timestamp before relying on the schedule. The job fails on missing configuration, redirects, invalid replies, lost runs or unconfirmed history. A failed job may have already performed external actions. Inspect Runs and the destination before retrying. A skipped claim can be normal when another caller already claimed the slot.

## 6. Email (recommended)

1. In Resend, add and verify your domain, then create an API key.
2. Set `RESEND_API_KEY` and `EMAIL_FROM="DevFlow <noreply@yourdomain.com>"`.
3. Until the domain is verified, Resend only delivers to your own address.

With email on, **new accounts must confirm their address** before signing in, and sign-up stops revealing whether an email is registered. **Existing accounts are unverified**, so they get a confirmation link the next time they sign in. To skip that for accounts you trust:

```sql
UPDATE "user" SET "emailVerified" = true WHERE email = 'you@example.com';
```

Do this for your own account *before* turning email on.

## 7. Verify the deployment

- [ ] `https://your-app/api/health` returns `{"status":"ok"}`
- [ ] You can sign up (and receive the email, if enabled), sign in, and sign out
- [ ] Create a workflow from a template, save it, press **Run**
- [ ] Add a Webhook trigger, copy its URL, and `curl -X POST` it with a JSON body
- [ ] A Schedule trigger's settings say **Active** (after the scheduler's first call)
- [ ] `/privacy` and `/terms` load and show your contact address
- [ ] Add an uptime monitor on `/api/health` (UptimeRobot, Better Stack, ...)

## Operating it

- **Backups:** Neon's free plan keeps only a few hours of point-in-time history. For real data, upgrade the plan or export regularly (`pg_dump` against the *direct*, non-pooled connection). Back up `CREDENTIALS_KEY` separately.
- **Pausing something noisy:** the **Live / Paused** switch in a workflow's header stops its webhook and schedule instantly.
- **Rotating `CRON_SECRET`:** change it in the host and in whatever calls the scheduler.
- **Rotating `CREDENTIALS_KEY`:** not supported in place; users re-enter their credentials.
- **Rotating `BETTER_AUTH_SECRET`:** signs everyone out.
- **Cost control:** AI calls are limited per account (12 chat requests a minute, 120 an hour), the public landing demo is limited per visitor and per day, and each account can send 20 emails an hour.

## Rolling back a workflow engine release

Check stored workflows before restoring an older runner. Earlier builds treat HTTP success and error outputs as ordinary connections. A successful request can execute **both** paths. A failed request can miss the recovery path completely.

1. Stop incoming triggers and scheduler callers. Block manual execution and wait for in-flight runs to finish. Pausing schedules alone does not prevent manual runs.
2. Preserve the current deployment, a database backup and the matching credentials key. Inventory workflows with HTTP error routing, retries or simulated steps. Check which runs have already produced external effects.
3. Prefer a forward fix that keeps the current runner. If rolling back is unavoidable, keep incompatible workflows isolated from every execution path. If that is impossible, keep execution offline.
4. Replay a successful request and a failed request with test destinations. Verify the exact branch and delivery count, then restore callers in stages. Never replay production deliveries just to check them.

## Checking dependencies before release

Use `npm ci` to install the versions in the lockfile. Run `npm audit` for the full dependency tree and `npm audit --omit=dev` for packages installed without development dependencies. The advisory database changes over time, so check both reports again before deploying. Review the lockfile diff and repeat the [offline checks](./README.md#offline-checks) and production build after updates.

## Known limits

- Scheduled runs are UTC only and at least 5 minutes apart.
- Revoked sessions stop working at the next server check. An open tab may still show the previous screen until it checks again.
- Workflows can query **Neon** databases only, and send email through **Resend** only.
