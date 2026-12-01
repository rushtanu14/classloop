# ClassLoop Payment Launch Runbook

Last updated: 2026-11-30

This runbook is for turning the existing ClassLoop Pro billing scaffold into a real, chargeable production path. The app can show pricing, open the Stripe Payment Link (with a server-created Checkout Session as fallback), listen for signed Stripe webhooks, update Supabase-owned entitlements, and open the Stripe customer portal. Charging real users still stays on hold until the live setup and proof steps below are complete.

## Current Status

- Free and Pro plan surfaces exist in the app.
- Pro is targeted at `$3.99/month` for unlimited sessions, online meeting capture, multi-device cloud sync, Filestack resource uploads, delivery proof, analytics, and exports. Cloud uploads and Filestack uploads are refused with 403 on the server for Free accounts.
- Pro unlock is server-owned. The UI should stay Free until `/api/profile` returns a Stripe-verified active Pro profile.
- Hosted demo accounts should not be upgraded.
- A temporary owner-only manual Pro grant exists for development and founder testing. It is not a scalable payment plan and should not be advertised.

## Code Contract

These are the payment paths the external setup must support:

- Account creation starts the Supabase cloud account and email-confirmation flow before billing. Checkout must not silently create or confirm a cloud account from the payment section.
- The app opens the configured Stripe Payment Link at `VITE_STRIPE_PAYMENT_LINK_URL` and appends the signed-in email plus Supabase user id as `prefilled_email` and `client_reference_id`.
- Handlers live in `server/backend/api/`. Vercel rewrites every `/api/*` request to `api/index.js`, which dispatches by route; `api/billing/webhook.js` is only a re-export kept for its raw-body config.
- `server/backend/api/billing/checkout.js` remains as the server-owned Checkout Session fallback using the first price in `STRIPE_PRO_PRICE_ID`, `CLASSLOOP_PUBLIC_URL` (required for the return URLs), the authenticated Supabase user, a Stripe customer, `client_reference_id`, and `supabaseUserId` metadata. It never changes the profile role and answers 409 when a subscription is already active.
- The legacy `api/billing/prepare-account` route has been removed; accounts are created and confirmed through the Supabase sign-up flow only.
- Hosted Checkout or Payment Link success should return to `#/billing?billing=success` when configured in Stripe.
- `server/backend/api/billing/webhook.js` verifies the raw Stripe body with `STRIPE_WEBHOOK_SECRET` and updates `classloop_profiles` for:
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded` (delayed bank payments such as ACH, SEPA and Bacs)
  - `customer.subscription.updated`
  - `customer.subscription.deleted`
  - `invoice.paid`
  - `invoice.payment_failed`
- The webhook grants or changes Pro only for subscriptions whose price is listed in `STRIPE_PRO_PRICE_ID`. While that variable is unset it answers 503 so Stripe retries; events for any other price are acknowledged with 200 and logged as `Stripe webhook ignored a subscription without a STRIPE_PRO_PRICE_ID price`.
- `server/backend/api/billing/portal.js` creates a Stripe customer portal session after a real Stripe customer exists.
- `server/backend/api/profile.js` returns the trusted billing profile used by the app to unlock or keep Pro gated.
- `src/cloud.ts` and `src/App.tsx` keep client-side billing state as display state only; client/local tampering should not unlock paid-only features.

## External Setup

### 1. Supabase

1. Create or select the production Supabase project.
2. Run `supabase/schema.sql` in the Supabase SQL editor. Deploys never apply it, so re-run it by hand after every schema change.
3. Keep Row Level Security enabled.
4. In Supabase Dashboard -> Authentication -> URL Configuration, set:
   - Site URL: `https://classloop-followup.vercel.app`
   - Redirect allow list:
     - `https://classloop-followup.vercel.app/#/billing?cloud=confirmed`
     - `http://127.0.0.1:5177/#/billing?cloud=confirmed`
     - `http://localhost:5177/#/billing?cloud=confirmed`
     - the `#/dashboard?cloud=confirmed` and `/?cloud=recovery` URLs for the same origins (full list in `supabase/README.md`)
5. Paste `supabase/email-templates/confirm-signup.html` into Authentication -> Email Templates -> Confirm signup.
6. Copy the project URL, anon key, and service role key. The service role key is server-only.

### 2. Stripe

1. Start in Stripe test mode.
2. Create a product named `ClassLoop Pro`.
3. Create a recurring monthly price for `$3.99/month`.
4. Create or confirm the Stripe Payment Link for that price and copy its URL into `VITE_STRIPE_PAYMENT_LINK_URL`.
5. Copy the recurring Price ID into `STRIPE_PRO_PRICE_ID`. It must be the price the Payment Link sells, or the webhook will ignore every purchase. When the price changes, put the new price first and keep the old ones (comma-separated) so existing subscribers still sync.
6. Copy the Stripe secret key into `STRIPE_SECRET_KEY`.
7. Configure the Stripe customer portal so users can cancel or manage the subscription.
8. Add a webhook endpoint for the deployed domain:
   - `https://classloop-followup.vercel.app/api/billing/webhook`
9. Subscribe the endpoint to:
    - `checkout.session.completed`
    - `checkout.session.async_payment_succeeded`
    - `customer.subscription.updated`
    - `customer.subscription.deleted`
    - `invoice.paid`
    - `invoice.payment_failed`
10. Copy the webhook signing secret into `STRIPE_WEBHOOK_SECRET`.

No publishable key, pricing table, or Buy Button variable is read by the app; the Upgrade button opens the Payment Link directly.

Do not mix test and live values. A test secret key, test Price ID, and test webhook secret must stay together. Live launch needs a live secret key, live Price ID, live webhook secret, and redacted `cs_live_...` Checkout Session proof.

### 3. Vercel

Add these values in the Vercel project settings for Production and any Preview environment used for billing tests:

```bash
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=

VITE_CLASSLOOP_PUBLIC_URL=https://classloop-followup.vercel.app
CLASSLOOP_PUBLIC_URL=https://classloop-followup.vercel.app

VITE_STRIPE_PAYMENT_LINK_URL=https://buy.stripe.com/7sY28qeT16Mh5wi0ZbeME00
STRIPE_SECRET_KEY=
STRIPE_PRO_PRICE_ID=
STRIPE_WEBHOOK_SECRET=
```

Redeploy after every environment variable change. Vercel env changes do not affect already-created deployments.

The project must build on Node.js 24.x, and `vercel.json` already sets the install command (`ELECTRON_SKIP_BINARY_DOWNLOAD=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci`); do not override either in the dashboard. Stripe Checkout and the customer portal are full-page navigations, so the CSP in `vercel.json` does not need Stripe origins; any new in-page fetch, script, or frame origin does.

## Verification

Run the focused local checks before touching live billing:

```bash
npm run build
npm run test:security
npm run test:entitlements
npm run test:stripe
```

For the hosted surface, run one of these depending on the target:

```bash
npm run test:web:local
npm run test:web
```

Manual Stripe test-mode walkthrough:

1. Open the deployed app with non-demo teacher credentials.
2. Go to Plan options.
3. Click Upgrade to Pro.
4. If ClassLoop says confirmation is required, click the resent confirmation email and retry Upgrade to Pro.
5. Complete the Stripe Payment Link checkout with a Stripe test card.
6. Return to `#/billing?billing=success`. Plan options checks the server profile automatically (up to five tries, 1.5 seconds apart) and shows `Payment confirmed. Pro is active.` once the webhook has landed. If it reports the payment is still pending, wait for the webhook and open `#/billing?billing=success` again.
7. Verify the plan label reads `Pro · Active`.
8. Verify Upload this device now works in the Cloud sync panel.
9. Verify online meeting capture and other Pro-only surfaces unlock.
10. Confirm Plan options changes `Upgrade to Pro` to `Unsubscribe`, then click it and verify the ClassLoop safety review explains paid-through access, Free-plan fallback, and workspace preservation without opening Stripe yet.
11. Choose `Keep Pro` and confirm no portal request occurs. Reopen the review, choose `Continue to Stripe`, and verify Stripe opens its final subscription-cancellation confirmation for that authenticated subscription.
12. Confirm a scheduled cancellation stores `subscription_status = canceling`, shows `Cancellation scheduled`, and keeps Pro through the server-reported paid-through date.
13. Complete or immediately end the test subscription and confirm `customer.subscription.deleted` changes `/api/profile` to Free, removes Pro access, and restores `Upgrade to Pro` without deleting workspace records.
14. Confirm included/manual Pro accounts show `Pro access included` instead of a broken Stripe cancellation action.
15. Confirm demo teacher/student accounts cannot enter a paid upgrade.

Evidence to save before live promotion:

- Redacted `cs_live_...` Checkout Session proof.
- Redacted Stripe webhook delivery showing a 2xx response.
- Redacted Supabase `classloop_profiles` row showing `plan_tier = pro` and `subscription_status = active`.
- Cancellation or failed-payment proof showing the app does not keep active Pro incorrectly.
- Browser screenshot of the billing page after webhook-confirmed Pro.

## Manual Or Founder Grants

The owner-only manual Pro grant is only for development and founder usage. It should not be the normal way to sell Pro.

Use manual grants only when all of these are true:

- The user is Rushil or another explicitly approved internal tester.
- The grant is temporary.
- The account is not a demo account.
- The account does not need Stripe customer portal access.
- The grant is documented as internal testing, not paid subscription proof.

For real users, use Stripe Checkout and signed webhook entitlements.

## Launch Gates

Paid Pro promotion remains on hold until all of these are true:

- Live Stripe Checkout creates a real `cs_live_...` session.
- Stripe webhook updates Supabase profile entitlements server-side.
- Billing portal cancellation or downgrade is proven.
- Failed-payment or past-due behavior is proven.
- Demo accounts stay blocked from upgrade.
- Clean-host installer evidence exists for each public desktop download.
- Public signup and real student-data handling have legal/privacy review or a controlled pilot agreement.

## Official References

- Stripe Checkout Session API: https://docs.stripe.com/api/checkout/sessions/create
- Stripe Payment Links: https://docs.stripe.com/payment-links
- Stripe webhook verification: https://docs.stripe.com/webhooks
- Stripe Customer Portal sessions: https://docs.stripe.com/api/customer_portal/sessions
- Supabase Auth redirect URLs: https://supabase.com/docs/guides/auth/redirect-urls
- Vercel environment variables: https://vercel.com/docs/projects/environment-variables
