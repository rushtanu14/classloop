# ClassLoop

ClassLoop turns messy learning records and meeting notes into clear follow-through. It can be used by teachers, tutors, club leads, workshop facilitators, students reviewing their own meetings, and anyone who needs next steps from a transcript or notes. The deepest workflow is built for teachers: class transcripts, notes, rosters, and links become teacher-reviewed student follow-ups.

Teachers get a clean review workflow after class. Students get a simple dashboard with the recap, tasks, resources, due dates, and completion check-ins meant for them.

Live site: https://classloop-followup.vercel.app

## Why ClassLoop

Everyone has the same follow-through problem after a live session: notes are messy, decisions are scattered, links disappear, and next steps stay vague. ClassLoop should be easy to understand as a general follow-through workspace, while staying especially valuable for teachers.

Teachers already know what happened in class, who participated, who missed something, and what needs to happen next. The hard part is turning that memory into clear follow-up for every student.

ClassLoop helps with that after-class cleanup:

- Import a Zoom-style transcript, notes, roster, and links.
- Review the generated class recap, tasks, resources, and participation signals.
- Publish student-specific follow-ups only after teacher approval.
- Give students clear next steps without making the teacher rebuild context by hand.
- Track completion and private support signals in one place.

## Launch Focus

Lead with the broad promise: ClassLoop helps people turn messy session inputs into usable follow-through. Then make the teacher wedge unmistakable: teachers get review, roster matching, student-specific previews, publishing, completion, and private support signals that generic meeting-note tools do not provide.

This keeps the first impression accessible to everyone while still making the strongest product story teacher-specific.

## What It Does

### For Everyone

- Paste meeting notes, transcript snippets, decisions, resources, questions, and due dates.
- Turn messy session context into a recap, task list, resources, and owner-friendly follow-through.
- Keep personal meeting minutes separate from classroom rosters, student publishing, and teacher analytics.
- Use the hosted sample demo to understand the workflow before using real data in the desktop app or configured account path.

### For Teachers

- Import transcripts, pasted notes, rosters, and resource links.
- Use CSV roster import/export and saved roster templates.
- Review matched speakers, unmatched participants, action items, resources, and follow-ups.
- Upload an explicitly approved, already-shareable PDF/TXT/Markdown resource through Filestack only after secure hosted credentials, teacher cloud sign-in, and the private ClamAV gate are configured and live-verified. Malware, stale definitions, and scanner outages block sharing; the release flag remains off meanwhile.
- Search Wikipedia and Open Library by a teacher-entered topic, review the results, and explicitly add useful free resources without sending transcripts, rosters, notes, or student details.
- Edit the class recap before anything is published.
- Preview what each student will see.
- Publish approved follow-ups.
- Track participation, quiet students, missed-session catch-up, overdue work, and completion.
- Export session reports as print, JSON, or CSV-friendly records.

### For Students

- See a personalized recap for the latest class.
- View assigned tasks, resources, and due dates.
- Mark work complete with an optional note or file link.
- See teacher-reviewed completion status.
- Keep follow-up work separate from teacher-only analytics.

### For Individual Meeting Notes

- Create an individual account for paste-only personal meeting minutes.
- Generate a personal recap, resources, questions, and tasks from plain meeting notes.
- Track task status and due-date text across saved personal meetings.
- Use separate personal navigation and local persistence from teacher/student classroom data.

### For Hosted And Mobile Use

- Public landing pages for features, screenshots, docs, privacy, terms, EULA, support, and downloads.
- Hosted web demo with sample teacher and student accounts.
- Installable PWA shell with manifest, service worker, app icons, and Add to Home Screen flow.
- Supabase-backed hosted account and email confirmation, plus Pro multi-device cloud sync.
- Cloud snapshots exclude local account password hashes and server-owned billing entitlements.
- Hosted recap email is disabled by default and requires a confirmed teacher account plus an administrator grant.
- Stripe Payment Link Pro subscription, with a server-side Checkout Session fallback and webhook-owned entitlements.
- External provider integration scaffolding is developer-only and excluded from normal product UI until each exact workflow passes authenticated end-to-end release verification.

## Demo Accounts

Teacher:

```text
teacher@classloop.demo
classloop-teacher
```

Student:

```text
maya@classloop.demo
classloop-student
```

## Demo Path

1. Open the hosted site or run the desktop app.
2. Sign in as the sample teacher.
3. Import or review a class session.
4. Generate a draft and review the recap, tasks, resources, and student follow-ups.
5. Publish the session.
6. Switch to the student view and mark a task complete.
7. Return to the teacher view to review completion and analytics.

## Controlled Pilot Packet

Use [docs/public-beta-packet.md](docs/public-beta-packet.md) as an internal pilot handoff for teacher onboarding, the alpha script, release notes, support FAQ, download links and fallbacks, the short launch announcement, and the verification checklist before inviting a real teacher. Do not publish a public beta route or broad tester signup page.

## Product Requirements

Use [docs/classloop-prd.md](docs/classloop-prd.md) as the current PRD for launch positioning, user stories, teacher-specific depth, non-goals, and acceptance criteria.

## Run Locally

Requirements:

- Node.js 24.x (`package.json` `engines`; CI and Vercel builds use Node 24)
- npm

`dist/` is build output and is not tracked. `./run.sh` and every `npm run package:*` command build it first; run `npm run build` yourself before `npm start`.

Start the desktop app:

```bash
./run.sh
```

On macOS, this builds the local Swift app bundle and opens `release/swift-mac-arm64/ClassLoop.app` directly from this checkout.

Start the browser dev server:

```bash
./run.sh --dev
```

Validate launcher setup:

```bash
./run.sh --check-env
```

Install or repair dependencies directly:

```bash
npm run bootstrap
```

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 18 |
| Language | TypeScript 5 |
| macOS desktop | SwiftUI + WebKit |
| Windows/Linux desktop | Electron 41 |
| Build | Vite 6 |
| Icons | Lucide React |
| Styling | CSS |
| Hosted shell | Vercel PWA |
| Hosted auth/sync scaffold | Supabase |
| Billing scaffold | Stripe Checkout |

## Project Structure

```text
src/
  App.tsx        App(): boot, auth, routing, and persistence
  app/           Shared UI types, helpers, and small components
  features/      Pages and flows grouped by feature area
  cloud.ts       Hosted auth, sync, and billing helpers
  data.ts        Transcript, roster, resource, and follow-up parsing
  types.ts       Core ClassLoop domain types
  styles.css     Ordered @imports of the styles/ partials
  styles/        Product styling
desktop/
  main.cjs       Electron main process for Windows/Linux and legacy Mac fallback
macos-swift/
  ClassLoopSwift Swift macOS app and package scripts
api/
  index.js       Single Vercel function: /api/* is rewritten here and dispatched by route
  *.js           One-line re-exports of the server/backend/api handlers
server/backend/api/
  billing/       Stripe checkout, portal, webhook, and entitlement routes
  cloud-state.js Hosted workspace sync route (Pro uploads, 409 on version conflicts)
  feedback.js    Product feedback route
  profile.js     Hosted profile and entitlement route
supabase/
  schema.sql     Tables, grants, and RLS policies (apply by hand in the SQL editor)
services/
  clamav-scanner Self-hosted malware gateway for Filestack uploads
public/
  manifest.webmanifest
  sw.js
tests/
  browser/       Playwright product and accessibility tests
```

## Pricing

**Paid plans are turned off: ClassLoop is free for everyone.** With the default build every signed-in account gets every feature below (unlimited sessions, online meeting capture, cloud sync uploads, Filestack uploads, delivery proof, analytics and exports), no pricing or upgrade screen shows, and `/api/billing/checkout` and `/api/billing/portal` answer 404. The Stripe code is kept so paid plans can come back: set `VITE_CLASSLOOP_BILLING=on` (browser build) and `CLASSLOOP_BILLING=on` (server) to restore the Free/Pro split described here.

- Free: 1 generated session per day, transcript import, student accounts, controlled-pilot recap email delivery, CSV roster tools, and local encrypted storage. Free accounts can download or delete an existing cloud copy but not upload to it.
- Pro: `$3.99/month` for unlimited generated sessions, online meeting capture, multi-device cloud sync (the server rejects cloud uploads from Free accounts), Filestack resource uploads, delivery proof, private analytics, and JSON/CSV/print report exports.
- School/team later: per-teacher seats with SSO, retention controls, audit/export, admin policy, and reviewed student-data agreements.

ClassLoop should follow a Granola-style business shape without copying meeting-note pricing exactly: give teachers enough Free value to trust the workflow, charge when it becomes a weekly habit, and avoid per-minute transcript pricing so long classes do not feel punished.

## Privacy And Safety

ClassLoop is designed around teacher review and student privacy.

- Teachers approve before publishing.
- Students see their own follow-ups, not teacher-only analytics.
- Analytics are private support signals, not public rankings.
- Local desktop state is encrypted with ClassLoop local storage keys.
- Hosted sync uses account-scoped state and server-owned billing entitlements, and refuses to overwrite a newer cloud copy without asking.
- Terms, Privacy Policy, EULA, Support, and Download pages are included in the hosted app.

## Testing

Run the core checks:

```bash
npm run build
npm run test:security
npm run test:import
npm run test:cloud
npm run test:entitlements
npm run test:browser
npm run test:web
```

Useful focused checks:

```bash
npm run validate:parser
npm run validate:parser:online
npm run validate:parser:ai
npm run test:web:local
npm run test:stripe
npm run test:swift:mac
npm run test:desktop:state
npm run test:desktop:first-run
npm run test:release:distribution
npm run drill:incidents
```

Parser validation uses a synthetic Zoom VTT/chat stress fixture with greetings, reactions, technical interruptions, private chat, bot messages, misleading task chatter, and non-instructional links. `validate:parser:online` additionally checks the parser against a fetched public Zoom `chat.txt` export without committing that third-party content. `validate:parser:ai` uses the free local Ollama model `qwen3:1.7b` as an advisory structured-output judge; install that model locally or override it with `CLASSLOOP_PARSER_AI_MODEL`. No transcript is sent to a hosted model, and deterministic expectations remain the release gate.

The test suite covers import parsing, noisy transcripts and rosters, teacher/student workflows, individual meeting minutes, workspace isolation, hosted sync states, Free/Pro boundaries, Stripe-owned entitlement updates, desktop encrypted state, mobile/PWA readability, accessibility, user-visible errors, Swift macOS packaging, and release checks.

## Desktop Packaging

All desktop packaging commands run `npm run package:prepare` first. That rebuilds the shared Vite `dist/` output and verifies that macOS, Windows, Linux, and the Swift macOS app are wired to that same local build, so local changes are not left behind in one platform version.

Build the Apple silicon Swift macOS package:

```bash
npm run package:mac
```

`npm run package:mac` now builds the native Swift macOS app bundle, DMG, and ZIP.

Run the Swift macOS app against the local web build:

```bash
npm run swift:mac:run
```

Build the legacy Electron macOS package only if you need a rollback comparison:

```bash
npm run package:mac:electron
```

Build Windows or Linux packages:

```bash
npm run package:win
npm run package:linux
```

Build every desktop target from the same prepared local source when the host has the required platform tooling:

```bash
npm run package:all
```

Generate checksums:

```bash
npm run release:checksums
```

## Environment Setup

Use `.env.example` as the checklist for optional hosted services.

For the full Stripe, Supabase, and Vercel payment setup checklist, use [docs/classloop-payment-launch-runbook.md](docs/classloop-payment-launch-runbook.md). Paid Pro promotion should stay on hold until the runbook's live checkout, webhook entitlement, cancellation, and demo-account-blocking proof is current.

For the optional teacher-only Filestack resource uploader, use [docs/filestack-resource-uploads.md](docs/filestack-resource-uploads.md) and the self-hosted [ClamAV gateway](services/clamav-scanner/README.md). Keep it disabled until clean-file, EICAR, outage, and final-read probes pass against the exact deployment. VirusTotal's free Public API remains ineligible and would disclose files into a shared threat corpus. Mailboxlayer also remains disabled because its free plan lacks HTTPS; ClassLoop keeps local syntax validation and Supabase ownership confirmation instead.
Common hosted variables:

```bash
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=

# Paid plans stay off unless both are "on"; the Stripe variables below only matter then.
VITE_CLASSLOOP_BILLING=
CLASSLOOP_BILLING=
VITE_STRIPE_PAYMENT_LINK_URL=https://buy.stripe.com/7sY28qeT16Mh5wi0ZbeME00
STRIPE_SECRET_KEY=
STRIPE_PRO_PRICE_ID=
STRIPE_WEBHOOK_SECRET=

CLASSLOOP_PUBLIC_URL=
CLASSLOOP_FEEDBACK_NOTIFY_EMAIL=

FILESTACK_API_KEY=
FILESTACK_APP_SECRET=
FILESTACK_SECURITY_ENABLED=false
CLASSLOOP_MALWARE_SCANNER_URL=https://scanner.example.com/scan
CLASSLOOP_MALWARE_SCANNER_TOKEN=
VITE_CLASSLOOP_FILESTACK_UPLOAD_ENABLED=false
```

Keep server-only secrets in Vercel or local environment files. Do not commit real credentials. Set `FILESTACK_SECURITY_ENABLED=true` only after enabling Security in the Filestack Developer Portal.

## Operator Notes

Changes from the 2026 remediation that affect setup and deployment:

- **Node 24.** `package.json` pins `engines.node` to `24.x` and CI runs Node 24. Set the Vercel project's Node.js version to 24.x.
- **Vercel install command.** `vercel.json` sets `installCommand` to `ELECTRON_SKIP_BINARY_DOWNLOAD=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci`, so hosted builds skip the Electron and Playwright downloads. Do not override it in the dashboard.
- **`dist/` is untracked.** Build before packaging or launching Electron: `npm run package:*` runs `npm run package:prepare` (build plus package-sync check), and `./run.sh` builds when needed. A fresh clone has no `dist/`.
- **Installers need the Supabase build values.** `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are baked into `dist/` at build time, so they must be in the environment or `.env.local` when you run `npm run package:*`. Without them the desktop app still works but shows "Cloud sync unavailable" (the v0.1.1 installers shipped that way); `package:prepare` prints a warning.
- **Billing is off by default.** Leave `VITE_CLASSLOOP_BILLING` and `CLASSLOOP_BILLING` unset and everything is free: no Stripe variables are needed, cloud and Filestack uploads accept every signed-in account, and checkout and portal answer 404. Set both to `on` (and redeploy, since the `VITE_` value is baked into the build) to restore paid plans; the Stripe notes below apply only then. The Stripe webhook keeps running either way so existing subscriptions stay accurate if billing is turned back on.
- **Stripe price check.** `STRIPE_PRO_PRICE_ID` must contain the price behind `VITE_STRIPE_PAYMENT_LINK_URL`. It may list several comma-separated prices (the first is used for new Checkout Sessions; keep retired prices so old subscribers still downgrade). The webhook answers 503 while it is unset, and acknowledges but ignores subscriptions on any other price, logging `Stripe webhook ignored a subscription without a STRIPE_PRO_PRICE_ID price`.
- **Content-Security-Policy.** `vercel.json` sends a CSP on every non-API route. It allows `'self'`, Supabase (`https://*.supabase.co`, `wss://*.supabase.co`), and `https://www.filestackapi.com` for `connect-src`, and HTTPS images. Add any new browser-side origin (for example a `VITE_CLASSLOOP_PRODUCT_FEEDBACK_URL` on another host) to that header before deploying.
- **Supabase schema.** `supabase/schema.sql` is applied by hand in the Supabase SQL editor; deploying the app does not run it. Re-run it to pick up the no-training check constraint, the revoked direct writes on class, publication, submission, and pilot-feedback tables, and the other changes listed in [supabase/README.md](supabase/README.md). Add the `/?cloud=recovery` password-reset redirect to the Supabase allow list.
- **Cloud sync conflicts.** `PUT /api/cloud-state` only replaces the version the device last read (`expectedUpdatedAt`) and answers 409 when another device saved first. The app then asks before overwriting; choose Download cloud copy to keep the other device's work. Sensitive cloud writes are never queued for offline replay.
- **Pro-only cloud sync and uploads (billing on only).** Cloud workspace uploads and Filestack resource uploads require a server-verified Pro profile and answer 403 for Free accounts. Downloading or deleting an existing cloud copy (Plan options → Delete cloud copy) stays available to every signed-in account, including after a downgrade.
- **MCP post tool.** The local MCP tool `classloop_prepare_classroom_post` is now provider-neutral ("Prepare Class Post"): it builds an announcement, assignment, or material draft for the teacher to copy and never posts anywhere. Outside `local` redaction mode, student ids are pseudonyms that change when the MCP server restarts.

## What Is Next

- Real teacher pilot sessions with redacted classroom data.
- Live Stripe checkout and webhook entitlement proof, only if paid plans are turned back on.
- Clean-host installer verification for public desktop downloads.
- Authenticated end-to-end verification for provider connection, preview, import, reconnect, and failure recovery before any integration becomes public.
- More onboarding polish for teachers and students.
- More accessibility testing with real assistive-tech usage.
