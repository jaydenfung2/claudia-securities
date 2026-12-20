# Agent & Contributor Verification Rules

Before pushing any feature, bug fix, or native desktop change to `experimental` or `main`, **every agent and contributor must run the local verification stack**:

## Required Pre-Push Checklist

1. **Layer 1 — Static, Parity, Unit & Rust (`npm run verify:static`)**
   - Runs TypeScript typecheck (browser + worker), ESLint (including theme-token color rules), `db:gather`, `scripts/verify-parity.mjs` (Tauri Rust ↔ Vite proxy ↔ TypeScript platform ↔ Worker feature mounts ↔ `CODEOWNERS` ↔ no raw `target="_blank"` external links), Vitest, and `cargo test`.
2. **Layer 2 — Live External Source Contracts (`npm run verify:live`)**
   - Calls every external data source (`polymarket-gamma`, `polymarket-clob`, `nasdaq-api`, `google-news`, `treasury`, `fiscaldata`, `sec-data`, `sec-www`, optional `fred`) using `native.rs`'s **exact same-host HTTPS redirect policy and headers**, asserting live payloads and data-quality invariants (e.g., no closed/decided Polymarket events, real Nasdaq options chains).
3. **Layer 3 — Full-Stack Local D1 + Live UI E2E (`npm run verify:e2e`)**
   - Migrates & seeds local D1, starts `vite` on a dedicated port, drives the real Command Bar in headless Chromium via Playwright across all features, tests external link interception (`openExternalUrl`), tests real D1 write/delete round-trips, and asserts zero console/page errors or `ErrorState` banners.
4. **Umbrella Command**
   ```bash
   npm run verify:prepush -- --e2e
   ```
5. **Layer 4 — Local Desktop Build (`npm run app:build`)**
   - Run locally whenever `desktop/` changes or before cutting a release. Avoid using GitHub Actions for building (do **not** burn GitHub Actions credits/minutes, especially macOS runners at 10× quota; automatic desktop builds on `experimental` are disabled).

## GitHub Actions & Experimental Build Policy
- Avoid using GitHub Actions for building. Do **not** manually trigger `.github/workflows/desktop-release.yml` (`workflow_dispatch`) on `experimental`.
- For all `experimental` builds, build locally and push/upload directly to GitHub:
  - Desktop: run `npm run app:build` locally (unsigned builds are fine for `experimental`), then run `npm run app:upload` to upload the installer to a draft GitHub Release alongside your normal `git push`.
  - Web/Worker: run `npm run build` locally (or deploy locally if needed) rather than relying on CI builds.

## Adding a New Feature or External Source
- Update `scripts/verify-live-sources.mjs` with a live contract probe for any new external source.
- Add a screen smoke check (and D1 write/delete round-trip if the feature writes to D1) in `scripts/verify-e2e.mjs`.
- Never use raw `target="_blank"` on external URLs in React components; always route external links through `openExternalUrl()` from `@shared/platform`.
