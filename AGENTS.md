# ClassLoop Agent Instructions

## Project Overview

ClassLoop is a desktop and mobile-web classroom follow-up platform (React web UI inside a Swift macOS app, an Electron app for Windows/Linux, and a hosted PWA shell) that transforms messy class inputs—transcripts, notes, rosters, and resource links—into structured teacher review workflows and student-facing follow-up dashboards.

**Naming**: ClassLoop is the current product name and should appear consistently across product, app, website, billing, release, and support surfaces.

**Core value**: Teachers import a Zoom transcript + class roster → ClassLoop auto-extracts participation events, identifies students who need catch-up, generates action items, and publishes personalized student follow-ups with tasks, resources, and due dates.

**Product ambition**: ClassLoop should feel as effortlessly useful as Granola-style meeting memory, but broader and more helpful for education: not just notes, but a classroom continuity layer that saves teachers time and gives every student clear next steps.

**Tech Stack**: SwiftUI + WebKit (macOS desktop), Electron (Windows/Linux desktop and legacy Mac fallback), React 18, TypeScript, Vite (build), plain CSS, node test scripts + Playwright (tests). Node.js 24.x is required (`package.json` engines; CI uses Node 24).

**Branch policy**: `main` is the only active product branch.

## Quick Commands

| Task | Command |
|------|---------|
| **Run desktop app** | `./run.sh` |
| **Dev server** | `npm run dev` |
| **Build** | `npm run build` (writes `dist/`, which is not tracked; build before packaging or `npm start`) |
| **Test import flow** | `npm run test:import` |
| **Browser tests** | `npm run test:browser` |
| **Hosted web test** | `npm run test:web` |
| **Package macOS app** | `npm run package:mac` |
| **Package Windows app** | `npm run package:win` |
| **Package Linux app** | `npm run package:linux` |
| **Unit/security suites** | `npm run test:unit` |
| **Lint/type check** | `npm run lint` (TypeScript type check; no ESLint) |

**Demo Accounts**:
- Teacher: `teacher@classloop.demo` / `classloop-teacher`
- Student: `maya@classloop.demo` / `classloop-student`
- Hosted Vercel demo should use sample accounts only. Do not enable custom account creation in the hosted demo; users create durable accounts in the downloaded desktop app.
- Sample/demo account changes must be ephemeral and clearly bannered as unsaved demo data.
- Public landing pages are routed at `#/features`, `#/screenshots`, `#/docs`, `#/privacy`, `#/terms`, `#/eula`, `#/support`, and `#/download`; do not collapse them back into one scroll-through page.
- Public landing downloads support macOS, Windows, and Linux through the tiny `public/classloop-downloads.json` manifest. Keep installer binaries outside Vercel Blob (GitHub Releases, Cloudflare R2, S3, or another large-file host instead) so Vercel only handles the web/PWA shell and APIs. If a URL is missing, the UI should say that installer is still being packaged rather than pretending the download works. macOS public downloads and `npm run package:mac` are Apple silicon arm64 only; Windows and Linux packaging may keep x64 and arm64 where Electron Builder supports it. Linux public downloads should default to AppImage; only offer `.deb` packages after building them on a Linux host with `npm run package:linux:deb` and passing release verification.
- Hosted mobile access is through the Vercel PWA shell: keep `public/manifest.webmanifest`, `public/sw.js`, mobile meta tags, and the landing/download-page "Add to phone" flow working.

## Free-First External Services Policy

Keep external services free-first and narrow:

- Email should work with a Gmail account the user owns, including a no-reply-like account such as `classloop.noreply@gmail.com`. Do not imply ClassLoop can generate Gmail accounts or send from unauthenticated domains.
- Do not add paid API-key features to the working app.
- Do not show Google Classroom OAuth posting, LMS posting, OpenAI transcription, or custom transcription-service hooks unless the user explicitly asks to reintroduce external integrations.
- Audio capture should use free browser capabilities only for browser tab/window capture during online meetings when available. Transcript paste/upload must remain the reliable free path, and online capture should create reviewable unknown speaker segments instead of claiming biometric voice identification. Do not reintroduce the removed in-person class capture mode.

## Hosted Backend / Freemium Notes

- **Paid plans are off by default: everything is free.** `billingEnabled` in `src/cloud.ts` (`VITE_CLASSLOOP_BILLING=on`) and `billingEnabled()` in `server/backend/api/billing/entitlements.js` (`CLASSLOOP_BILLING=on`) are the only switches. While off, `isPaidPlan` and the server Pro gates pass for every signed-in account, the Free daily session limit does not apply, every pricing/upgrade/plan surface is hidden (the "Plan options" page is labelled "Cloud sync"), and checkout and portal answer 404. Keep the Stripe, plan and pricing code below working behind the switch; do not delete it. The Pro/Free notes below describe billing-on behavior. Browser tests run billing on (`playwright.config.ts`), except `tests/browser/billing-off.spec.ts` and the hosted smoke, which run with it off.
- API handlers live in `server/backend/api/`; Vercel rewrites `/api/*` to the single dispatcher `api/index.js`. Files such as `api/cloud-state.js` are one-line re-exports.
- Hosted multi-device sync uses Supabase Auth, `server/backend/api/cloud-state.js`, and `supabase/schema.sql`. A PUT is a compare-and-swap on the `updatedAt` the device last saw and answers 409 when another device saved first; the app then asks before replacing the cloud copy. Sensitive cloud writes are never queued for offline replay.
- Cloud sync uploads and Filestack resource uploads are Pro-only and enforced on the server (403 for Free). Free accounts can still download or delete (`DELETE /api/cloud-state`) an existing cloud copy.
- Paid access uses the Stripe Payment Link (`VITE_STRIPE_PAYMENT_LINK_URL`) with `server/backend/api/billing/checkout.js` as a Checkout Session fallback. The signed webhook (`server/backend/api/billing/webhook.js`) updates `classloop_profiles`, so entitlements are server-owned, and it grants Pro only for subscriptions on a price listed in `STRIPE_PRO_PRICE_ID`.
- `vercel.json` sends a Content-Security-Policy on every non-API route. A new browser-side origin (a fetch target, script, frame, or font host) must be added to that header or the hosted app will block it.
- The local desktop app must remain useful without Supabase or Stripe credentials.
- Free tier when billing is on (`planCatalog` in `src/cloud.ts`): `$0`, 1 generated session per day, transcript import, student accounts, recap email delivery, roster tools, CSV import/export, student portal preview, and local encrypted desktop storage.
- Pro tier: `$3.99/month` for unlimited sessions, online meeting capture, multi-device cloud sync, Filestack resource uploads, delivery proof, private analytics, and JSON/CSV/print report exports.
- Never commit `.env.local` (git and Vercel ignore every `.env.*` except `.env.example`); use `.env.example` as the setup checklist. Operator setup that changed in the 2026 remediation is listed in README.md under "Operator Notes".

## Testing

- For parser changes, add a case to `tests/import-flow.test.ts` first, then change `createGeneratedSession()` in `src/data.ts`. Use realistic Zoom transcripts and compressed rosters rather than small unit inputs, because real pastes vary in delimiters, names and missing metadata.
- `TESTING.md` lists the suites. `docs/classloop-maintainer-map.md` says which one covers each area.

## Development Conventions

1. **Component structure**: Top-level `App()` in App.tsx manages auth + view routing. Sections are function components grouped by feature area in `src/features/*.tsx` (ImportSession in import.tsx, ReviewDraft and PublishPreview in review-publish.tsx, StudentDashboard in student.tsx, and others); shared types, helpers and small UI live in `src/app/*`. Features import only from `src/app/*` and never from each other or App.tsx; no barrel index files. The `@import` order in `src/styles.css` is the cascade, so do not sort it. `src/main.tsx` wraps the app in a top-level error boundary that shows a reload screen.
2. **State management**: React hooks (useState, useEffect, useMemo). No Redux—state scope is per-view.
3. **Type-first**: All data models in types.ts. Parser returns strongly-typed Session objects.
4. **String formatting**: Date strings are ISO 8601 (YYYY-MM-DD). Names are lowercase-slugified for IDs.
5. **Error handling**: Parser is defensive (unmatched names flagged but don't break import). UI shows warnings clearly.
6. **Accessibility**: Icons from lucide-react (semantic naming). Keep WCAG AA contrast in every theme preset.
7. **Browser QA**: Keep Playwright installed. `npm install` runs `playwright install chromium`; run `npm run test:browser` for login/import/publish/student/analytics/access/responsive/class manager/CSV/report export coverage. Run `npm run test:web` for the hosted landing/demo/PWA smoke test across desktop and phone-sized viewports.
8. **Local storage security**: Desktop state is encrypted with ClassLoop's prompt-free local AES-GCM key file (`.classloop-storage-key`) instead of Electron `safeStorage`, so saving should not trigger macOS Keychain or OS password prompts. Browser fallback uses encrypted `classloop:secure:*` localStorage keys. Hosted multi-device access uses Supabase Auth and Pro workspace sync when credentials are configured.
9. **Testing prompt upkeep**: When adding user-facing features, update the feature QA prompt in `codexsecondbrain-sync-2026-04-30.md` and Playwright coverage so future agents test the new workflow plus layout/readability issues.

## High-Value Next Work

1. **Version history**: Track what changed between draft, publish, and later teacher edits.
2. **Student inbox**: Add unread updates and reviewed-submission feedback in the student portal.
3. **Accessibility settings**: Add font size, reduced motion, and stronger contrast presets.
4. **Local backup/restore**: Let teachers move encrypted ClassLoop data between devices without a hosted backend.
5. **External sync later**: Consider Google Classroom, Canvas, or Schoology only if the user accepts external integration setup.
6. **Class analytics by roster**: Add class-group-level trends once multiple sessions exist for the same saved class.

## Common Pitfalls

- **Roster format unpredictability**: Teachers paste from different sources (Excel, Classroom exports, typed lists). Always test against compressed formats like `1Aaliyah Carteracarter@cs4all.nyc` without delimiters.
- **Speaker name variability**: Same student appears as "Jalen Thompson", "Student (Jalen Thompson)", "J. Thompson", and "jalen t." in transcripts. Parser must be fuzzy-match friendly.
- **Metadata noise**: Zoom exports include class titles, timestamps, participant counts. Filter aggressively to avoid false participation matches.
- **Timestamp parsing**: Zoom timecodes like `[00:02:01]` are straightforward, but some exports use different formats. Use regex with fallbacks.
- **Missing rosters**: Teachers sometimes forget to paste roster. UI should offer "estimate from transcript" mode (extract all unique speakers, ask teacher to confirm).

## Related Docs

- `AGENT.md`: product direction, privacy defaults and the checks to run before reporting work complete. Read it before changing code.
- `docs/classloop-maintainer-map.md`: source of truth per area and the invariants that must hold.
- `PARSER.md`, `FRONTEND.md`, `CONTEXT.md`: parser rules, UI conventions and domain terms.
