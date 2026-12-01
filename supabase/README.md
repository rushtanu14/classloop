# ClassLoop Supabase Auth Setup

Use these settings for ClassLoop cloud accounts.

## Require signup confirmation

In Supabase Dashboard -> Authentication -> Providers -> Email, **Confirm email must remain enabled**.
ClassLoop creates the Supabase account first, then lets the person keep working in the local workspace while the
confirmation link is pending. Turning this setting off makes Supabase return an immediate session and skips the
confirmation email, which breaks ClassLoop's account-verification contract.

## Redirect URLs

In Supabase Dashboard -> Authentication -> URL Configuration:

- Site URL: `https://classloop-followup.vercel.app`
- Redirect URL allow list:
  - `https://classloop-followup.vercel.app/#/billing?cloud=confirmed`
  - `https://classloop-followup.vercel.app/#/dashboard?cloud=confirmed`
  - `http://127.0.0.1:5177/#/billing?cloud=confirmed` for local Playwright/dev checks
  - `http://127.0.0.1:5177/#/dashboard?cloud=confirmed` for local Playwright/dev account confirmation
  - `http://localhost:5177/#/billing?cloud=confirmed` for local browser checks
  - `http://localhost:5177/#/dashboard?cloud=confirmed` for local browser account confirmation
  - `https://classloop-followup.vercel.app/?cloud=recovery` for password-reset links
  - `http://127.0.0.1:5177/?cloud=recovery` and `http://localhost:5177/?cloud=recovery` for local password-reset checks

Billing confirmation uses the billing route. New-account signup, confirmation
resends, and account-email changes use the dashboard route. Password reset
emails return to `/?cloud=recovery` (a query string, not a hash route). If a
custom or preview origin is configured through `VITE_CLASSLOOP_PUBLIC_URL`,
add both of those exact hash routes for that origin too, plus its `/?cloud=recovery` URL.

If confirmation links open the wrong page or fail after clicking, the redirect URL is usually missing from this allow list. Supabase also recommends disabling email-link tracking in any external email provider because rewritten links can break auth verification.

## Confirm Signup Email

Paste `supabase/email-templates/confirm-signup.html` into Supabase Dashboard -> Authentication -> Email Templates -> Confirm signup.

Supabase sends this one template for every signup (teachers, students, and individual accounts on any plan), so it stays
plan-neutral: it says what the email is for, how to return to ClassLoop, and what to do if the link does not open
correctly. Editing the repository file changes nothing for users until it is pasted into the dashboard again.

## Apply the schema

Run `supabase/schema.sql` in the SQL editor after every schema update. The script is idempotent and now:

- removes legacy `accounts` and `billingProfile` fields from cloud workspace snapshots;
- rejects future direct database writes containing either of those top-level fields;
- routes all cloud workspace inserts and updates through the authenticated `/api/cloud-state` service-role boundary;
- supports teacher, student, and individual profiles;
- creates RLS-protected classes, memberships, publications, publication versions, and submissions, but revokes direct
  insert, update, and delete on them from `anon` and `authenticated` until an API uses them (the row policies stay so
  they can be reopened later: students limited to their own submissions in classes they belong to, review state reserved
  for the class teacher). These five tables are future schema: no app, API or desktop code reads or writes them today,
  and live sessions, publications and student submissions are stored in `classloop_workspace_state`;
- revokes direct inserts into `classloop_pilot_feedback`; `/api/feedback` writes it with the service role;
- forces `no_training_on_student_data` to stay true with a check constraint after setting any existing `false` rows to true;
- leaves hosted recap email disabled for every profile by default.

### IPv4-safe migration path

Do not point an IPv4-only runner at the direct `db.<project-ref>.supabase.co:5432` endpoint. Supabase serves that direct endpoint over IPv6 unless the project has the IPv4 add-on, so a command such as `supabase db push` can time out before authentication.

Use the Supabase SQL Editor or managed migration API for this repository's schema. If a CLI-only workflow is required, copy the **Session pooler** connection string from the project's **Connect** panel instead: it uses the shared `aws-<region>.pooler.supabase.com:5432` host, the `postgres.<project-ref>` user, and TLS. Keep that URL and its password out of the repository, shell history, and `VITE_*` variables.

Local account password hashes and billing entitlements must never be copied into `classloop_workspace_state`.
Authenticated clients cannot directly create profile rows and may update only
the `no_training_on_student_data` privacy preference on their own existing
profile, and the check constraint only accepts `true`. Role, billing, Stripe, subscription, and hosted-email-delivery columns
remain server-owned and are changed only by service-role APIs, verified
webhooks, or an administrator.

## Grant hosted recap email

The shared SMTP/Gmail sender is a controlled-pilot capability. After verifying the teacher and school authorization, an administrator may enable one profile in the SQL editor:

```sql
update public.classloop_profiles
set email_delivery_enabled = true,
    updated_at = now()
where email = 'verified-teacher@example.com'
  and role = 'teacher';
```

The API also requires a confirmed Supabase email and verifies that the authenticated email owns the published session. Disabling the flag immediately blocks future hosted sends.
