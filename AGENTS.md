# DAEX Project Instructions

- **Brand:** User-facing copy says **DAEX** (via `BRAND` in `apps/desktop/src/shared/brand.ts` / `Brand` in `apps/ios/ADE/Shared/Brand.swift`). Never rename frozen code identifiers, paths (`apps/ade-cli`, `.ade/`), bundle IDs, or IPC/action names.
- **Operational safety:** Never run `pkill -f` or `pgrep | kill` (kill only PIDs you spawned after verifying cwd). Never write to root `.ade/` or live `~/.ade` (use an isolated `ADE_HOME` and throwaway project). Edit only inside your lane worktree. Start dev app detached on its own socket (`node scripts/dev-detached.mjs /tmp/ade-dev-<lane>.log npm run dev:desktop -- --socket /tmp/ade-runtime-<lane>.sock`).
- **Validation (Node 24+, `.nvmrc`):** Batch edits, then run touched tests + package typecheck once (CI owns full shards).
  - Desktop: `npm --prefix apps/desktop run lint:ci`, `npm --prefix apps/desktop run typecheck`
  - CLI: `npm --prefix apps/ade-cli run typecheck`, `npm --prefix apps/ade-cli run test`
  - Repo gates: `node scripts/validate-docs.mjs`, `node scripts/check-repo-invariants.mjs`, `node scripts/check-test-hygiene.mjs`
- **Tests:** Default is no new test; add tests only for critical paths (data loss, security, concurrency/lifecycle races, IPC/sync contracts, billing/limits, CI gates) through the public seam.
- **Lane context (all harnesses):** When starting a new lane or touching an unfamiliar area, run `node scripts/lane-context.mjs [keywords]` once (or `/context`) to locate only the relevant docs and perf skill; skip for narrow single-file fixes.
- **Dev loop:** `"Run the dev loop"` means invoke `/quality`, then `/test`, then `/ship` in order; stop only for a real blocker.
- **Subagents:** Do work yourself first; subagents are leaves ("Do not start subagents; do all the work yourself").
