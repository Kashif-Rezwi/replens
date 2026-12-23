# Spec: Replens v1 — Side-View Barbell Squat Analysis MVP

- **Status:** draft (audit fixes applied; awaiting Slice 1 approval + LLM provider confirmation)
- **Created:** 2026-12-23
- **Time Box:** ~4–6 hours total (including ~35 min Phase 0 init & audit; ~4.5 h budgeted for Slices 1–5)
- **Authoritative Source:** `.context/AI_Engineer_Hiring_Assignment.pdf` (gitignored local reference; Assignment brief: combined PDF pp. 1–3; Reference document "The Squat": combined PDF pp. 4–38 = **Ref pp. 1–35**)

## Goal

Ship an end-to-end consumer web prototype of **Replens** that loads a newly uploaded side-view barbell squat video with multiple repetitions in the browser, verifies exercise/camera suitability, tracks visible body landmarks and barbell path, renders frame-synced overlays, and outputs a per-rep coaching report driven strictly by a standalone, live-editable skill file (`skills/barbell-squat.json`) extracted from Reference pages 1–35.

## Product & 5-minute customer pitch

- **Target user:** Everyday barbell lifters training solo (home gym or commercial gym) who record a quick side-view phone clip to check whether their squat technique actually meets an established coaching standard—not generic social-media advice.
- **Core value proposition:** Instant, private, evidence-backed form checks in the browser. Raw workout video never leaves the user's device; every coaching note links directly to the exact frame on screen and cites the exact page and figure in the underlying training standard, while honestly saying *"cannot assess"* instead of guessing when a camera angle or weight plate blocks the view.
- **Differentiator:** Pluggable, transparent rulebooks (`/skills/`). Coaches or gyms can inspect and update the exact standard in plain JSON without rewriting software, and deterministic geometry keeps verdicts consistent instead of fluctuating randomly between LLM runs.
- **Anticipated customer objections & honest answers:**
  - *"Can a single phone angle catch everything?"* No—side view cannot see stance width, toe-out angle, knee cave, or grip width. Replens marks those `cannot_assess` explicitly rather than faking accuracy.
  - *"Why doesn't it accept my high-bar squat?"* v1 implements one strict reference standard (low-bar back squat). It flags where a lifter differs from that standard honestly, and the pluggable skill format lets additional styles/exercises be added later without changing the core app.
  - *"Is my gym video uploaded to a server?"* No—video decoding and tracking run locally in the browser; only 3–5 small preview frames (for exercise detection) and numeric rep metrics reach the API.

## Non-goals (v1)

- Multi-exercise UI flows, skill registries, or skill files beyond `skills/barbell-squat.json`.
- User accounts, authentication, databases, or cloud video storage.
- Server-side video transcoding, FFmpeg MP4 export, or server-side YouTube downloading.
- Interactive overlay toggle toolbars (cut to protect the 4–6h budget).
- Pre-baked results, hidden mocks, or generic LLM squat advice not grounded in the reference PDF.

## Authoritative PDF audit & citation mapping

### Citation rule (mandatory)
- **Exact mapping:** `Ref page = Combined PDF page - 3` (Ref pp. 1–35 correspond to Combined PDF pp. 4–38).
- Reference pages contain **no printed page numbers**. Do NOT cite the brief's footer numbers (`1–3`) or figure numbers (`Figure 2-X`) as Ref page numbers.
- The reference document has **no numbered sections** (e.g., no `Section 3.2`); it uses 6 named headings and `Figure 2-1`–`Figure 2-23`.
- **Standard citation format:** `Ref p. <1-35>, "<Heading>"[, Figure 2-X]`.

| Reference pages | Combined PDF pages | Named heading |
|---|---|---|
| Ref p. 1–6 | PDF p. 4–9 | `The Squat` (Fig. 2-1, 2-2) |
| Ref p. 6–15 | PDF p. 9–18 | `Loaded Human Movement` (Fig. 2-3 – 2-8) |
| Ref p. 15–19 | PDF p. 18–22 | `Squat Depth – Safety and Importance` (Fig. 2-9 – 2-11) |
| Ref p. 19–26 | PDF p. 22–29 | `Learning to Squat` / `Generating hip drive` (Fig. 2-12 – 2-16) |
| Ref p. 26–34 | PDF p. 29–37 | `Adding the bar` (Fig. 2-17 – 2-23) |
| Ref p. 35 | PDF p. 38 | `The Important Things You're Going to Do Wrong` |

### Policy when the PDF or video lacks sufficient information
1. **PDF lacks a numeric threshold (qualitative rule):** Every rule in `skills/barbell-squat.json` separates verbatim `pdfStandard` from `engineeringHeuristics[]` (each tagged `label: "engineering_heuristic"` with rationale). Findings must visually label when an engineering heuristic was used vs. a direct PDF rule. If a rule has **no** computable heuristic, the evaluator MUST return `cannot_assess` with reason `"document defines no measurable threshold"`.
2. **Video lacks visibility / framing / angle:** If `sideView === "not_assessable"`, a `conditional` requirement fails (e.g., feet cropped, plate occludes shoulder/bar), tracking confidence drops, or depth falls inside the MediaPipe-vs-Figure-2-1 borderline offset band, the evaluator MUST return `cannot_assess` with a concrete reason.

### Extracted PDF rules & side-view assessability matrix (verified against `pdftotext` of Ref pp. 1–35)

| Rule ID | Criterion | Verified Ref citations | Verbatim / faithful PDF standard | `sideView` | Conditions / side-view limit & heuristic policy |
|---|---|---|---|---|---|
| `squat-depth` | Full Squat Depth | `Ref p. 2, "The Squat", Figure 2-1`; `Ref p. 15, "Squat Depth – Safety and Importance"`; `Ref p. 17, Figure 2-10`; `Ref p. 33, "Adding the bar"`; `Ref p. 35, "The Important Things You're Going to Do Wrong"` | `"The B side of the plane formed by these two points [top of patella (A) and hip joint / apex in crease of shorts (B)] must drop below parallel with the ground."` `"DO NOT accept anything less than full depth, ever"`. | `assessable` | **Borderline rule:** MediaPipe outputs hip/knee joint centers rather than shorts crease & patella top; reps within a labeled `engineering_heuristic` margin around parallel return `cannot_assess` (never fake precision). |
| `bar-path-midfoot` | Vertical Bar Path & Midfoot Balance | `Ref p. 6, "Loaded Human Movement"`; `Ref p. 8, "Loaded Human Movement"`; `Ref p. 9, Figure 2-5`; `Ref p. 10–12, Figures 2-6, 2-7`; `Ref p. 32, "Adding the bar", Figure 2-22` | `"a straight vertical line is also the most efficient bar path"`; `"the midfoot is exactly halfway between either end of the sole of the shoe"`; `"keep the bar vertically aligned with the balance point"`. Note (`Ref p. 8`): `"at light weights... the bar may be forward of the midfoot in a position of stability"`. | `conditional` | Conditions: `["plate/bar tracked (not shoulder proxy)", "shoe heel and toe visible"]`. PDF gives no numeric drift tolerance; drift/offset cutoffs are labeled `engineering_heuristic` normalized to foot length, noting unknown bar load. |
| `back-angle` | Back Angle & Torso Control | `Ref p. 9, "Loaded Human Movement", Figure 2-5`; `Ref p. 13–14, Figure 2-8`; `Ref p. 22, "Generating hip drive", Figure 2-13`; `Ref p. 32, "Adding the bar", Figure 2-22`; `Ref p. 35` | Low-bar squat: `"your back is inclined at about a 45-degree angle, not at all vertical"`. Faults: too vertical (often high-bar), or `"too horizontal, due to your failure to keep your chest up"` / `"Flopping forward allows the bar to drop forward of the midfoot"` (`Figure 2-22`). | `conditional` | Conditions: `["shoulder and hip not fully occluded"]`. Downgrade shoulder to `estimated` if inside plate disc; `"about 45 degrees"` range and forward-flop delta are labeled `engineering_heuristic`. |
| `back-rigidity` | Flat / Rigid Spine (Lumbar & Thoracic Extension) | `Ref p. 22, "Generating hip drive"`; `Ref p. 29, "Adding the bar"`; `Ref p. 32, "Adding the bar", Figure 2-22` | `"Your back should be as flat as you can get it"`; `"the back is held tight in lumbar and thoracic extension"`. | `not_assessable` | 2-point shoulder-to-hip MediaPipe landmarks form a straight line and cannot measure spinal curvature/rounding. Always returns `cannot_assess`. |
| `hip-drive` | Hip Drive Out of Bottom & Turnaround | `Ref p. 1, "The Squat"`; `Ref p. 16, "Squat Depth – Safety and Importance"`; `Ref p. 22–23, "Generating hip drive", Figure 2-14`; `Ref p. 32, "Adding the bar"`; `Ref p. 35` | `"don't stop at the bottom"`; `"driving your butt straight up, not forward, out of the bottom"`. Fault (`Ref p. 35`): `"You will lift your chest instead of driving your hips up. This will kill your power out of the bottom by making your back angle too vertical."` | `conditional` | Conditions: `["hip and shoulder tracked through bottom and early ascent"]`. Bottom dwell duration and early-ascent back-angle verticalization thresholds are explicitly labeled `engineering_heuristic`. |
| `knee-forward-position` | Sagittal Knee Position Relative to Toes | `Ref p. 17, "Squat Depth – Safety and Importance"`; `Ref p. 22, "Generating hip drive", Figure 2-13` | At bottom, `"the knees are just a little forward of the toes"`; upright partial squats force `"the knees quite forward of the midfoot"`. | `conditional` | Conditions: `["near-side knee and toe visible"]`. Qualitative ("just a little forward") → foot-length ratio is a labeled `engineering_heuristic` (or `cannot_assess` if toes occluded). |
| `foot-stability` | Feet Flat & Balanced Over Midfoot | `Ref p. 22, "Generating hip drive", Figure 2-13`; `Ref p. 24, "Generating hip drive"`; `Ref p. 32, "Adding the bar"` | `"the feet are flat on the ground"`; `"heels down"`; `"Your weight should stay evenly balanced over the middle of your feet."` | `conditional` | Conditions: `["shoe heel and toe clearly visible and unobstructed"]`. Heel-lift tolerance is a labeled `engineering_heuristic`; cropped/occluded feet → `cannot_assess`. |
| `eye-gaze-neck` | Eye Gaze & Cervical Alignment | `Ref p. 22, "Generating hip drive"`; `Ref p. 24–26, "Generating hip drive", Figures 2-15, 2-16`; `Ref p. 32, "Adding the bar"`; `Ref p. 35` | `"Put your chin down slightly and look at a point on the floor 4 or 5 feet in front of you."` `"your eyes are looking down at the floor a few feet in front of you"`. Fault: `"You will fail to look down."` | `conditional` | Conditions: `["ear and nose clearly visible"]`. Side view can detect obvious upward head/neck extension via labeled `engineering_heuristic`, but cannot measure eye gaze without head movement (always include uncertainty note). |
| `bar-placement` | Low-Bar Placement Below Scapular Spine | `Ref p. 13–14, "Loaded Human Movement", Figure 2-8`; `Ref p. 29–30, "Adding the bar", Figure 2-19`; `Ref p. 35` | Bar sits `"right below the spine of the scapula"`, not high on top of traps. Fault (`Ref p. 35`): `"You will place the bar too high on your back."` | `not_assessable` | In true side view, weight plates occlude the scapular spine and upper-back shelf; default to `cannot_assess` rather than guessing bar height on back. |
| `unrack-walkout-rack` | Rack Height, Unrack, Walkout & Racking | `Ref p. 26–27, "Adding the bar"`; `Ref p. 30–31, "Adding the bar", Figure 2-21`; `Ref p. 33, "Adding the bar"`; `Ref p. 35` | `"Set the rack height so that the bar in the rack is at about the level of your mid-sternum"`; `"ALWAYS STEP BACK OUT OF THE RACK"`; both feet under bar; `"One step back out of the rack"`; `"walk forward until it touches the vertical parts of the rack"`. | `not_assessable` | Short workout clips typically omit rack setup/unrack/rerack, and sternum-to-hook height is occluded by plates; defaults to `cannot_assess` in v1 (documented as excluded from automated rep scoring). |
| `stance-width-toe-angle` | Stance Width & Toe-Out Angle | `Ref p. 14, "Loaded Human Movement"`; `Ref p. 19–20, "Generating hip drive", Figure 2-12`; `Ref p. 32, "Adding the bar"`; `Ref p. 35` | `"the heels about shoulder width apart and the toes pointed out at about 30 degrees"`. | `not_assessable` | Frontal/overhead geometry invisible from side view. Always returns `cannot_assess`. |
| `knees-out-tracking` | Knees Shoved Out Parallel to Feet | `Ref p. 14, "Loaded Human Movement"`; `Ref p. 21–22, "Generating hip drive", Figure 2-13`; `Ref p. 32–33, "Adding the bar"`; `Ref p. 35` | `"your knees are tracking parallel to your feet"` / knees shoved out laterally. | `not_assessable` | Frontal-plane knee tracking / valgus invisible from side view. Always returns `cannot_assess`. |
| `grip-width-symmetry` | Grip Width & Symmetry | `Ref p. 27–28, "Adding the bar", Figure 2-17` | `"16–17 inches between the ends of the outside knurl, and 32 inches between the finger marks"`, even grip narrow enough to tighten upper back. | `not_assessable` | Requires rear view; invisible from side view. Always returns `cannot_assess`. |
| `wrist-elbow-grip` | Thumbs Over Bar, Straight Wrists & Lifted Elbows | `Ref p. 28–29, "Adding the bar", Figure 2-18`; `Ref p. 31, Figure 2-20` | `"The thumbs should be placed on top of the bar so that the wrists can be held in a straight line with the forearms."` Elbows lifted to trap bar. | `not_assessable` | Hands, thumbs, and wrists are blocked by plates in side view. Always returns `cannot_assess`. |
| `breathing-bracing` | Breathing / Valsalva Hold | `Ref p. 32, "Adding the bar"` | `"take a big breath and hold it"` before descending. | `not_assessable` | Internal bracing/breathing is not observable in standard video. Always returns `cannot_assess`. |

### Excluded / non-form-criterion PDF content (not modeled as rules)
The following operational/programming guidance in Ref pp. 1–35 is intentionally excluded from video form scoring: using chalk (`Ref p. 26`), starting with an empty bar (`Ref p. 27, 32`), performing sets of five (`Ref p. 33`), and between-set weight jump increments (`10–15 lb` / `20–30 lb`, `Ref p. 33`).

### Low-bar vs. high-bar note
The PDF prescribes the **low-bar back squat** (`Ref p. 2, 13–14, Figure 2-8`). If an uploaded video (including the common sample) shows a high-bar squat, Replens evaluates strictly against the PDF standard and notes the likely style difference honestly rather than inventing high-bar exemptions.

## Data contracts

Canonical field-level TypeScript interfaces (`FrameData`, `BarTrackPoint`, `RepMetrics`, `VideoQualityDiagnostics`, `VideoMetrics`, `GatekeeperResult`, `ExerciseSkill`, `SkillRule`, `EngineeringHeuristic`, `Finding`, `AssessmentReport`, `RuleEditDiff`) are defined in [docs/architecture.md](../architecture.md#data-contracts) and implemented in `src/lib/types.ts`.

## Acceptance criteria

| # | Requirement | Observable acceptance criterion | Verification |
|---|---|---|---|
| AC1 | Live-editable skill & deterministic verdicts | `skills/barbell-squat.json` lives outside app code, uses verified Ref pp. 1–35 citations, separates `pdfStandard` from labeled `engineeringHeuristics[]`, and sets `sideView` (`assessable` / `conditional` / `not_assessable`) + `conditions[]`. `/api/analyze` loads it fresh from disk; `evaluator.ts` computes deterministic statuses; LLM writes coaching at `temperature: 0`. Re-running on cached `VideoMetrics` after editing a rule shows a before/after `RuleEditDiff`. | Vitest skill-loader & evaluator tests + live rule-edit run logged in `docs/EVIDENCE.md`. |
| AC2 | Upload, progress, failures & disclosures | Upload UI states supported formats (`MP4 / WebM / MOV`), limits (`≤60 s`, `≤100 MB`), side-view recording tips, and local-processing notice. Shows staged progress (`Loading file into browser` → `Exercise & view check` → `Pose & bar tracking` → `Biomechanics` → `Generating report`), handles every listed failure state cleanly, and discloses any manual steps (e.g., manual Short download, 1-click bar seed) and engineering heuristics. | Browser tests on valid, invalid, oversized, and zero-rep videos. |
| AC3 | Dual suitability gate | `/api/detect` (3–5 sampled frames) + deterministic Pose Quality Gate honestly reject or degrade non-squat, wrong-angle, multi-person, or heavily occluded videos with clear next-step guidance. | Browser test on difficult/unsuitable video logged in `docs/EVIDENCE.md`. |
| AC4 | Synced tracking & honest provenance | Tracks hips, knees, ankles, torso points, and barbell path (45-min cap; fallback: auto plate → 1-click seed → `cannot_assess`, never shoulder proxy); detects reps & bottom frames; uses `requestVideoFrameCallback` for sampling and `<canvas>` sync; visually separates `observed` vs. `estimated` (including plate-disc occlusion downgrade). | Frame-by-frame inspection on common sample (`TRvg083BrXY`) + difficult video in `docs/EVIDENCE.md`. |
| AC5 | Grounded report & evidence debug | Outputs Overall Summary + Per-Rep Findings with every required field (`repNumber`, `ruleName`, `citations`, `status`, clickable `timestampSec`/`frameIndex`, `observedMeasurement`, `basis` + `heuristicApplied`, `explanation`, `actionableFeedback`, `uncertaintyNote`), plus an **Evidence Drawer** (downloadable `VideoMetrics` JSON, per-frame confidence log, raw LLM I/O, `skillHash`). | Manual audit against Ref pp. 1–35 + Zod schema check + Evidence Drawer inspection. |
| AC6 | Submission deliverables & repo hygiene | `.context/` gitignored and absent from git history; zero secrets committed; `BUILD_NOTE.md`, `AI_USAGE_LOG.md`, `docs/EVIDENCE.md`, `README.md`, and `.env.example` complete; `tsc`, `eslint`, `vitest`, `next build` pass. | Command verification + `git log --all --stat` + secret check. |

### Explicit failure states to handle in UI & API
- Unsupported file type or browser-undecodable codec → actionable format error before tracking starts.
- Duration > 60 s or size > 100 MB → clear limit message before decoding.
- 0 people or >1 person in frame / non-side view / non-squat exercise → honest rejection card with side-view recording tips.
- 0 completed squats detected → clear message explaining no full descent/ascent cycle was found.
- MediaPipe WASM / model load failure (offline/blocked CDN) → clear retry/network error (bundle WASM/model locally in `public/` if fast, or surface explicit fetch error).
- Missing LLM API key, rate limit, timeout, or schema-invalid LLM response → graceful error state while still allowing inspection of deterministic tracking/metrics.

## Live rule-edit runbook (15-minute review)
When a reviewer modifies a rule in the source document during the walkthrough:
1. Locate the corresponding rule in `skills/barbell-squat.json` by its Ref page citation.
2. Edit `pdfStandard`, `sideView`, `conditions`, or `engineeringHeuristics[]` on disk and save.
3. Click **Re-run Analysis (cached metrics)** in the UI (skips re-tracking; calls `POST /api/analyze` with the cached `VideoMetrics` + previous `AssessmentReport`).
4. `/api/analyze` reads `skills/barbell-squat.json` fresh, computes a new `skillHash`, re-evaluates deterministic statuses, generates updated coaching at `temperature: 0`, and renders a **Rule-Edit Diff** showing exact before/after status & explanation changes.

## Approved dependencies (Slice 1)
Approved by user for Phase 1 / Slice 1: `next`, `react`, `react-dom`, `tailwindcss`, `typescript`, `zod`, `vitest`, `@mediapipe/tasks-vision`, and the chosen LLM SDK (confirm provider below).

## Vertical-slice implementation plan (~4.5 h remaining in 4–6 h box)

Each slice ends with a live check on a real video—no waiting until the end to test vision or overlays.

### Slice 1 (~60 min): Scaffold, Contracts, Skill File, Upload & Live Pose Overlay
- **Files:** `package.json`, `tsconfig.json`, `next.config.ts`, `.env.example`, `src/lib/types.ts`, `skills/barbell-squat.json`, `src/lib/skills/loader.ts`, `src/lib/vision/video-sampler.ts`, `src/lib/vision/pose-tracker.ts`, `src/components/UploadPanel.tsx`, `src/components/AnnotatedVideoPlayer.tsx`, `src/app/page.tsx`, `tests/skill-loader.test.ts`, update `AGENTS.md`.
- **Gate (real video):** Upload the downloaded common sample (`TRvg083BrXY`) locally; verify `requestVideoFrameCallback`-synced MediaPipe landmarks render cleanly on the 9:16 portrait video with zero drift; `tsc`, `vitest` (`skill-loader.test.ts`) pass.

### Slice 2 (~75 min): Barbell Tracker (45-Min Cap), Deterministic Biomechanics & Rep Detection
- **Files:** `src/lib/vision/barbell-tracker.ts`, `src/lib/biomechanics/quality.ts`, `src/lib/biomechanics/angles.ts`, `src/lib/biomechanics/reps.ts`, `src/lib/biomechanics/metrics.ts`, update `pose-tracker.ts` (plate-disc occlusion downgrade) and `AnnotatedVideoPlayer.tsx` (bar path trail, bottom-frame markers, `observed`/`estimated` styling), `tests/biomechanics.test.ts`.
- **Barbell tracker cap & fallback order (strict 45-min cap):**
  1. Auto plate-disc center tracking in upper-back ROI.
  2. If unstable/unreliable within 45 min → 1-click first-frame plate seed (disclosed manual step).
  3. If still unusable/occluded → bar unavailable, `bar-path-midfoot` returns `cannot_assess` (never shoulder proxy).
- **Gate (real video):** Run on `TRvg083BrXY`; visually verify rep count, bottom frames, plate-occlusion downgrade, depth status (including borderline handling), and bar path alignment; `vitest` (`biomechanics.test.ts`) passes.

### Slice 3 (~60 min): Deterministic Rule Evaluator, `/api/analyze`, Report UI & Live Rule-Edit Diff
- **Files:** `src/lib/skills/evaluator.ts`, `src/lib/ai/client.ts`, `src/lib/ai/prompts.ts`, `src/app/api/analyze/route.ts`, `src/components/AssessmentReportView.tsx`, `src/components/EvidenceDrawer.tsx`, `tests/evaluator.test.ts`.
- **Gate (real video + live rule edit):** Run full assessment on `TRvg083BrXY`; audit every citation against Ref pp. 1–35; click timestamps to verify seek accuracy; edit a rule in `skills/barbell-squat.json`, click **Re-run Analysis (cached metrics)**, and confirm the `RuleEditDiff` updates deterministically with zero code changes.

### Slice 4 (~50 min): `/api/detect` Gatekeeper, Pose Quality Gate & Failure States
- **Files:** `src/app/api/detect/route.ts`, `src/components/ProcessingStepper.tsx`, error/disclosure banners in `src/app/page.tsx`.
- **Gate (difficult/unsuitable video):** Test on at least one difficult/unsuitable video (front view, non-squat, or occluded/cropped clip) + oversized/bad file; confirm honest rejection or `cannot_assess` with zero fabricated scores.

### Slice 5 (~45 min): Evidence Capture, Deliverable Docs & Optional Deploy
- **Files:** `docs/EVIDENCE.md`, `BUILD_NOTE.md`, `AI_USAGE_LOG.md`, `README.md`, `.env.example`.
- **Tasks:** Document `SAMPLE-01`, `DIFF-01`, and `SKILL-EDIT-01` in `docs/EVIDENCE.md`; record actual time, measured token/API costs, trade-offs, and limits in `BUILD_NOTE.md`; finalize `AI_USAGE_LOG.md` and `README.md`; run full `tsc`, `eslint`, `vitest`, `next build`, and secret scan. Deploy to Vercel **only if** local launch is clean and time remains (note: Vercel serverless FS is read-only, so live disk rule-editing runs locally; an optional session-override UI drawer can be added only if time permits).

## Remaining open items before Slice 1

1. **LLM API provider & SDK (`[YOUR_LLM_SDK]`):** Which provider API key will we use for `/api/detect` and `/api/analyze`—**Google Gemini (`@google/genai`, `gemini-2.5-flash`)** or **OpenAI (`openai`, `gpt-4.1-mini` / `gpt-4o-mini`)**?
2. **Package manager:** `pnpm` (`11.24.0`) or `npm` (`10.9.3`)?
3. **Common sample video file:** Do you want to download `https://www.youtube.com/shorts/TRvg083BrXY` locally into `.context/` (gitignored) for Slice 1 real-video verification, or should we check `yt-dlp` locally when starting Slice 1?

## Handoff checkpoint

```text
Goal and acceptance criteria: Replens v1 side-view Barbell Squat analysis MVP grounded strictly in .context/AI_Engineer_Hiring_Assignment.pdf (Ref pp. 1–35). All 25 audit discrepancies and 3 hidden risks resolved in docs; ready for Slice 1 coding after approval.
Branch and base commit: develop (clean history post-PDF purge)
Modified files and uncommitted work: .gitignore, AGENTS.md, docs/development.md, docs/architecture.md, docs/specs/v1-barbell-squat-mvp.md, BUILD_NOTE.md, AI_USAGE_LOG.md, docs/EVIDENCE.md; PDF moved to gitignored .context/AI_Engineer_Hiring_Assignment.pdf.
Decisions already made: .context/ gitignored & PDF purged from git history; no separate PRD.md (Customer Pitch in spec); deterministic status evaluation in TypeScript + temperature=0 LLM prose; plate-disc occlusion downgrade; borderline depth -> cannot_assess; 45-min barbell tracker cap (auto plate -> 1-click seed -> cannot_assess, never shoulder proxy); requestVideoFrameCallback timing; single skills/barbell-squat.json; no overlay toggles; Vercel optional; Slice 1 deps approved (pending LLM SDK choice).
Checks run and results: All Ref pp. 1–35 quotes and page numbers verified programmatically via pdftotext; doc link/slot/terminology validation run.
Remaining work or blockers: Confirm LLM provider SDK, pnpm vs npm, and approve Slice 1 plan.
Next concrete action: Execute Slice 1 (Next.js scaffold, src/lib/types.ts, skills/barbell-squat.json, upload + MediaPipe pose overlay on common sample).
```

---
Follow [docs/development.md](../development.md) for workflow, verification, and handoff conventions.
