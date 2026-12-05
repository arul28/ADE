---
name: context
description: >-
  Lightweight session primer for DAEX work across all agent harnesses. Runs
  `node scripts/lane-context.mjs` to auto-detect the active feature area from
  branch changes (or keywords) and points to ONLY the relevant docs + perf skill
  — never a broad doc dump.
---

# Context Skill

**Invocation:** `/context` or `/context <keywords>`

## Step 1 — Run the lane context script

```bash
node scripts/lane-context.mjs [keywords...]
```

This folds in `git diff main --name-only`, `git status --short` (untracked files), and `git log main..HEAD --oneline`, and resolves matching docs + perf skills from `references/doc-map.md`.

## Step 2 — Read only what the task actually needs

- **Do not** bulk-read `docs/README.md`, `docs/PRD.md`, or `docs/ARCHITECTURE.md` up front.
- Open only the specific matched doc's **Source file map** / **fragile areas** section when working in an unfamiliar subsystem, and open the matched `ade-perf-*` skill if touching hot paths/polls/renders.
- Skip reading docs for narrow local fixes — CI (`npm --prefix apps/desktop run lint:ci`, `node scripts/check-repo-invariants.mjs`, `node scripts/check-test-hygiene.mjs`) enforces UI primitives, brand copy, `laneDisplayName`, `pin?.key`, Windows `env.PATH`/`windowsHide`, `localeCompare`, and test hygiene automatically.
- **Windows/Linux-sensitive changes** (paths, spawns, IPC, credentials, packaging, capability gates): read `.agents/skills/quality/references/windows-quirks.md` and `docs/development/linux-support.md` + `../quality/references/linux-quirks.md`.

## Step 3 — Check in-flight work & live brains

- If `lane-context.mjs` shows commits or uncommitted changes, inspect `git diff main --stat` (and read any Linear ID via `daex linear`) so you understand the *why* behind the lane.
- Before starting any dev brain, check running brains (`pgrep -alf "cli.cjs serve|/bin/(daex|ade) serve"`) and follow the isolation rules in `AGENTS.md` + `docs/development/local-development.md` (separate `ADE_HOME` + throwaway project; `--role cto serve` for desktop/phone clients).

## Step 4 — Concise summary

Report in 5–7 lines:
- **Branch / in-flight:** branch name, changed file count, and intent (or "Fresh lane").
- **Relevant docs / perf skill:** exact paths opened (or "none needed").
- **Dev loop:** `/context` → work → `/quality` → `/test` → `/ship`.
