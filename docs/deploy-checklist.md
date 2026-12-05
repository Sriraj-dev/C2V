# Deploy checklist: env keys and webhooks

What to change once the bot is on Google Cloud Run and the dashboard is on Vercel. The step-by-step commands are in
`runbook.md` (§4 Cloud Run, §5 Meta, §6 Cashfree, §6a daily job, §7 smoke test). Written 2026-12-05; the number,
display name, Flows, templates, slash menu and icebreakers are already live on the real number.

## Status (2026-12-05)

- Bot deployed: GCP project `customer2vendor`, service `c2v-bot`, region `asia-south1`,
  **`https://c2v-bot-727515925979.asia-south1.run.app`**. Secrets in Secret Manager; `PUBLIC_BASE_URL` set;
  still on **sandbox** Cashfree keys. The default compute service account needed `roles/cloudbuild.builds.builder`
  (new projects don't grant it).
- Daily job `subscription-charges` created (09:00 IST).
- Dashboard deployed on Vercel: **`https://c2v-admin-dashboard.vercel.app`** (`C2V_API_URL` and `PUBLIC_APP_URL` set;
  both must be full `https://` URLs, and Vercel needs a redeploy after any env change).
- 2026-12-06: redeployed as revision `c2v-bot-00004` with all of #37-#42 and the form IDs `order_v7` / `subscribe_v6`.
- Database: staying on the current Supabase database (no move to a client database); migrations up to 0018 are applied.
- Not done yet: switch the WhatsApp number's webhook (wait for the user's go), Cashfree production keys +
  subscriptions webhook (Cashfree business verification still pending as of 2026-12-06).

## Order

1. Deploy the bot (runbook §4) and note its address, e.g. `https://c2v-bot-xxxx.a.run.app`.
2. Set `PUBLIC_BASE_URL` to that address and redeploy (runbook §4 step 6).
3. Deploy the dashboard on Vercel with `C2V_API_URL` set to the bot's address.
4. Point the webhooks at the new server (below), then create the daily job.
5. Smoke test on a real phone (runbook §7): order, pay, out for delivery, delivered, subscribe.

## Bot (Cloud Run)

Start from `.env.prod`. Secrets go in Secret Manager (runbook §4 step 2), the rest as env vars.

| Key | Value | Change at deploy? |
|---|---|---|
| `PUBLIC_BASE_URL` | The Cloud Run address. Used for the Cashfree payment webhook, the AutoPay pages and links | **Yes** |
| `CASHFREE_ENV` | `production` | **Yes** |
| `NUTRIFARM_CF_APP_ID` (secret) | The client's live Cashfree App ID | **Yes** |
| `NUTRIFARM_CF_SECRET` (secret) | The client's live Cashfree secret key | **Yes** |
| `JOBS_SECRET` (secret) | A long random value (`openssl rand -base64 32`); Cloud Scheduler sends it as `x-jobs-secret` | **Yes** (new) |
| `NODE_ENV` | `production` | **Yes** |
| `DATABASE_URL` (secret) | The client's Supabase database, if moved to it (client checklist); `postgres` role | If moved |
| `META_APP_SECRET` (secret) | Unchanged | No |
| `META_VERIFY_TOKEN` (secret) | Unchanged (also typed into the number's webhook setting) | No |
| `NUTRIFARM_WA_TOKEN` (secret) | Unchanged | No |
| `GRAPH_API_VERSION` | Unchanged (`v23.0`) | No |
| `NUTRIFARM_WA_PHONE_NUMBER_ID`, `NUTRIFARM_WABA_ID` | Unchanged (already the real number) | No |
| `NUTRIFARM_ORDER_FLOW_ID`, `NUTRIFARM_SUBSCRIBE_FLOW_ID` | `order_v7` `1439452485926130`, `subscribe_v6` `1714165046929889` (published 2026-12-06, with product pictures; backup without them: `order_v6` `2289119938301388`, `subscribe_v5` `1472728531713251`; set together with the redeploy) | **Yes** |
| `LOG_LEVEL` | `info` | No |
| `PORT` | Don't set; Cloud Run sets it | No |

## Dashboard (Vercel)

| Key | Value |
|---|---|
| `C2V_API_URL` | The bot's Cloud Run address (same as `PUBLIC_BASE_URL`), no trailing slash |
| `PUBLIC_APP_URL` | The dashboard's own Vercel address; used to build delivery partner links |

## Webhooks and jobs to point at the new server

| Where | Set to | Note |
|---|---|---|
| WhatsApp, **the phone number's** webhook | `https://<run-url>/webhooks/whatsapp`, verify token = `META_VERIFY_TOKEN` | Number level only. **Never change the C2V app-level webhook** (the live OMS). |
| Cashfree production dashboard → Developers → Webhooks (subscriptions) | `https://<run-url>/webhooks/cashfree` | Same address as payments; the bot tells them apart. Same webhook version as the test account. |
| Cashfree one-time payments | Nothing to set | The bot puts `PUBLIC_BASE_URL/webhooks/cashfree` into every payment link itself. |
| Cloud Scheduler, daily 09:00 IST | `POST https://<run-url>/jobs/subscription-charges` with header `x-jobs-secret: <JOBS_SECRET>` | Runbook §6a |

## Cloud Run notes (scale to zero)

- Deployed with `--min-instances 0`: when no requests come in for a while (about 15 minutes), Cloud Run stops the
  instance and we pay nothing. The next request starts one again (a cold start, about 1–3 seconds). WhatsApp and
  Cashfree wait for that, so customers only notice a short delay on the first message after a quiet spell.
- Default billing is per request: CPU is only given while a request is being handled. The bot finishes its work
  before replying to webhooks, so this is safe. The one background task (a same-day subscription charge after a
  late "out for delivery") is retried by the next morning's daily job if it stalls.
- `--max-instances 2` caps the cost if something floods the server.
- If cold starts ever bother customers, set `--min-instances 1` (always one instance warm; costs more, roughly a
  few hundred rupees a month at the smallest size).
