# AI Usage Log — Replens

> Working deliverable log per `.context/AI_Engineer_Hiring_Assignment.pdf` (p. 3): document what was delegated to AI, what you inspected and verified, and meaningful AI mistakes or failures caught and corrected.

## 1. AI Tools & Workflow

- **Agents / Models used:** Multi-session AI coding agent workflow (Gemini & Claude models via Antigravity IDE), `pdftotext` for ground-truth PDF verification.
- **Verification workflow:** Every AI-generated rule, quote, Ref page citation, biomechanics formula, overlay, and prompt is verified against `.context/AI_Engineer_Hiring_Assignment.pdf`, automated tests, and manual frame-by-frame inspection on real videos.

## 2. What Was Delegated vs. Inspected

| Phase / Slice | Delegated to AI | Human Inspection & Verification |
|---|---|---|
| Phase 0: Initialization & Strict Audit | Drafted `AGENTS.md`, workflow, architecture, spec, and tracking stubs; then audited all 7 docs strictly against the PDF | Caught unverified Phase 0 PDF read, missing `.context/` `.gitignore`, layer-by-layer plan risk, LLM-assigned verdict risk, and citation mislabels; verified every quote and `Ref = PDF - 3` page programmatically via `pdftotext` |
| Slice 1: Scaffold, Types, Skill & Pose Overlay | *Pending* | *Pending* |
| Slice 2: Barbell Tracker, Biomechanics & Reps | *Pending* | *Pending* |
| Slice 3: Deterministic Evaluator, `/api/analyze` & Report | *Pending* | *Pending* |
| Slice 4: Gatekeeper, Quality Gate & Failure States | *Pending* | *Pending* |
| Slice 5: Evidence, Deliverables & Optional Deploy | *Pending* | *Pending* |

## 3. Meaningful AI Mistakes / Failures Caught & Corrected

### Entry 1 — Unverified PDF-read claim, citation mislabels, and committed PDF during Phase 0
- **Phase / Area:** Phase 0 (Documentation initialization & PDF criteria extraction)
- **What AI produced:**
  1. Claimed in the spec handoff checkpoint that the *"full 38-page PDF [was] read and verified"*, even though the initial session's citations were partly recalled from prior knowledge rather than verified line-by-line against extracted PDF text.
  2. Misplaced `Ref p. 14` under `"Generating hip drive"` (it belongs under `"Loaded Human Movement"`), misquoted `Ref p. 27` knurl measurements (`"inner knurl edges"` instead of `"between the ends of the outside knurl"`), conflated `"flopping forward"` (`back-angle`, `Figure 2-22`) with `hip-drive`, and placed the hiring/reference PDF in tracked `docs/reference/` instead of a gitignored `.context/` folder.
- **How it was caught:** Running a strict pre-code audit against the raw PDF text (`pdftotext`) and checking every claimed quote, heading, Ref page (`Ref = Combined PDF - 3`), and repo hygiene requirement before writing any application code.
- **Fix applied & verification:**
  - Verified all 30+ quotes and every Ref page number programmatically against `pdftotext` output of Combined PDF pp. 4–38 (0 misses).
  - Corrected all misattributed headings/quotes, split `back-rigidity` into its own `not_assessable` rule, separated `pdfStandard` from labeled `engineeringHeuristics[]`, and moved status computation to deterministic TypeScript.
  - Moved the PDF to gitignored `.context/AI_Engineer_Hiring_Assignment.pdf`, added `.gitignore`, purged the PDF commit from git history, and confirmed via `git log --all --stat`.

### Entry 2 — *(Add next real implementation/verification mistake caught during Slices 1–5)*
- **Phase / Area:** *TBD*
- **What AI produced:** *TBD*
- **How it was caught:** *TBD*
- **Fix applied & verification:** *TBD*

## 4. Selected Prompts / Agent Traces (Optional Highlights)

- **Strict Pre-Code Audit Prompt (Phase 0):** Enforced a 5-point audit checklist (brief parity, `Ref = PDF - 3` verification, anti-hallucination threshold separation, vertical-slice time-box sanity, and `.context/` repo hygiene) before writing application code—directly surfacing Entry 1 and reshaping the architecture to deterministic status evaluation + `requestVideoFrameCallback` timing.
