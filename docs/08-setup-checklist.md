# Setup checklist (things only Arunav can do)

Use the project Gmail for every sign-up. All free tiers.

1. **GitHub repo**: create `weblaze/veriho` (was `weblaze/tensor`) and push this folder. Note: `docs/` contains internal business details (partners' discussion, costs, staff names). Done: public repo; `docs/01` and `docs/05` are git-ignored and kept only locally.
2. **Supabase**: project `tensor` already exists in the "Ops Tracker" org. Copy the **secret key** from Dashboard → Project Settings → API Keys into `.env.local` as `SUPABASE_SECRET_KEY`. Connect the Supabase MCP server in Claude Code so agents can run migrations.
3. **WhatsApp** (Meta developer account): follow *WhatsApp* in `docs/09-run-and-deploy.md`. Start on Meta's free test number; the business number moves over later.
4. **Gemini key**: aistudio.google.com → sign in → Get API key → `GEMINI_API_KEY`.
5. **Cloudflare**: sign up with Gmail; agents will run `wrangler login` (opens your browser) and deploy. Fallback: Vercel with Gmail/GitHub login.
6. Pick `OFFICE_PIN` and random strings for `WHATSAPP_VERIFY_TOKEN` and `CRON_SECRET`.
7. After deploy: set `APP_URL`, set the WhatsApp webhook in the Meta app, and ask the lead agent to create the pg_cron job.
8. For the demo: two phones linked on WhatsApp (one as Supervisor 1, one as the doctor), using the links on `/people`. With the test number, both must be added as recipients in the Meta dashboard.
