# Development Workflow

Follow **Plan → Implement → Review**. Choose planning depth by scope, risk, compatibility, and reversibility. Read `AGENTS.md` first, then load only the docs relevant to the current task.

## Choosing the gear

- **Quick gear** — clear, local changes with low compatibility risk and straightforward rollback (e.g., copy tweaks, single-module bug fixes, skill rule edits, doc updates).
- **Full gear** — substantial behavior or design changes, new modules/APIs, vision/math pipeline changes, or multi-slice deliverables (e.g., Replens v1 slices). File count alone does not determine risk.

## Quick gear

```text
ORIENT   → read AGENTS.md; inspect branch, commit, and working tree
PLAN     → state the intended change briefly; ask only for essential missing info
CHANGE   → smallest correct change, stay in scope
VERIFY   → appropriate checks under the verification contract
REVIEW   → inspect the diff, assess acceptance criteria, report evidence and limits
```

No separate planning file is needed for a clear, reversible task. Preserve unrelated work.

## Full gear

```text
ORIENT   → AGENTS.md, relevant docs, actual Git state
SPEC     → goal, non-goals, observable acceptance criteria, constraints in docs/specs/<slug>.md
PLAN     → vertical slices inside the active spec: files touched, real-video verification gates, risks
BUILD    → implement slice by slice within approved scope; update the spec when findings change it
VERIFY   → automated checks + manual/real-video review mapped to every acceptance criterion
REVIEW   → regressions, complexity, PDF grounding, honesty/uncertainty, docs currency
REPORT   → outcomes, exact checks, manual review, limits, and handoff if work remains
```

Active specs live in `docs/specs/<slug>.md` (currently `docs/specs/v1-barbell-squat-mvp.md`). Keep the vertical-slice plan inside the active spec rather than creating separate tracking files. Update `docs/architecture.md` if system shape or data contracts change, and keep `BUILD_NOTE.md`, `AI_USAGE_LOG.md`, and `docs/EVIDENCE.md` accurate as work progresses.

## Verification contract

Select checks appropriate to the changed area and inspect script dependencies before running them so checks are not duplicated unnecessarily.

- **Current stage (docs-only):** No automated build/test scripts exist yet. Verify file paths, Markdown links, verbatim quotes & Ref page mapping (`Ref = Combined PDF - 3`) against `.context/AI_Engineer_Hiring_Assignment.pdf` using `pdftotext`, schema/contract consistency across docs, `.gitignore` hygiene, and `git status --short`.
- **Once Slice 1 scaffolds the Next.js app:** Document the exact package-manager scripts in `AGENTS.md` and run them in dependency order:
  1. TypeScript typecheck (`tsc --noEmit`)
  2. Linter (`eslint`)
  3. Unit tests (`vitest`) covering deterministic biomechanics math, rep segmentation, deterministic rule evaluator, and runtime skill loading/live-edit behavior
  4. Production build (`next build`)
  5. Real-video verification at the end of every vertical slice (common sample + difficult/unsuitable video + live skill-file edit), recording observations in `docs/EVIDENCE.md`

Report exact automated commands/results, manual review, and actual harness instruction-loading confirmation separately, explicitly noting any unperformed or blocked checks. Stop dependent checks on failure; never weaken checks or silence failures to get a green result.

## Continuing in another session, editor, or harness

Read `AGENTS.md`, this guide, and the active spec (`docs/specs/v1-barbell-squat-mvp.md`). Verify the actual Git branch, commit, and working tree before trusting any earlier checkpoint.

At a real handoff, update the handoff checkpoint in the active spec (or paste it into the next conversation for small tasks):

```text
Goal and acceptance criteria:
Branch and base commit:
Modified files and uncommitted work:
Decisions already made:
Checks run and results:
Remaining work or blockers:
Next concrete action:
```

A checkpoint does not transfer uncommitted code; confirm changes exist in the checkout before continuing.

## Git conventions

- **Detected repository state:** GitHub remote (`origin` → `https://github.com/Kashif-Rezwi/replens.git`), active working branch `develop` (with `main` also present), recent commit style uses conventional prefixes (`docs: ...`).
- Keep `.context/` and `.env*` (except `.env.example`) gitignored and never commit raw reference PDFs, recruiting copy, or secrets.
- Stage, commit, push, merge, publish, or deploy only when explicitly authorized. Implementation completion does not require Git actions.
