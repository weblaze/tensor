# Run, test and deploy

## Run locally

```bash
npm install
cp .env.example .env.local     # then fill in values (see below)
npm run dev                    # http://localhost:3000, office PIN from OFFICE_PIN
```

No Supabase key yet? Set `TENSOR_FIXTURE=1` in `.env.local`. The app then runs on in-memory demo data (four sample sites), dates relative to today. Changes last until the dev server restarts. Fixture mode is ignored in production builds.

### WhatsApp

VeriHO talks to people through the WhatsApp Cloud API (Meta). The free Meta **test number** works for building and demos: it can message up to five phone numbers you add in the Meta dashboard.

1. developers.facebook.com → **Create app** → type *Business* → add the **WhatsApp** product.
2. WhatsApp → **API Setup**: note the test number's **Phone number ID** and the number itself, and under *To*, add and verify the phones that will use VeriHO (up to 5).
3. Create a long-lived token: business.facebook.com → Settings → **System users** → add one (Admin) → **Generate token** for this app with `whatsapp_business_messaging` and `whatsapp_business_management`. (The 24-hour token on the API Setup page works for a quick try.)
4. App settings → Basic → **App secret**.
5. Put them in `.prod-secrets.json` (`WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_NUMBER` digits only, `WHATSAPP_APP_SECRET`, plus a random `WHATSAPP_VERIFY_TOKEN`) and upload them with `npx wrangler secret bulk .prod-secrets.json`.
6. WhatsApp → **Configuration** → Webhook: callback URL `<APP_URL>/api/whatsapp`, verify token = `WHATSAPP_VERIFY_TOKEN` → Verify and save → **Manage** → subscribe to `messages`.

Meta can't reach localhost; test WhatsApp on the deployed app (or through a tunnel such as `cloudflared tunnel`).

**The 24-hour rule.** VeriHO may message a person for free only within 24 hours of their last message to it (the first 1,000 such replies a month are free). Supervisors and doctors write to VeriHO, so their replies always go out. Outside the window WhatsApp needs paid message templates, which the prototype doesn't use: alerts and reminders that can't be sent are listed under Settings → Messages as *Not sent*, and the doctor's report has **Send from my WhatsApp**, which opens the coordinator's own WhatsApp with the message typed in.

**Moving to the real business number** later: WhatsApp → API Setup → Add phone number. The number must not be on the WhatsApp or WhatsApp Business app (delete it there first), and a payment method is needed once business-initiated templates are used.

### Checks

```bash
npm run typecheck
npm run build
npm test            # unit tests (also run by GitHub Actions on every push)

```

## Environment

| Name | Where | Notes |
|---|---|---|
| `SUPABASE_URL` | secret | `https://<project-ref>.supabase.co` |
| `SUPABASE_SECRET_KEY` | secret | Supabase → Project Settings → API Keys → secret key. Server only. |
| `WHATSAPP_TOKEN` | secret | Meta system-user token with WhatsApp permissions |
| `WHATSAPP_PHONE_NUMBER_ID` | secret | WhatsApp → API Setup |
| `WHATSAPP_NUMBER` | secret | VeriHO's number, digits with country code; used in wa.me links |
| `WHATSAPP_APP_SECRET` | secret | App settings → Basic; checks webhook signatures |
| `WHATSAPP_VERIFY_TOKEN` | secret | Any random string, also entered in the Meta webhook settings |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | secret / var | Optional. Without it, keyword rules sort updates and voice notes are not transcribed. |
| `OFFICE_PIN` | secret | Shared office passphrase. Production refuses fewer than 10 characters; 5 wrong tries lock login for 15 minutes |
| `SESSION_SECRET` | secret | Random string that signs login cookies |
| `PASSPHRASE_PEPPER` | secret | Random string mixed into every stored passphrase hash. Never change it: changing it makes every personal passphrase stop working (the office would have to set new ones) |
| `CRON_SECRET` | secret | Bearer token for `/api/cron` |
| `APP_URL` | secret | Public URL, used in doctor report links |
| `DEMO_MODE` | var | `1` only with `TENSOR_FIXTURE=1` locally: shows the Demo badge and allows Reset demo data. `0` in production |
| `TENSOR_FIXTURE` | dev only | `1` = in-memory demo data |

## Deploy to Cloudflare Workers (free)

Secrets live in `.prod-secrets.json` (git-ignored, generated locally; it holds the office passphrase).

```bash
npx wrangler login                              # opens the browser once
npx wrangler secret bulk .prod-secrets.json     # uploads every secret
npm run deploy
```

Add `APP_URL` (the `https://veriho-tdm.<account>.workers.dev` URL from the deploy output, or the client subdomain such as `https://tdm.veriho.<tld>`) to `.prod-secrets.json`, upload it with `npx wrangler secret bulk .prod-secrets.json` and deploy again.

### Database for production

Apply `supabase/migrations/20261106000000_prod_hardening.sql`, then start clean:

```sql
select reset_to_production();   -- removes demo projects and doctors, keeps templates and staff,
                                -- issues fresh link codes, turns demo mode off
```


The bundle is about 1.3 MB gzipped, under the 3 MB Workers free limit.

### After deploy

1. Set up the WhatsApp webhook (see *WhatsApp* above).

2. Schedule the hourly checks with Supabase `pg_cron` + `pg_net`. Run once in the Supabase SQL editor, with the real URL and `CRON_SECRET`:

   Production is already set up (job `veriho-hourly`). For a new environment, after the `cron_extensions` and `advisor_fixes` migrations:

   ```sql
   select vault.create_secret('<CRON_SECRET>', 'tensor_cron_secret');

   select cron.schedule('veriho-hourly', '5 * * * *', $$
     select net.http_post(
       url := 'https://veriho-tdm.<account>.workers.dev/api/cron',
       headers := jsonb_build_object(
         'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'tensor_cron_secret'),
         'Content-Type', 'application/json'
       ),
       body := '{}'::jsonb,
       timeout_milliseconds := 30000
     );
   $$);
   ```

   Each run is safe to repeat: alerts, escalations and reports are sent once. The doctor report goes from 9 PM India time; quiet-site reminders from 6 PM.

3. Link each person's phone from the People screen: send them their WhatsApp link, which opens a chat with VeriHO with `START CODE` typed in. Each code works once.

## Fallback host

Vercel Hobby works with no code changes (`vercel deploy`), but its terms say non-commercial use only. Use it only if Cloudflare blocks the demo.
