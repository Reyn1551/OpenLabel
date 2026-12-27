# Fundamentals

Level: 1
Last reviewed: 2026-12-26

## Brief

- Users and who must not see whose data: Annotators and small ML teams running OpenLabel locally in their own browser or over a private LAN. Each browser origin holds only its own IndexedDB projects. The CLI rendezvous server (`npx openlabel`) relays temporary WebRTC SDP offers/answers across the LAN and must never allow external web origins to read local addresses or abuse `?relay=` to reach internal metadata or public hosts.
- Core flows: Create project or drop images/folder -> annotate with mouse or keyboard -> train few-shot Auto Label model -> review/accept/dismiss suggestions -> inspect Dataset health and jump to unlabeled or duplicate images -> freeze Dataset version and export ZIP/folder -> test inference on Deploy -> back up and restore workspace JSON -> pair devices or merge offline sync logs on Team.
- Must never happen: SSRF via `/__signal?relay=`, wildcard CORS leaking LAN IPs to arbitrary sites, unbounded in-memory rooms or ZIP bombs crashing the browser/CLI, path traversal in folder exports, prototype-pollution keys or partial corrupt writes during workspace restore, `NaN` geometry written to IndexedDB, dead keyboard shortcuts after clicks/search/dialogs, or blank canvas after deleting the current image.
- Fields and controls (field, control, server rule):
  - CLI `/__signal/:roomId` & `?relay=`: HTTP endpoint, `roomId` regex `^[A-Za-z0-9_-]{4,64}$`, `relay` limited to 6 private LAN/loopback/mDNS `host:port` candidates (`169.254.*`, `0.0.0.0`, public IPs/domains rejected), `redirect: 'error'`, 4 s timeout, 256 KB body/response cap, strict `{ role, payload }` allowlist, 256-room cap with TTL/oldest eviction, CORS limited to loopback/LAN/mDNS origins.
  - Image/ZIP/folder upload: File picker, folder picker, paste, drag-and-drop; image MIME/ext allowlist, `> 0` and `<= 40 MB`, ZIP `<= 250 MB` / `<= 2000` entries / `<= 500 MB` uncompressed, folder entry traversal avoids 0-byte directory stubs.
  - Export to folder: Relative path segments validated with `sanitizeRelativeExportPath` (rejects `.`, `..`, backslashes, drive prefixes, control characters).
  - Workspace backup & restore: Export embeds blobs up to 50 MB; restore caps at 80 MB, checks `format`/`version`, rejects `__proto__`/`constructor`/`prototype`, allowlists fields, and commits in one IndexedDB `readwrite` transaction.
  - Version splits & resize: Integer `0..100` splits summing to 100 with `70/20/10`, `80/10/10`, `90/10/0` presets; resize W/H disabled when `none`, validated integer `16..8192` with `512`, `640`, `1024` presets.
  - Box geometry editor: Finite integer rounding, width and height clamped `>= 2`.
  - Join URL & Team paste box: `projectId` (`^[A-Za-z0-9_-]{3,80}$`) and `room` (`^[A-Za-z0-9_-]{4,64}$`) validated before creating a project shell; Join box accepts both manual `OL1.`/`OL2.` codes and one-click `?room=` links; offline sync log capped at 20 MB.
- Main actions and every way to trigger them:
  - Navigate images: `A`/`D` (case-insensitive), `[`/`]`, prev/next buttons, rail thumbnails, URL `?image=<id>`.
  - Open Studio views: Project tabs, Health `Review unlabeled images` card (`?filter=unlabeled`), Health duplicate thumbnails (`?image=<id>`), Deploy `Train in Studio` CTA (`?tab=autolabel`), Team work-split image links (`?image=<id>`).
  - Delete selected annotation: Canvas `Delete`/`Backspace`, document-level `Delete`/`Backspace` when an annotation is selected, Inspector row delete button.
  - Delete image: Rail menu or Inspector Image tab (both go through `store.deleteImage`, selecting the nearest remaining image).
  - Dismiss suggestion: Per-row `X` calls `discardPrediction` (single item), `Reject all` clears all for that image.
- Unruly moves and the decided answer:
  - Pressing `A`/`D`/`B` after clicking a thumbnail, closing a dialog, pressing `Escape` twice in search, or with Caps Lock on: works immediately via window-level listener.
  - Pressing `A`/`D`/`Delete` while a modal dialog is open or typing in an input: blocked by `[role="dialog"], [aria-modal="true"]` and input guards.
  - Holding down `A`/`D`/`\`/`?`/`Delete`: `e.repeat` ignored.
  - Window loses focus mid-drag or mid-pan: `blur` resets gesture state and `spaceDown`.
  - Deleting the currently viewed image: advances selection to nearest neighbor; empty state only when 0 images remain.
  - Visiting `/projects/:id/annotate?image=bad&filter=bogus&tab=nope` or `/join?p=../../../bad&room=x`: safe fallback or bad-link alert without blank screen or junk DB rows.
- Not building: Central cloud accounts, server-side database, payments, public internet signaling server, SSR rendering, or load balancers (OpenLabel is local-first).
- Assumed: Users run the app on `localhost`, HTTPS, or a trusted private LAN. Single-browser offline persistence uses IndexedDB and exported workspace JSON backups.

## Ledger

Statuses: verified, unverified, not-needed-yet, needs-you.

### CLI LAN rendezvous SSRF, CORS, payload, and room-cap guards
- Status: verified
- Check: Reject `169.254.169.254:80`, public IPs, external domains, missing ports, evil `Origin`, unknown JSON fields, oversized payloads; cap rooms at 256 with oldest eviction; whitelist only `role` on relay query string
- Command: `npx vitest run tests/unit/cli-signal.test.ts` and live HTTP smoke test against `createSignalHandler` on `127.0.0.1:4189`
- Result: 6/6 unit tests passed; live HTTP returned 200 with `ACAO=null` for `https://evil.example`, 400 for `169.254.169.254:80`, 400 for unexpected JSON field, 403 for evil-origin relay, and 200 for valid loopback relay
- Date: 2026-12-26
- Files: packages/cli/bin/signal.js, packages/cli/bin/signal.d.ts, packages/cli/bin/openlabel.js, tests/unit/cli-signal.test.ts

### Upload, ZIP, URL, and folder-export safety
- Status: verified
- Check: Reject 0-byte images, empty ZIPs, ZIPs exceeding 2000 entries / 500 MB uncompressed / 250 MB archive size, non-http(s) URLs in `importFromUrls`, and `..`/absolute/control-char paths in `saveFilesToFolder`; drop folder entries via `webkitGetAsEntry` to avoid 0-byte directory stubs
- Command: `npx vitest run tests/unit/hardening.test.ts`
- Result: 7/7 tests passed (including 2001-entry ZIP limit, 0-byte PNG rejection, `javascript:`/`file://` URL rejection, path traversal rejection, and single-prediction dismissal)
- Date: 2026-12-26
- Files: src/core/import.ts, src/core/fs-access.ts, tests/unit/hardening.test.ts

### Workspace backup and restore round-trip
- Status: verified
- Check: Export workspace JSON with embedded blobs up to 50 MB; validate format/version/fields and block `__proto__`/`constructor`/`prototype` keys on restore; write atomically in one IndexedDB transaction; restore round-trip restores project and images in browser
- Command: `npx vitest run tests/unit/hardening.test.ts` and `npm run test:e2e`
- Result: Unit validation tests passed; Playwright E2E exported 1 project / 16 images / 13 annotations, deleted all data, restored from the downloaded JSON, and reopened the canvas
- Date: 2026-12-26
- Files: src/core/workspace.ts, src/features/settings/SettingsPage.tsx, tests/unit/hardening.test.ts, tests/e2e/hardening.spec.ts

### Route-pair keyboard shortcuts, chaos walk, and responsive DOM
- Status: verified
- Check: Shortcuts stay active after clicking thumbnails, toolbar buttons, closing dialogs, clearing search with Escape, and uppercase keys; blocked inside modals/inputs; deleting active image selects neighbor; random walk and 390/768/1440 px DOM probe find zero crashes or overflows
- Command: `npm run test:e2e`, `python chaos_user.py walk http://127.0.0.1:4174 --steps 120 --seeds 1,2 --check "document.documentElement.scrollWidth <= window.innerWidth + 1"`, and DOM probe script across 7 routes x 3 viewports
- Result: 16/16 Playwright E2E tests passed (including axe-core audits); chaos_user.py ran 240 steps with 0 problems; DOM probe reported `overflows=0 consoleErrors=0 pageErrors=0` across all 21 checks
- Date: 2026-12-26
- Files: src/core/store.ts, src/features/studio/StudioPage.tsx, src/features/studio/CanvasStage.tsx, src/features/studio/ImageRail.tsx, src/features/studio/InspectorPanel.tsx, tests/e2e/hardening.spec.ts

### Cross-page integrations, form validation, and WCAG contrast
- Status: verified
- Check: Health links to `?filter=unlabeled` and `?image=<id>`, Deploy links to `?tab=autolabel`, Versions enforces split sum 100 and resize 16..8192 with presets, Join rejects invalid `projectId`/`room`, Team accepts one-click room links and caps sync logs at 20 MB, and Cobalt link buttons meet WCAG 2 AA contrast
- Command: `npm run test:e2e` and `npm run typecheck && npm run lint && npm run test && npm run build`
- Result: Unlayered `:where(a)` cascade bug fixed in `@layer base`; `axe-core` returned 0 violations on Dashboard, Studio, Health (Light), Mobile, and Team; typecheck exit 0, lint exit 0, 124/124 unit tests passed, build exit 0
- Date: 2026-12-26
- Files: src/styles/index.css, src/features/health/HealthPage.tsx, src/features/deploy/DeployPage.tsx, src/features/versions/VersionsPage.tsx, src/features/dashboard/DashboardPage.tsx, src/features/join/JoinPage.tsx, src/features/team/TeamPage.tsx, src/locales/en.ts, src/locales/id.ts

### Secret scan of source, packages, and tests
- Status: verified
- Check: No hardcoded API keys or private keys in `src/`, `packages/`, or `tests/`
- Command: PowerShell `Select-String` scan for `sk-`, `ghp_`, `gho_`, `AKIA`, and `BEGIN ... PRIVATE KEY` patterns
- Result: `NO_SECRETS_FOUND`
- Date: 2026-12-26
- Files: src/, packages/, tests/

### Dependency audit advisories
- Status: needs-you
- Action: Review `npm audit` output (21 advisories: 4 critical in `cross-spawn`, `tinypool`, `vite`; 4 high in `parse5`, `react-router`/`react-router-dom`, `ws`; 13 moderate). Upgrade patched versions intentionally (`npm audit fix` first, evaluate `vitest` major bump separately) rather than running `npm audit fix --force` blindly.

### Standalone CLI binary execution with `sirv`
- Status: unverified
- Check: Launch `packages/cli/bin/openlabel.js` end to end with static serving and live `/__signal` endpoints
- Why: `packages/cli/node_modules` is not installed in this checkout (`ERR_MODULE_NOT_FOUND: sirv`). Syntax check passed (`node --check`) and `signal.js` was tested directly over live HTTP.

### Docker container build and TLS Caddy reverse proxy
- Status: unverified
- Check: Build `Dockerfile`, confirm non-root healthcheck `/healthz`, and test Caddy TLS proxy headers
- Why: Docker daemon was not invoked during this session. Static `docker/nginx.conf` CSP and non-root `USER 101:101` were inspected statically.

### Real two-device LAN WebRTC pairing
- Status: unverified
- Check: Pair two separate physical devices on one LAN via one-click room link
- Why: Only same-machine loopback/Playwright E2E tests ran in this session.

### Login, sessions, RLS, and payments
- Status: not-needed-yet
- Revisit when: OpenLabel adds hosted user accounts, shared cloud storage, or paid tiers.

### Load balancer and horizontal scaling
- Status: not-needed-yet
- Revisit when: A server-side backend is introduced and a single instance exceeds roughly 70% CPU/memory at peak.

## Decisions

- 2026-12-26: Extracted CLI LAN rendezvous logic into `packages/cli/bin/signal.js` with `signal.d.ts` so SSRF/CORS/room-cap rules stay unit-testable without adding runtime dependencies to `packages/cli`.
- 2026-12-26: Moved base CSS resets including `:where(a)` inside `@layer base` in `src/styles/index.css` so Tailwind v4 utility colors (`text-[var(--accent-fg)]`, `text-[var(--accent)]`) work properly on `<Link>` buttons.
- 2026-12-26: Kept workspace backup embedded blobs capped at 50 MB raw (80 MB JSON import cap) so backups work inside typical browser memory limits without crashing tabs.
