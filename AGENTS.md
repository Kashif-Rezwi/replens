# AGENTS.md

Shared project instructions for AI coding agents working on **Replens**. Keep detailed procedures in the linked project documents and load them just-in-time.

## What this project is

**Replens** is an exercise-agnostic consumer web application for automated exercise form analysis. A user loads a workout video in the browser, dual suitability gating (`/api/detect` + deterministic pose quality checks) verifies the movement and camera angle, and the analysis engine loads a standalone pluggable rulebook ("skill") from `/skills/` to annotate the video and produce document-grounded coaching feedback.

**v1 scope (time box: ~4–6 hours):** Ship **Barbell Squat (side-view)** end-to-end against the authoritative local reference document at `.context/AI_Engineer_Hiring_Assignment.pdf` (gitignored; combined PDF pp. 4–38 = **Ref pp. 1–35**), while handling non-squat or unsuitable videos honestly.

## Stack & layout

**Current repository state:** Documentation-only initialization (no `package.json`, application code, or automated test/build tooling exists yet).
**Local toolchain detected:** Node `v22.20.0`, `npm 10.9.3`, `pnpm 11.24.0`.
**Planned v1 stack (starts Slice 1):** Next.js (App Router, TypeScript), Tailwind CSS, client-side MediaPipe Pose Landmarker (WASM) with `requestVideoFrameCallback` sync, deterministic TypeScript biomechanics/barbell tracking/rule evaluation, and server-side Next.js API routes (`/api/detect`, `/api/analyze`).

| Path | Purpose |
|---|---|
| `AGENTS.md` | Shared project instructions, engineering guardrails, and doc map |
| `.gitignore` | Ignores `.context/`, `.env*` (except `.env.example`), `node_modules/`, `.next/` |
| `README.md` | Product-facing overview and setup instructions (no recruiting copy; expanded in Slice 5) |
| `BUILD_NOTE.md` | Deliverable log: architecture, tool/model choices, actual time, API costs, trade-offs, limits |
| `AI_USAGE_LOG.md` | Deliverable log: AI delegation, verification workflow, and real AI mistakes caught/fixed |
| `docs/development.md` | Two-gear workflow, verification contract, handoff format, and Git conventions |
| `docs/architecture.md` | Planned exercise-agnostic architecture, ASCII data flow, module map, and field-level data contracts |
| `docs/specs/v1-barbell-squat-mvp.md` | Active v1 spec, customer pitch, verified Ref pp. 1–35 criteria audit, vertical-slice plan, and live rule-edit runbook |
| `docs/EVIDENCE.md` | Verification evidence for common sample video, difficult/unsuitable video(s), and live rule-edit proof |
| `.context/AI_Engineer_Hiring_Assignment.pdf` | Local-only (gitignored) authoritative brief (pp. 1–3) and reference manual (pp. 4–38 = Ref pp. 1–35) |

Update this layout table and the Commands section as `src/`, `skills/`, and `package.json` are added in Slice 1.

## Commands

No package manifest or automated build/lint/test commands exist yet (docs-only initialization stage). Do not invent commands; populate this table in Slice 1 once the Next.js app and Vitest runner are scaffolded and verified.

## Verification

- **Current stage (docs/instructions only):** Verify Markdown structure, internal file links, verbatim quote/citation accuracy against `.context/AI_Engineer_Hiring_Assignment.pdf` (`pdftotext`), absence of contradictions, `.gitignore` coverage, and `git status --short`.
- **Implementation stages (Slices 1–5):** Follow the verification contract in `docs/development.md`—run typecheck, lint, deterministic biomechanics/evaluator/skill-loader Vitest tests, production build, and real-video verification at the end of every vertical slice, recording results in `docs/EVIDENCE.md`.
- Report exact automated commands/results, manual review, and actual harness instruction-loading confirmation separately. Passing automated checks alone do not prove visual annotation accuracy or PDF grounding.

## Boundaries & non-negotiable guardrails

### Engineering guardrails (Replens-specific)
- **Authoritative PDF wins & exact page mapping:** If any prompt, note, or prior knowledge conflicts with `.context/AI_Engineer_Hiring_Assignment.pdf`, the PDF wins. Always use `Ref page = Combined PDF page - 3` (Ref pp. 1–35 = combined PDF pp. 4–38). Reference pages have no printed page numbers; never cite the brief's footer numbers (`1–3`) or `Figure 2-X` numbers as Ref page numbers. Cite actual named section headings and figure numbers.
- **Honesty over fake precision:** Prefer `cannot_assess` with a concrete reason over guessing whenever camera angle, plate occlusion, framing, tracking confidence, borderline depth, or PDF specificity is insufficient. Separate verbatim `pdfStandard` from explicitly labeled `engineeringHeuristics[]`—never invent numeric thresholds and present them as PDF rules, and never fall back to generic LLM squat advice.
- **Runtime pluggable skills (no hardcoded rules, no vector-DB RAG):** Exercise standards live exclusively in standalone human-readable JSON under `/skills/` (`skills/barbell-squat.json` in v1) loaded fresh from disk on every `/api/analyze` request so live rule edits immediately change the assessment without code changes.
- **Deterministic math & verdicts first:** Compute landmarks, plate-disc occlusion downgrades, joint/torso angles, depth plane, rep boundaries, bottom frames, bar paths, and finding statuses (`meets_standard` | `does_not_meet_standard` | `cannot_assess`) deterministically in TypeScript. The LLM runs at `temperature: 0` strictly to write grounded explanations and PDF-cited coaching from those deterministic verdicts.
- **Standardized point provenance (`observed` / `estimated` / `missing`):** Visually and structurally separate `observed` points from `estimated` points (including any landmark inside a tracked plate disc) and `missing` points. Never evaluate bar path from a shoulder proxy.
- **No secret or context leakage:** Keep `.context/` (raw PDF and hiring brief) gitignored and out of git history; keep recruiting copy out of product-facing `README.md` and UI. Document environment variable *names* only (`.env.example`, `README.md`). Never commit API keys, tokens, or `.env*` secret values.
- **Readable critical path:** Keep pose tracking, barbell tracking, rep/angle math, skill loading, rule evaluation, and LLM synthesis cleanly modularized so every critical-path file can be inspected and debugged live in a 10-minute walkthrough.
- **Maintain required deliverable docs:** Keep `BUILD_NOTE.md`, `AI_USAGE_LOG.md`, and `docs/EVIDENCE.md` updated truthfully throughout implementation and testing.

### General workflow boundaries
- Stay in task scope; no drive-by refactors or unrelated "cleanups".
- No new dependencies without justification and approval (approved Slice 1 set is recorded in `docs/specs/v1-barbell-squat-mvp.md`).
- Check the branch, commit, and working tree before editing; preserve unrelated changes and follow repository conventions.
- Ask only for essential missing information or material decisions outside the authorized scope; carry existing approvals forward.
- Stage, commit, push, merge, publish, or deploy only when explicitly authorized. Implementation completion does not require Git actions.
- Never modify CI, deployment config, secrets, or environment files without explicit approval.
- Match the style of the file being edited; preserve working behavior.

## Documentation map (load just-in-time)

| Document | Subject |
|---|---|
| `docs/development.md` | Two-gear workflow, verification contract, handoffs, Git conventions |
| `docs/architecture.md` | System architecture, ASCII data flow, module boundaries, and field-level data contracts |
| `docs/specs/v1-barbell-squat-mvp.md` | v1 spec, customer pitch, verified Ref pp. 1–35 criteria matrix, vertical-slice plan, live rule-edit runbook |
| `BUILD_NOTE.md` | Architecture decisions, time log, cost estimates, trade-offs, known limits |
| `AI_USAGE_LOG.md` | AI delegation record, verification discipline, and real caught AI errors |
| `docs/EVIDENCE.md` | End-to-end test evidence on common sample, difficult/unsuitable videos, and live rule edit |

## Working on changes

Follow the Two-Gear workflow in `docs/development.md` (Quick gear for local, reversible edits; Full gear for multi-slice or architectural work). Active v1 planning and vertical-slice breakdown live in `docs/specs/v1-barbell-squat-mvp.md`. At a handoff across sessions or tools, update the handoff checkpoint in the active spec (or pass it in chat for small tasks); notes do not transfer uncommitted code.
