# Build Note — Replens

> Concise engineering build note covering architecture, model/tool choices, actual time spent, API costs, disclosures, trade-offs, and known limits.

## 1. Architecture Summary & Critical Path

Replens uses a **hybrid local-browser + thin Next.js API** architecture so raw workout videos never leave the user's device, server compute stays `$0` GPU, and every form verdict is repeatable and auditable:

1. **Client-side Vision & Biomechanics (`src/lib/vision/`):**
   - `poseTracker.ts`: Loads MediaPipe Pose Landmarker Heavy (browser WASM + WebGL warm-up for both `VIDEO` and `IMAGE` modes), runs deterministic paused stepped-seek sampling (`15 fps` `< 15 s`, `12 fps` `>= 15 s`) with decoded `video.currentTime` timestamps, locks near-side (`left`/`right`) video-wide, retries isolated 0-pose dropouts via `IMAGE` mode, captures compact ~200 px grayscale thumbnails in the same pass, and computes bilateral shoulder/hip `frontalViewRatio`.
   - `barTracker.ts`: Tracks the side-view weight plate disc using an inner-core (`<= 0.50 × outerRadius`) frozen-seed circular ZNCC patch while estimating the full outer bumper-plate radius separately (`auto_plate` with `corr(barY, hipY) >= 0.5` validation → disclosed 1-click `manual_seed_plate` → `unavailable`, **never** a shoulder proxy).
   - `occlusion.ts`: Pure aspect-ratio-accurate masking that downgrades any MediaPipe landmark falling inside the tracked outer plate disc from `observed` → `estimated` (`reason: "occluded_by_plate"`).
   - `geometry.ts` & `repSegmenter.ts`: Separated pure 2D kinematics (`Figure 2-5` angles, standing baselines, anatomical scale-collapse detection, stationary-foot anchoring, privacy-first `computeDetectMotionSignals`) from deterministic hip-Y rep segmentation (`0.25 s` smoothing, `0.4 s` gap bridging) and `VideoMetrics` assembly.
2. **Privacy-First Suitability Gate (`POST /api/detect`, `src/lib/eval/detectSuitability.ts`, `src/lib/schemas/videoMetrics.ts`):**
   - Evaluates compact numeric quality & motion signals validated by shared Zod schemas—**zero video frames leave the browser**.
   - Classifies clips as `suitable`, `suitable_with_warnings`, or `unsuitable` (blocks misleading form scores, skips LLM spend, renders `UnsuitableGateCard` with re-recording tips + optional *Inspect tracking anyway* toggle).
3. **Standalone Skill + Deterministic Grading + Grounded LLM Synthesis (`POST /api/analyze`, `GET /api/skill`, `src/lib/eval/`):**
   - `loadSkill.ts`: Reads `skills/<skillId>.json` **fresh from disk via `fs/promises.readFile` on every request** with strict safe-`skillId` path containment (bundled for serverless via `outputFileTracingIncludes`), validates with `zod`, computes a 12-char SHA-256 `skillVersionHash`, and supports an in-browser `Session Rule Override`.
   - `evaluateRules.ts`: Computes `meets_standard` / `does_not_meet_standard` / `cannot_assess` deterministically from `evaluationSpec` + labeled `engineeringHeuristics[]` with declarative per-rule uncertainty filtering (zero hardcoded squat `rule.id` checks).
   - `synthesizeFeedback.ts`: Calls Google `@google/genai` (`temperature: 0`, native structured JSON schema + `zod` verification) solely to write plain-English explanations and cited coaching cues for per-rep findings, while rendering non-side-view rules purely deterministically at `0` LLM tokens.
4. **Modular Player & Report UI (`src/components/`):**
   - `AnnotatedPlayer.tsx` delegates pure 2D canvas drawing to `player/drawOverlay.ts` and debug inspection to `player/TechnicalDetailsDrawer.tsx`; `VideoUploader.tsx`, `ReportPanel.tsx`, and `UnsuitableGateCard.tsx` accept exercise/skill props cleanly via `ACTIVE_EXERCISE` in `page.tsx`.

## 2. Model, Vision & Tool Choices

| Component | Choice | Rationale | Alternatives Considered |
|---|---|---|---|
| Frontend / API | Next.js 15 (App Router, TypeScript), Tailwind CSS 4, Zod, Vitest | Single codebase for client WASM + thin serverless API routes (`runtime = "nodejs"`) | Separate FastAPI/Python backend (adds video upload latency & GPU hosting cost) |
| Pose Tracking | `@mediapipe/tasks-vision` `pose_landmarker_heavy` (browser WASM + dual WebGL warm-up + `IMAGE` retry) | Keeps raw video on-device; handles heavy bumper-plate occlusion with `0/120` dropouts on common sample | Lite/Full BlazePose (dropped 10/116 frames), server-side RTMPose/YOLO |
| Frame Sampling & Sync | Deterministic paused stepped-seek capture + `requestVideoFrameCallback` playback overlay sync (with `>0.25 s` staleness guard) | Prevents heavy-model inference from racing `video.play()` to `ended` and truncating clips, while keeping playback overlays synced on 9:16 VFR video | Free-running `video.play()` capture (truncated at `5.733 s`), `setInterval` |
| Barbell Tracking | Inner-core frozen-seed circular ZNCC (`<= 0.50 × outerRadius`) + separate outer-disc radius + `corr(barY, hipY) >= 0.5` validation | Inner-core patch stays inside the black plate (immune to shifting background lights/rings); frozen template avoids EMA drift; full outer disc drives honest occlusion masking | Browser YOLO/ONNX (exceeds time box), EMA full-plate template (froze on ceiling rings), shoulder proxy (rejected as dishonest) |
| Suitability Gate (`/api/detect`) | Deterministic numeric geometry & ROM checks (`detectSuitability.ts`) | Zero video frames leave the device, `<5 ms` latency, `$0` API cost, repeatable unit-testable rules | Multimodal JPEG frame upload (compromises strict on-device video privacy & adds cost) |
| Coaching Prose (`/api/analyze`) | Google Gemini `gemini-3.1-flash-lite` (`thinkingBudget: 0`) with 10 s timeout + 5-min circuit breaker failing over to `gemini-3.5-flash-lite` / `gemini-3.8-flash` | Active non-deprecated Flash-Lite model; deduplicated per-rep payload + deterministic non-side-view rules keep warm latency at `2.8 s` and cost at `~$0.0022/video` | Deprecated `gemini-2.5-flash`, un-deduplicated 22-item prompt (`7.5 s`, `~$0.0098`) |

## 3. Actual Time Spent `[confirm total hrs before submitting]`

| Phase / Slice | Planned Budget | Actual Time | Summary |
|---|---|---|---|
| Phase 0: Repo init, PDF `pdftotext` audit & git hygiene | — | ~35 min | Workflow/architecture/spec setup; strict pre-code audit against Ref pp. 1–35; moved PDF to gitignored `.context/` and purged from git history |
| Slice 1: Scaffold, types, upload & synced pose overlay | ~60 min | ~30 min | Next.js 15 + TS + Tailwind 4 + MediaPipe WASM; `VideoUploader`, `AnnotatedPlayer`; fixed `useEffect` self-abort & metadata race |
| Slice 2: Barbell tracker (45m cap), occlusion, biomechanics & reps | ~75 min | ~75 min | Inner-core frozen-seed plate tracker (`auto_plate` 118/120 observed), outer-disc occlusion (`100%` shoulder), scale-collapse guard, stepped-seek truncation fix, 14 Vitest tests |
| Slice 3: Skill JSON, deterministic grader, `/api/analyze`, report & latency polish | ~60 min | ~50 min | 14-rule `skills/barbell-squat.json`, `loadSkill`, `evaluateRules` (per-rule topic uncertainty filter), `synthesizeFeedback` (dedup + `thinkingBudget: 0` + failover), `ReportPanel` (skeletons, clickable seek, live diff), 7 new Vitest tests |
| Slice 4: `/api/detect` gatekeeper, production safety, evidence & docs | ~50 min | ~35 min | Privacy-first `/api/detect` + `frontalViewRatio` + UI banners, `cannot_assess` prompt honesty fix, serverless `outputFileTracingIncludes` + `runtime`/`maxDuration`, 6 new Vitest tests (`27/27` total), live screenshots & submission docs |
| **Total Logged** | **~4–6 hours** | **~3 h 45 min** *(~225 min)* | *Confirm exact wall-clock total including your manual testing/review sessions* |

## 4. Approximate Build & Per-Video Costs

- **Build-time AI / development cost:** *Rough estimate ~\$5–\$15 equivalent in coding-agent IDE usage + <\$0.05 in live Gemini API test calls during development (confirm against your IDE billing if needed).*
- **Per-video runtime API cost (measured on `Back Squat (side view).mp4`, 2 reps):**
  - Video decoding, pose tracking & plate tracking: **\$0.00** (100% local in user's browser)
  - `POST /api/detect` (deterministic numeric gatekeeper): **\$0.00** (`<5 ms`)
  - `POST /api/analyze` (`gemini-3.1-flash-lite`, `thinkingBudget: 0`, `$0.25/1M in`, `$1.50/1M out`): **\$0.00216 / video** (`3,445` input tokens / `868` output tokens, `2.8 s` warm LLM latency; `loadSkill` `0.7 ms`, `evaluateRules` `0.2 ms`).
  - *(Note: if falling back to `gemini-3.5-flash-lite` at `$0.30/1M in`, `$2.50/1M out`, cost is ~\$0.0032 / video; still under 1/3 of a cent.)*

## 5. Disclosures (Manual Steps, Heuristics & Hosting Constraints)

- **Mocked components:** None. Tracking, rep detection, bar tracking, gatekeeper, skill loading, rule grading, and LLM synthesis all run live on newly uploaded videos.
- **Manual steps:**
  - Acquiring the YouTube Short common sample (`TRvg083BrXY`) as a local `.mp4` file for upload (v1 does not run server-side YouTube downloading).
  - Optional **1-click plate seed** if automatic plate tracking fails on a cluttered clip (explicitly disclosed in UI and in `AssessmentReport.disclosures`; **not** needed on the common sample where `auto_plate` succeeded automatically).
- **Engineering heuristics vs. PDF rules:** Ref pp. 1–35 define most criteria qualitatively (e.g., *"a straight vertical line"*, *"about a 45-degree angle"*, *"just a little forward of the toes"*). Replens never presents invented cutoffs as PDF rules—every numeric threshold lives in `skills/barbell-squat.json` tagged `label: "engineering_heuristic"` with rationale and is badged `Heuristic limit: ...` in the UI.
- **Live rule edits on read-only serverless hosts:** Local runs (`npm run dev` / `npm run start`) read `skills/barbell-squat.json` fresh from disk on every request. Because serverless filesystems like Vercel are read-only at runtime, `next.config.ts` bundles `skills/**/*` via `outputFileTracingIncludes` and the UI provides a **Session Rule Override** editor that exercises the exact same Zod + deterministic evaluation pipeline live in-browser.

## 6. Key Trade-Offs

- **Client-side 2D side-view tracking vs. server GPU / 3D CV:** Eliminates video upload latency and server GPU costs (`$0` compute) while keeping user videos strictly private, at the cost of frontal-plane blind spots (transparently marked `cannot_assess`).
- **Privacy-first numeric `/api/detect` vs. multimodal vision LLM gatekeeper:** Avoids shipping raw user video frames to third-party APIs and keeps gating instant (`<5 ms`, `$0`), at the trade-off that a non-squat exercise with deep vertical hip oscillation (e.g., deep bodyweight jump squat or clean pull from side view) could pass numeric motion checks without visual object recognition of a barbell.
- **Deterministic status verdicts + `temperature: 0` LLM prose:** Prevents run-to-run verdict drift and guarantees repeatable live rule-edit diffs, trading off free-form visual intuition for auditable, reproducible logic.
- **Inner-core plate template tracker (45-min cap) vs. trained plate detector:** Fast (<30 ms recompute), zero extra model download, and works cleanly on the common sample (`118/120` observed), with a disclosed 1-click seed fallback if background clutter prevents automatic seeding.

## 7. Known Limitations & Unfinished Work

- **BlazePose bottom scale collapse under full bumper-plate occlusion:** When a large black 45 lb bumper plate covers the lifter's shoulder/head at the bottom of a side-view squat, MediaPipe's 2D pose can shrink torso/thigh/foot proportions by `>20%` and float the hip marker upward. Replens detects this deterministically and downgrades affected checks (`squat-depth`, `foot-balance-heels-flat`) to `cannot_assess` rather than reporting false shallow depth or false heel lift—fixing the underlying occlusion error would require a 3D multi-view or custom fine-tuned barbell-squat pose model.
- **Side-view blind spots (structural):** `stance-width-toe-angle`, `knees-out-tracking`, `grip-and-wrists`, `back-rigidity-flatness`, `rack-height-and-walkout`, and plate-occluded `bar-placement` always return `cannot_assess` from a single side camera.
- **Figure 2-1 depth offset & `footIndex` anatomy:** MediaPipe outputs internal hip/knee joint centers (not shorts-crease / top-of-patella) and `footIndex` tracks the forefoot/ball rather than exact shoe tip; borderline depth therefore returns `cannot_assess`, and knee-over-toe carries an explicit foreshortening caveat.
- **Unknown barbell load & squat style:** Video cannot measure weight on the bar (Ref p. 8 notes light loads can balance slightly forward of midfoot), and the reference PDF specifies the **low-bar back squat** only.
- **Single difficult-clip evidence pending user upload:** `DIFF-01` gatekeeper logic is unit-tested across 6 scenarios (`detect.test.ts`), with a structured evidence slot ready in `docs/EVIDENCE.md` once a second real video clip is tested locally.
