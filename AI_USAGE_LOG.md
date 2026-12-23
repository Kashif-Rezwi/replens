# AI Usage Log — Replens

> Working deliverable log per `.context/AI_Engineer_Hiring_Assignment.pdf` (p. 3): document what was delegated to AI, what you inspected and verified, and meaningful AI mistakes or failures caught and corrected.

## 1. AI Tools & Workflow

- **Agents / Models used:** Multi-session AI coding agent workflow (Gemini & Claude models via Antigravity IDE), `pdftotext` for ground-truth PDF verification.
- **Verification workflow:** Every AI-generated rule, quote, Ref page citation, biomechanics formula, overlay, and prompt is verified against `.context/AI_Engineer_Hiring_Assignment.pdf`, automated tests, and manual frame-by-frame inspection on real videos.

## 2. What Was Delegated vs. Inspected

| Phase / Slice | Delegated to AI | Human Inspection & Verification |
|---|---|---|
| Phase 0: Initialization & Strict Audit | Drafted `AGENTS.md`, workflow, architecture, spec, and tracking stubs; then audited all 7 docs strictly against the PDF | Caught unverified Phase 0 PDF read, missing `.context/` `.gitignore`, layer-by-layer plan risk, LLM-assigned verdict risk, and citation mislabels; verified every quote and `Ref = PDF - 3` page programmatically via `pdftotext` |
| Slice 1: Scaffold, Types, Upload & Pose Overlay | Scaffolded Next.js 15/TS/Tailwind, `src/lib/types.ts`, `poseTracker.ts`, `VideoUploader.tsx`, `AnnotatedPlayer.tsx` | Caught & fixed MediaPipe `PoseLandmarker` singleton timestamp/state collision across multiple video uploads, WASM CDN version mismatch (`0.10.22-rc` → `0.10.35`), and detached-video `rVFC` throttling |
| Slice 2: Barbell Tracker, Biomechanics & Reps | Built `barTracker.ts`, `occlusion.ts`, `repSegmenter.ts`, unit tests, and bar/rep/JSON inspection UI | Verified portrait 9:16 pixel-aspect correction in both angle math and circular plate-occlusion math via dedicated unit tests; guarded `repSegmenter` ascent baseline against raw missing hip frames; verified static-rack rejection & zero shoulder-proxy fallback |
| Slice 3: Deterministic Evaluator, `/api/analyze` & Report | Extracted 14-rule `skills/barbell-squat.json`, built `loadSkill.ts`, `evaluateRules.ts`, `synthesizeFeedback.ts`, `/api/analyze`, `/api/skill`, `ReportPanel.tsx`, and Vitest tests | Verified every Ref pp. 1–35 quote/figure directly from `pdftotext` dump; caught deprecated `gemini-2.5-flash` choice via live model listing and switched to `gemini-3.5-flash-lite`; caught `useEffect` rerun-abort bug in `page.tsx`; verified live E2E timestamp seek and heuristic status flip |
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

### Entry 2 — MediaPipe `PoseLandmarker` singleton reuse across video uploads + WASM version mismatch (Slice 1)
- **Phase / Area:** Slice 1 (`src/lib/vision/poseTracker.ts`)
- **What AI produced:** Initial `poseTracker.ts` cached a single `PoseLandmarker` instance (`runningMode: "VIDEO"`) at module scope across uploads, pinned the WASM CDN URL to `0.10.22-rc.20250304` while `npm install` resolved `0.10.35`, and ran `requestVideoFrameCallback` on a detached `<video>` element not mounted in the DOM.
- **How it was caught:** Pre-build review of `npm install` resolved package version and MediaPipe `VIDEO`-mode monotonic timestamp / cross-video state requirements. Reusing a `VIDEO`-mode `PoseLandmarker` on a second uploaded video causes a non-monotonic timestamp crash (`Packet timestamp mismatch`) because `mediaTime` resets to `0`.
- **Fix applied & verification:** Cached only the WASM `FilesetResolver` (`cachedVision`), created and closed a fresh `PoseLandmarker` per video run inside `try/finally`, pinned `MEDIAPIPE_WASM_URL` to exact installed `0.10.35`, and invisibly mounted/cleaned up the hidden `<video>` element during sampling. Verified with `npx tsc --noEmit` and `npm run build`.

### Entry 3 — `useEffect([videoUrl])` cleanup self-aborting active uploads + `loadedmetadata` race (Slice 1 live test)
- **Phase / Area:** Slice 1 (`src/app/page.tsx`, `src/lib/vision/poseTracker.ts`, `src/components/VideoUploader.tsx`)
- **What AI produced:** Put `abortRef.current?.abort()` inside `useEffect(..., [videoUrl])` cleanup in `page.tsx`, and assigned `video.src = videoUrl` + `crossOrigin = "anonymous"` before attaching `loadedmetadata` listeners (plus positioned the hidden sampling `<video>` offscreen at `left: -9999px; opacity: 0`).
- **How it was caught:** Real-browser testing on the first video drop: drop #1 silently aborted itself on the `setVideoUrl` re-render, and drop #2 stalled at `5% (Loading video...)`.
- **Fix applied & verification:** Switched `page.tsx` cleanup to unmount-only `useEffect(..., [])` with `videoUrlRef`; attached `loadedmetadata`/`error`/`abort` listeners + 15s timeout *before* setting `src` and calling `load()`; removed `crossOrigin` on local `blob:` URLs; moved the hidden sampling `<video>` inside the viewport (`2px × 2px`, `opacity: 0.01`) so browsers never throttle `rVFC`. Verified with `npx tsc --noEmit` and `npm run build`.

### Entry 4 — 30 fps interval-aliasing throttling tracking to `~9.9 fps` + multi-rep dropout/smoothing miss (Slice 2 diagnostic audit)
- **Phase / Area:** Slice 2 (`src/lib/vision/poseTracker.ts`, `src/lib/vision/repSegmenter.ts`, `src/components/AnnotatedPlayer.tsx`)
- **What AI produced:**
  1. Compared `mediaTime - lastSampledMediaTime >= 1 / 15` (`66.67 ms`) with zero tolerance; on a 30 fps video (`33.33 ms/frame`), 2-frame deltas of `66.6 ms` missed the threshold and skipped to every 3rd frame (`~9.9 fps`).
  2. Used a fixed 5-frame smoothing window (`~0.50 s` at `9.9 fps`), only bridged `<= 3`-frame gaps, and skipped any candidate peak touching a `null` gap—causing a 2-rep test clip to detect only 1 rep (`frames 45–74`).
  3. Emitted `headTiltDeg` when `ear`/`nose` were `estimated` (or inverted via `Math.abs(forwardDx)`) and displayed `Back 64.1°` without `(est.)` when the shoulder was occluded by the plate.
- **How it was caught:** Real-video testing on `Back Squat (side view).mp4` (608×1080 portrait, 7.92 s) followed by a line-by-line read-only code audit.
- **Fix applied & verification:** Added `0.85×` interval aliasing tolerance (`targetFps = 20` for clips `< 15 s`), relaxed `minTrackingConfidence` to `0.3` (keeping `OBSERVED_VISIBILITY_THRESHOLD = 0.65` strict), backfilled video-wide majority `facing`, switched `repSegmenter` to time-aware `0.25 s` smoothing + `0.4 s` gap bridging + per-rep heel baseline + strict `observed` `headTiltDeg` + `low_fps` quality warning, added circular-masked ZNCC with spatial penalty + 3-frame median smoothing in `barTracker.ts`, and moved controls/legend outside the video with explicit `(est.)` indicators. Verified with 11 passing Vitest tests, `npx tsc --noEmit`, and `npm run build`.

### Entry 5 — WebGL cold-start frame skip, BlazePose bottom scale-collapse, and Frame-0 background-patch freeze (Slice 2 per-frame Chrome audit)
- **Phase / Area:** Slice 2 (`src/lib/vision/poseTracker.ts`, `src/lib/vision/barTracker.ts`, `src/lib/vision/repSegmenter.ts`)
- **What AI produced:**
  1. Ran `detectForVideo` on Frame 0 during `video.play()`, causing synchronous WebGL shader compilation to skip `0.0–4.9 s` on cold loads.
  2. Used `pose_landmarker_full` without dropout recovery or rigid-segment sanity checks; when a full black bumper plate covered the head/shoulder, BlazePose dropped 10/116 frames (including Rep 1 bottom & `6.767 s`) and shrank torso/thigh/foot by `25–45%`, fabricating `-0.481` shallow depth and `0.72` heel lift on flat shoes.
  3. Correlated a `0.9 × outerRadius` plate patch with EMA template drift (`alpha = 0.08`) and estimated `radiusNorm` from `0.04–0.16` width—causing Frame-0 seeding to freeze on ceiling rings for 25 frames and inner-sleeve radius locks to miss 75% of shoulder occlusion.
- **How it was caught:** Exporting all 116 raw `FrameData` + `BarTrackPoint` entries from a live Chrome run on `Back Squat (side view).mp4` and auditing every frame against visual ground truth.
- **Fix applied & verification:** Added offscreen-canvas WebGL warm-up before `video.play()`, upgraded to `pose_landmarker_heavy` with targeted `IMAGE`-mode retry on isolated dropouts + video-wide side lock, switched `barTracker.ts` to inner-core (`<= 0.50 × outerRadius`) frozen-seed ZNCC with separate outer-disc `radiusNorm` (`0.11–0.20` width + torso floor) and `corr(barY, hipY) >= 0.5` auto validation, and added `flagAnatomicalScaleCollapse` + stationary-foot anchoring in `repSegmenter.ts`. Verified live in Chrome: cold-start skip eliminated (`f#0 → f#1 = 67 ms`), dropouts dropped `10 → 0`, both unseeded `auto_plate` (`114/114` observed) and Frame-0 seed (`114/114` valid, zero freeze) tracked cleanly through both bottoms, `plateOccludedShoulderFraction = 1.0`, `heelLiftNorm = null` (omitted on collapse), `depthBorderline = true` on both reps, and 14/14 Vitest tests + `tsc` + `next build` pass.

### Entry 6 — `pose_landmarker_heavy` free-running playback truncation at `5.733 s` + stale-frame overlay clamping (Slice 2 final verification)
- **Phase / Area:** Slice 2 (`src/lib/vision/poseTracker.ts`, `src/components/AnnotatedPlayer.tsx`)
- **What AI produced:**
  1. Left `imageLandmarker` (`runningMode: "IMAGE"`) unwarmed and sampled frames during free-running `video.play()` + `requestVideoFrameCallback`. On machines where `pose_landmarker_heavy` inference or first-time `IMAGE`-mode shader compilation lagged real-time playback, the video raced ahead to `ended` and truncated capture at `f#82` (`5.733 s` of a `7.918 s` clip), cutting off Rep 2 mid-descent and depressing `fpsEstimate` to `10.5 fps`.
  2. `AnnotatedPlayer.tsx` unconditionally rendered the nearest `FrameData` regardless of time delta, clamping the `7.9 s` standing end frame onto `f#82`'s squatted skeleton.
- **How it was caught:** Live browser testing by the user on `Back Squat (side view).mp4` and inspecting the exported per-frame JSON (`replens-frames-Back Squat (side view) (2).json`).
- **Fix applied & verification:** Warmed up both `VIDEO` and `IMAGE` landmarkers on an offscreen canvas before capture, replaced free-running `video.play()` capture with deterministic paused stepped-seek sampling (`15 fps` for `< 15 s`, `12 fps` for `>= 15 s`, reading decoded `video.currentTime` through `durationSec - 0.04 s`), and added a `0.25 s` staleness guard in `AnnotatedPlayer.tsx` that clears markers and displays `"No tracked frame at this timestamp"` rather than drawing stale overlays. Verified live in Chrome: `120` frames (`0.000 s → 7.878 s`, `0.04 s` tail gap), `15.2 fps`, `2 reps` (`1.933 s` & `6.200 s`), `0/120` dropouts, `auto_plate` (`118/120` observed, `2/120` estimated), and `14/14` Vitest + `tsc` + `next build` pass.

### Entry 7 — Deprecated Gemini model selection from memory + `useEffect` rerun-abort race (Slice 3)
- **Phase / Area:** Slice 3 (`src/lib/eval/synthesizeFeedback.ts`, `src/app/page.tsx`)
- **What AI produced:**
  1. Initially planned `gemini-2.5-flash` from training memory without checking current deprecation status.
  2. Placed `skillOverrideJson` inside the auto-analyze `useEffect` dependency array in `page.tsx` while `handleApplySkillOverride` explicitly called `runServerAnalysis(..., { isRerun: true })`, which would immediately abort the rerun and wipe `RuleEditDiff`.
- **How it was caught:** Live model check (`ai.models.list()` + Google pricing docs) flagged `gemini-2.5-flash` as deprecated in favor of `gemini-3.5-flash-lite`, and code review of `page.tsx` before testing caught the double-trigger race.
- **Fix applied & verification:** Switched default model to active Gemini 3 Flash-Lite chain, deduplicated `ruleReference`, and moved `skillOverrideJson` to `skillOverrideRef` for the auto-run effect so explicit reruns preserve before/after diffs.

### Entry 8 — Substring uncertainty bleed across rules (`"ear"` in `"early"`/`"near"`, `"plate"` in `"occluded_by_plate"`) + un-timed-out model hang (Slice 3 live review)
- **Phase / Area:** Slice 3 (`src/lib/eval/evaluateRules.ts`, `src/lib/eval/synthesizeFeedback.ts`, `src/components/ReportPanel.tsx`)
- **What AI produced:**
  1. `collectRelevantUncertainties` used raw `.includes()` substring checks on landmark names (`"ear"`, `"hip"`, `"plate"`, `"collapse"`). This caused `"ear"` to match `"early ascent"` and `"near parallel"` on `eye-gaze-neck`, `"plate"` to match `"occluded_by_plate"` on `bar-path-verticality` / `bar-over-midfoot`, `"hip"` to leak shoulder occlusion onto `squat-depth` and depth-borderline onto `back-angle`/`hip-drive`, while omitting `anatomical_scale_collapse` from `back-angle`/`hip-drive`.
  2. `ReportPanel` displayed doubled `"Engineering heuristic Engineering heuristic: max_bar_horizontal_drift_foot_ratio"` labels, raw `"heelLiftNorm"` inside Uncertainty prose, `"Re-running..."` on first load, and flat text loading instead of skeletons.
  3. `synthesizeFeedback.ts` sent all 22 findings (including the 6 deterministic non-side-view rules and duplicate per-rep `cannot_assess` caveats) without a hard per-attempt timeout or circuit breaker, allowing a hanging `GEMINI_MODEL` in `.env` (`gemini-helium`) to stall `/api/analyze` for >45 s.
- **How it was caught:** Full screenshot audit of all 22 rendered cards on `Back Squat (side view).mp4` plus direct `/api/analyze` latency profiling.
- **Fix applied & verification:** Replaced substring matching with explicit `UncertaintyTopic` classification + per-rule topic allowlists, mapped raw metric keys to plain English (`"heel-lift measurement"`, `"Heuristic limit: ≤ 0.45 × foot length"`), kept the 6 non-side-view rules purely deterministic (0 tokens) and grouped repeated per-rep `cannot_assess` caveats, added `thinkingBudget: 0` + 10 s hard timeout + 5-min unhealthy-model circuit breaker, and added shimmer skeletons + stage timer + dimmed re-run overlay + 2-row Finding headers. Verified via new per-rule filtering Vitest tests (21/21 passing), `tsc`, `next build`, and live timing benchmark (tokens `-69% in` / `-66% out`, cost `-78%` to `~$0.0022/video`, warm LLM latency `~3.1 s`).

## 4. Selected Prompts / Agent Traces (Optional Highlights)

- **Strict Pre-Code Audit Prompt (Phase 0):** Enforced a 5-point audit checklist (brief parity, `Ref = PDF - 3` verification, anti-hallucination threshold separation, vertical-slice time-box sanity, and `.context/` repo hygiene) before writing application code—directly surfacing Entry 1 and reshaping the architecture to deterministic status evaluation + `requestVideoFrameCallback` timing.
