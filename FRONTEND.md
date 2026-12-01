# Frontend Conventions

## Component Structure

**UI Module Organization**:
- Top-level routing and auth state in `App` (`src/App.tsx`), which also keeps the local-storage encryption cluster it mutates
- View components are grouped by feature area in `src/features/`: `TeacherDashboard` (teacher-dashboard.tsx), `ImportSession` (import.tsx), `ReviewDraft`/`PublishPreview` (review-publish.tsx), `SessionReport`/`TeacherAnalytics` (analytics-report.tsx), `StudentDashboard` (student.tsx), `SyncBillingPage` (sync-billing.tsx), and others
- Shared types, routing, persistence and session helpers, and small shared UI (`Panel`, `EmptyState`, `Avatar`, `StatusPill`) live in `src/app/`; heavier components used by several features (`RosterManager`, `StudentVisibleEditor`, `StructuredTranscriptPanel`) live in `src/app/shared-panels.tsx`
- Features import from `src/app/*` only, never from each other or `App.tsx`; no barrel index files
- A few self-contained pieces live in `src/components/` (`FreeResourceSearch`, `FilestackResourceUpload`)
- State management: React hooks only (useState, useEffect, useMemo)
- No Redux or external state libraries

**Component Patterns**:
- Functional components with hooks
- Props interfaces defined inline or in types.ts
- State variables: descriptive names
- Keep new domain logic in focused modules instead of adding unrelated responsibilities to `src/App.tsx` or a feature module

## UI Patterns

**Color Scheme**:
- Plain CSS partials in `src/styles/` with CSS custom-property tokens; `src/styles.css` only `@import`s them, and that order is the cascade order. No Tailwind or PostCSS
- Primary: `#0f766e` teal in the default classroom theme
- Four theme presets (`classroom`, `abyssal`, `botanical`, `graphite`) set through `html[data-theme]`, plus a user-selectable accent color on the Appearance page
- Text and surfaces come from the active theme's tokens; keep WCAG AA contrast in every preset

**Layout**:
- Responsive grid system
- Sidebar navigation
- Main content area
- Mobile-first responsive design

**Icons**:
- Library: `lucide-react`
- Usage: Semantic naming (CheckCircle2, UserRound, etc.)
- Consistent sizing and color

## State Management

**Local State**:
- `useState` for component state
- `useEffect` for side effects
- `useMemo` for computed values

**Data Flow**:
- Props down, events up
- Callback functions for parent communication
- Immutable updates for objects/arrays

## Form Handling

**Input Components**:
- Controlled inputs with `value` and `onChange`
- Validation feedback
- Error states clearly indicated

**File Uploads**:
- `readTranscriptFileText()` for file processing
- Async handling with loading states
- Error handling for invalid files

## Accessibility

**Semantic HTML**:
- Proper heading hierarchy (h1, h2, h3)
- ARIA labels where needed
- Keyboard navigation support

**Color Contrast**:
- WCAG AA compliance
- Sufficient contrast ratios
- Alternative text for images

## Performance

**Rendering Optimization**:
- `useMemo` for computed values
- `useCallback` for event handlers
- Measure before adding `React.memo`; the current app does not apply it systematically

**Bundle Optimization**:
- Tree shaking enabled
- Vite vendor chunking (`vite.config.ts`) for React, Supabase, Lucide, and other dependencies. A `stripe` chunk rule exists, but the browser bundle does not import any Stripe package because the app opens a Payment Link
- Route-level code splitting is future work; views are split into `src/features/` modules but all load in the main chunk

## Development Workflow

**Build Process**:
- `npm run dev`: Vite dev server
- `npm run build`: Production build into `dist/` (not tracked; build before packaging or `npm start`)
- Node.js 24.x is required (`package.json` engines)
- The hosted app ships a Content-Security-Policy from `vercel.json` (`script-src 'self'`, `connect-src` limited to `'self'`, Supabase, and Filestack). Any new browser-side fetch, script, font, or frame origin must be added there
- `npm run test:import`: Test suite

**Code Quality**:
- TypeScript strict mode
- `npm run lint` currently runs the TypeScript type check; the repository does not configure ESLint
- `npm run verify:ci` runs type checking, build, unit/security checks, coverage, dependency audit, and whitespace validation
- Git hooks are not installed by the repository, so run the documented checks before committing

## Common Patterns

**Data Display**:
- Lists: `map()` with unique keys
- Conditional rendering: `&&` operator
- Loading states: status text and the `AppLoader` boot screen (no skeleton components)

**Error Handling**:
- `src/main.tsx` wraps `App` in one top-level `AppErrorBoundary`. A render error replaces the whole app with a "Reload ClassLoop" screen; there are no per-view boundaries, so one failing view still takes down the page until reload
- Async operations catch their own errors and show a status message (`setSyncMessage`, `setBillingMessage`, and similar)
- Open item: add per-view error boundaries so one broken panel does not blank the whole workspace

**Responsive Design**:
- Mobile-first CSS
- Flexbox/Grid layouts
- Breakpoint-specific styles
