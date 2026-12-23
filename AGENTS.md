# AGENTS.md

Shared project instructions for AI coding agents working on **Replens**. Keep detailed procedures in linked docs and load them just-in-time.

## What this project is

**Replens** is an exercise-agnostic consumer web app for automated exercise form analysis. Video runs locally in the browser, dual suitability gating (`/api/detect` + deterministic pose quality checks) verifies movement and camera view, and `/api/analyze` loads a standalone rulebook from `/skills/` to produce document-grounded coaching feedback.

**v1 scope (~4–6 h time box):** Ship **Barbell Squat (side-view)** end-to-end against `.context/AI_Engineer_Hiring_Assignment.pdf` (gitignored; combined PDF pp. 4–38 = **Ref pp. 1–35**), handling non-squat or unsuitable videos honestly.

## Stack, layout & doc map (load just-in-time)

- **Current state:** Slice 2 implemented (Next.js App Router, TypeScript, Tailwind CSS, `src/lib/types.ts`, browser MediaPipe Pose Landmarker + grayscale thumbnail capture, plate-disc `barTracker.ts`, `occlusion.ts`, deterministic `repSegmenter.ts` + Vitest suite, `VideoUploader`, `AnnotatedPlayer` with bar path / rep HUD / 1-click plate seed / `VideoMetrics` JSON drawer).
- **Package manager / toolchain:** `npm` (`10.9.3`), Node `v22.20.0`.
- **Stack:** Next.js 15 (App Router, TypeScript), Tailwind CSS 4, `@mediapipe/tasks-vision` (browser WASM), `zod`, `vitest`.

| Path | Purpose |
|---|---|
| `AGENTS.md` | Shared instructions, guardrails, and doc map |
| `.gitignore` | Ignores `.context/`, `.env*` (except `.env.example`), `node_modules/`, `.next/` |
| `.env.example` | Environment variable names only (zero secrets) |
| `package.json` | Dependencies and npm scripts (`dev`, `build`, `typecheck`, `test`) |
| `vitest.config.ts` | Vitest configuration with `@/` alias resolution |
| `src/lib/types.ts` | Canonical TypeScript data contracts (matching `docs/architecture.md`) |
| `src/lib/vision/poseTracker.ts` | Browser MediaPipe Pose Landmarker (WASM) + `requestVideoFrameCallback` sampler + compact grayscale thumbnails |
| `src/lib/vision/barTracker.ts` | Side-view plate-disc barbell tracker (`auto_plate` → 1-click `manual_seed_plate` → `unavailable`, never shoulder proxy) |
| `src/lib/vision/occlusion.ts` | Pure aspect-ratio-accurate plate-disc occlusion downgrade (`observed` → `estimated`) |
| `src/lib/vision/repSegmenter.ts` | Pure deterministic rep segmentation, Figure 2-5 diagnostic angles, borderline depth flagging, bar metrics, quality diagnostics |
| `src/lib/vision/__tests__/` | Vitest unit tests (`occlusion.test.ts`, `repSegmenter.test.ts`) |
| `src/components/VideoUploader.tsx` | Consumer upload UI, validation, recording tips, progress stepper, error states |
| `src/components/AnnotatedPlayer.tsx` | `<video>` + `<canvas>` overlay (skeleton, bar path, rep/bottom HUD, 1-click plate seed, `VideoMetrics` JSON drawer) |
| `src/app/page.tsx` | Main consumer page wiring upload → pose → bar tracking → occlusion → `VideoMetrics` → player |
| `README.md` | Product-facing overview & setup (zero recruiting copy; expanded in Slice 5) |
| `docs/development.md` | Two-gear workflow, verification contract, handoffs, Git conventions |
| `docs/architecture.md` | System architecture, ASCII flow, module map, canonical field-level data contracts |
| `docs/specs/v1-barbell-squat-mvp.md` | Active v1 spec, customer pitch, Ref pp. 1–35 audit, vertical slices, live rule-edit runbook |
| `BUILD_NOTE.md` | Architecture, models, actual time, API costs, disclosures, trade-offs, limits |
| `AI_USAGE_LOG.md` | AI delegation, verification workflow, and real AI mistakes caught/fixed |
| `docs/EVIDENCE.md` | Real-video evidence (common sample, difficult/unsuitable clip, live rule-edit proof) |
| `.context/AI_Engineer_Hiring_Assignment.pdf` | Local-only (gitignored) authoritative brief (pp. 1–3) and reference manual (Ref pp. 1–35) |

## Commands

| Task | Command |
|---|---|
| Dev server | `npm run dev` |
| Typecheck | `npx tsc --noEmit` (or `npm run typecheck`) |
| Unit tests | `npm test` |
| Production build | `npm run build` |

## Verification

- **Docs-only stage:** Verify Markdown links, verbatim quotes & `Ref = Combined PDF - 3` citations (`pdftotext`), cross-doc consistency, `.gitignore` hygiene, and `git status --short`.
- **Slices 1–5:** Follow `docs/development.md`—run typecheck, lint, Vitest unit tests (biomechanics, evaluator, skill loader), production build, and real-video checks at every slice gate, logging evidence in `docs/EVIDENCE.md`.
- Report automated checks, manual/visual review, and live harness instruction-loading confirmation separately.

## Non-negotiable guardrails

### Replens engineering rules
- **PDF wins & exact page mapping:** `.context/AI_Engineer_Hiring_Assignment.pdf` overrides any prompt or prior knowledge. Always use `Ref page = Combined PDF page - 3` (Ref pp. 1–35 = combined PDF pp. 4–38). Reference pages have no printed page numbers—never cite brief footers (`1–3`) or `Figure 2-X` as Ref pages; cite named headings and figure numbers.
- **Honesty over fake precision:** Return `cannot_assess` with a concrete reason when angle, plate occlusion, framing, tracking confidence, borderline depth, or PDF specificity is insufficient. Separate verbatim `pdfStandard` from explicitly labeled `engineeringHeuristics[]`; never present invented thresholds as PDF rules or fall back to generic squat advice.
- **Runtime pluggable skill (no hardcoded rules, no vector-DB RAG):** Exercise rules live solely in `skills/barbell-squat.json`, loaded fresh from disk per `/api/analyze` call so live edits change assessments with zero code changes.
- **Deterministic math & verdicts first:** Compute landmarks, plate-disc occlusion downgrades, angles, depth, reps, bottom frames, bar path, and finding statuses (`meets_standard` / `does_not_meet_standard` / `cannot_assess`) deterministically in TypeScript. The LLM runs at `temperature: 0` solely to write grounded explanations and PDF-cited coaching.
- **Point provenance (`observed` / `estimated` / `missing`):** Structurally and visually separate `observed` points from `estimated` (including landmarks inside the tracked plate disc) and `missing`. Never evaluate bar path from a shoulder proxy.
- **No secret or context leakage:** Keep `.context/` gitignored and out of git history; keep recruiting copy out of `README.md` and UI; document env var *names* only (`.env.example`, `README.md`); never commit secrets.
- **Readable critical path & live deliverables:** Keep vision, bar tracking, biomechanics, skill loading, rule evaluation, and LLM synthesis modular for a 10-minute walkthrough; update `BUILD_NOTE.md`, `AI_USAGE_LOG.md`, and `docs/EVIDENCE.md` truthfully throughout.

### General workflow rules
- Stay in scope; no drive-by refactors or unapproved dependencies (Slice 1 set is locked in `docs/specs/v1-barbell-squat-mvp.md`).
- Inspect branch, commit, and working tree before editing; preserve unrelated changes.
- Ask only for essential missing info or decisions outside approved scope.
- Stage, commit, push, merge, publish, deploy, or edit CI/secrets/env files only when explicitly authorized.

## Working on changes

Follow the Two-Gear workflow in `docs/development.md` (Quick gear for local reversible edits; Full gear for multi-slice work). Keep active planning and handoff checkpoints in `docs/specs/v1-barbell-squat-mvp.md`.
