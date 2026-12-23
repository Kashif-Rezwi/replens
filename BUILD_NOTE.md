# Build Note — Replens

> Working deliverable log per `.context/AI_Engineer_Hiring_Assignment.pdf` (p. 3). Update incrementally across Slices 1–5; never fabricate numbers.

## 1. Architecture Summary

*To be finalized upon completion of Slice 4. See `docs/architecture.md` for the planned blueprint and field-level data contracts.*

- **Frontend:** Next.js (App Router, TypeScript), Tailwind CSS
- **Client-side Vision & Biomechanics:** MediaPipe Pose Landmarker (WASM) timed via `requestVideoFrameCallback` + plate-center barbell tracker (45-min cap; fallback: auto plate → 1-click first-frame seed → `cannot_assess`, never shoulder proxy) + deterministic TypeScript pose quality gate & biomechanics
- **Deterministic Rule Evaluation + Grounded LLM Synthesis:** `/api/analyze` reads `skills/barbell-squat.json` fresh from disk, deterministically computes `meets_standard` / `does_not_meet_standard` / `cannot_assess` in TypeScript, and invokes the LLM at `temperature: 0` solely for PDF-cited explanations and coaching
- **Exercise & View Gatekeeper:** `/api/detect` (3–5 sampled JPEG frames) paired with client-side deterministic Pose Quality Gate
- **Runtime Skill:** `skills/barbell-squat.json` (extracted from Ref pp. 1–35 of `.context/AI_Engineer_Hiring_Assignment.pdf`)

## 2. Model, Vision & Tool Choices

| Component | Choice | Rationale | Alternatives Considered |
|---|---|---|---|
| Pose Tracking | MediaPipe Pose Landmarker Heavy (browser WASM + WebGL warm-up + `IMAGE`-mode dropout retry + video-wide side lock) | Keeps raw video on-device; handles heavy bumper-plate head/shoulder occlusion with 0 dropouts on test clip | Lite/Full BlazePose, MoveNet, server-side RTMPose |
| Frame Timing | Deterministic paused stepped-seek capture (`video.currentTime` after `seeked`) + `requestVideoFrameCallback` playback overlay sync (with `> 0.25 s` staleness guard) | Prevents heavy-model inference lag from racing playback to `ended` and truncating clips, while keeping playback overlays frame-synced on portrait 9:16 / VFR mobile videos | Free-running `video.play()` capture, fixed-interval `setInterval` |
| Barbell Tracking | Single-pass grayscale thumbnails (~200 px wide) + inner-core frozen-seed ZNCC (`<= 0.50 × outerRadius`) + separate outer-disc radius + `corr(barY, hipY) >= 0.5` validation (1-click seed fallback; never shoulder proxy) | Inner-core patch stays inside black plate (immune to shifting rings/lights); frozen template avoids drift; full outer radius drives honest shoulder/head occlusion | Browser YOLO/ONNX, EMA-drifting full-plate template, shoulder-midpoint proxy |
| Rule Status Evaluation | Deterministic TypeScript (`evaluator.ts`) | Eliminates LLM run-to-run status drift and makes live rule-edit diffs repeatable | LLM-assigned pass/fail verdicts |
| Gatekeeper (`/api/detect`) & Coaching Prose (`/api/analyze`) | *TBD — confirm LLM provider SDK before Slice 1* | Fast multimodal frame check + `temperature: 0` structured JSON prose | Gemini 2.5 Flash, OpenAI GPT-4.1-mini / GPT-4o-mini |
| Hosting | Local launch guaranteed; Vercel optional in Slice 5 | Local launch allows instant on-disk live rule editing during walkthrough | Mandatory cloud deploy |

## 3. Actual Time Spent

| Phase / Slice | Planned Budget | Actual Time | Notes |
|---|---|---|---|
| Phase 0: Repo init, PDF verification & strict audit | — | ~35 min | Initialized workflow/architecture/spec/stubs; caught unverified PDF read during strict audit; verified all quotes & Ref pp. 1–35 via `pdftotext`; moved PDF to gitignored `.context/` and purged from git history |
| Slice 1: Scaffold, types, upload & synced pose overlay | ~60 min | ~30 min | Next.js 15 + TS + Tailwind 4 + `@mediapipe/tasks-vision@0.10.35`; `src/lib/types.ts`, `poseTracker.ts` (`rVFC` + fallback), `VideoUploader.tsx`, `AnnotatedPlayer.tsx`; fixed live-test `useEffect` abort + metadata race + playback sync cleanup; `tsc` & `next build` pass |
| Slice 2: Barbell tracker (45m cap), biomechanics & reps | ~75 min | ~75 min | Verified live in Chrome on `Back Squat (side view).mp4`: deterministic stepped-seek capture + dual shader warm-up (`120` frames, `0.000 s → 7.878 s`, `15.2 fps`, `0` dropouts), `auto_plate` (`118/120` observed, `2/120` estimated, `rNorm=0.1458`), `100%` shoulder occlusion, `2 reps`, anatomical scale-collapse honesty + stationary-foot anchor, `0.25 s` stale-frame overlay guard, 14/14 Vitest pass |
| Slice 3: Deterministic evaluator, `/api/analyze`, report & live-edit diff | ~60 min | *Pending* | Real-video + live rule-edit gate |
| Slice 4: `/api/detect`, pose quality gate & failure states | ~50 min | *Pending* | Real-video gate on difficult/unsuitable clip |
| Slice 5: Evidence capture, deliverables & optional deploy | ~45 min | *Pending* | Final checks & docs |
| **Total** | **~4–6 hours** | **~140 min logged** | *Update continuously as slices complete* |

## 4. Approximate Build & Per-Video Costs

- **Build-time AI / tooling cost:** *Record actual approximate spend during development.*
- **Per-video runtime API cost:** *Unverified rough estimate: ~$0.002–$0.01/video (measure exact input/output tokens during Slice 5 testing).*
  - `/api/detect` (3–5 sampled JPEG frames, estimated `<500 KB` payload — measure in Slice 5): *Pending measurement*
  - `/api/analyze` (skill JSON + compact `VideoMetrics` JSON, estimated `<100 KB` payload — measure in Slice 5): *Pending measurement*
  - Video processing / pose tracking compute: **$0.00** (runs client-side in user's browser)

## 5. Disclosures (Manual Steps & Mocked Components)

- **Mocked components:** None planned (explicitly disclose here and in UI if any mock is ever introduced).
- **Manual steps:**
  - Local download of the YouTube Short common sample (`TRvg083BrXY`) for file upload (v1 does not run server-side YouTube downloading).
  - Optional 1-click first-frame plate seed if automatic plate tracking cannot lock reliably (disclosed both in UI and in `AssessmentReport.disclosures`).
- **Engineering heuristics:** Where Ref pp. 1–35 state qualitative criteria without numeric cutoffs, Replens separates verbatim `pdfStandard` from explicitly labeled `engineeringHeuristics[]` (never presented as PDF rules) and returns `cannot_assess` whenever no measurable threshold applies.

## 6. Key Trade-Offs

- **Client-side 2D side-view tracking vs. server GPU / 3D pipelines:** Keeps raw video on-device ($0 compute, zero upload latency) at the cost of frontal-plane blind spots (explicitly marked `cannot_assess`).
- **Barbell tracker (within 45-min cap):** Uses lightweight grayscale thumbnails captured during the single `poseTracker` decode pass + radial-edge disc seeding + ZNCC template tracking with static-rack rejection. On cluttered gym backgrounds where automatic circle detection cannot lock confidently, the user can perform a disclosed **1-click plate seed** (recomputes in <30 ms) or leave bar path `unavailable` (`cannot_assess`) rather than spiraling on custom ML detectors or faking a shoulder proxy.
- **Deterministic status evaluation + `temperature: 0` LLM prose:** Eliminates LLM run-to-run verdict drift and guarantees repeatable live rule-edit diffs.
- **Scope discipline for 4–6h box:** Dropped interactive overlay toggles and kept Vercel deploy optional if local works cleanly.

## 7. Known Limitations & Unfinished Work

*Expand across Slices 1–5 (confirmed structural limits: frontal-plane criteria `stance-width-toe-angle`, `knees-out-tracking`, `grip-width-symmetry`, `wrist-elbow-grip`, `back-rigidity`, `breathing-bracing`, and plate-occluded `bar-placement` return `cannot_assess` from side view; MediaPipe hip/knee joint centers differ slightly from Figure 2-1 shorts crease / patella top so borderline depth returns `cannot_assess`; PDF defines low-bar squat only).*
