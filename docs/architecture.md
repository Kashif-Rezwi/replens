# Architecture

> **Status:** Implemented v1 architecture (Slices 1–4 complete). Keep this guide aligned whenever contracts or module boundaries change.

## Overview

**Replens** is an exercise-agnostic consumer web application for automated exercise form analysis. Heavy video decoding, pose tracking, barbell tracking, biomechanics math, suitability gating, and rule status evaluation run **deterministically** so assessments are repeatable, privacy-first (zero video frames leave the browser), and zero-GPU on the server. Next.js API routes stay lightweight: `/api/detect` gates exercise/camera view from compact numeric pose/motion signals, and `/api/analyze` loads the standalone runtime skill file fresh from disk to synthesize cited coaching feedback at `temperature: 0`.

In v1, Replens ships **Barbell Squat (side-view)** by loading `skills/barbell-squat.json` directly (no multi-exercise registry over-engineering in v1). Future exercises plug in via new skill files under `/skills/`.

## Data flow

```text
  CLIENT (Browser — raw video stays on-device)      SERVER (Next.js Node.js API)
  ────────────────────────────────────────────      ────────────────────────────

  ┌──────────────────────────────┐
  │ 1. Stepped-Seek Pose & Bar   │
  │    MediaPipe Heavy WASM      │
  │    Inner-core ZNCC tracker   │
  │    Outer-disc occlusion      │
  │    Deterministic biomech     │
  └──────────────┬───────────────┘
                 │
                 │  VideoMetrics + motionSignals    ┌──────────────────────────┐
                 ├─────────────────────────────────▶│  POST /api/detect        │
                 │  (zero video frames sent)        │  Deterministic view/ROM  │
                 │                                  └────────────┬─────────────┘
                 │  GatekeeperResult                             │
                 │◀──────────────────────────────────────────────┘
                 │
                 ├── unsuitable ──▶  UnsuitableGateCard (skips LLM spend)
                 │
                 ▼                                  ┌──────────────────────────┐
                 │                                  │  skills/<skillId>.json   │
                 │                                  │  (fresh from disk)       │
                 │                                  └────────────┬─────────────┘
                 │                                               ▼
                 │  VideoMetrics + skillId          ┌──────────────────────────┐
                 ├─────────────────────────────────▶│  POST /api/analyze       │
                 │                                  │  1. Deterministic status │
                 │                                  │  2. Gemini prose (T = 0) │
                 │                                  └────────────┬─────────────┘
                 │  AssessmentReport + telemetry                 │
                 │◀──────────────────────────────────────────────┘
                 ▼
  ┌──────────────────────────────┐
  │ 2. Synced Playback & Report  │
  │    <video> + rVFC <canvas>   │
  │    Cited cards + live diff   │
  └──────────────────────────────┘
```

## Implemented module structure

| Path | Responsibility |
|---|---|
| `skills/barbell-squat.json` | Standalone, human-readable runtime rulebook extracted from Ref pp. 1–35 (`pdfStandard` + labeled `engineeringHeuristics[]`) |
| `src/lib/types.ts` | Single source of truth for canonical TypeScript interfaces |
| `src/lib/schemas/videoMetrics.ts` | Shared Zod request schemas imported by both `/api/detect` and `/api/analyze` |
| `src/lib/vision/poseTracker.ts` | MediaPipe Pose Landmarker Heavy (browser WASM + dual shader warm-up) + deterministic stepped-seek sampler + bilateral `frontalViewRatio` |
| `src/lib/vision/barTracker.ts` | Inner-core frozen-seed circular ZNCC plate tracker + outer bumper-plate radius (`auto_plate` → 1-click `manual_seed_plate` → `unavailable`, never shoulder proxy) |
| `src/lib/vision/occlusion.ts` | Pure aspect-ratio-accurate outer plate-disc occlusion downgrade (`observed` → `estimated`) |
| `src/lib/vision/geometry.ts` | Pure 2D angle/segment math (`Figure 2-5`), standing baselines, scale-collapse guard, median/percentile filters, and privacy-first `computeDetectMotionSignals` |
| `src/lib/vision/repSegmenter.ts` | Deterministic hip-Y rep segmentation, bottom-frame detection, per-rep biomechanics, and `VideoQualityDiagnostics` |
| `src/lib/eval/loadSkill.ts` | Fresh-from-disk `skills/<skillId>.json` reader with safe path containment, SHA-256 hash, Zod validation, and `Session Rule Override` support |
| `src/lib/eval/detectSuitability.ts` | Deterministic suitability gate (`suitable` \| `suitable_with_warnings` \| `unsuitable`) parameterized by `ExerciseGateProfile` |
| `src/lib/eval/evaluateRules.ts` | Pure deterministic rule grader driven strictly by `evaluationSpec` + declarative per-rule uncertainty filtering |
| `src/lib/eval/synthesizeFeedback.ts` | `@google/genai` `temperature: 0` prose synthesis (`thinkingBudget: 0`, 10 s timeout + circuit breaker, deduplicated per-rep payload, 0-token deterministic non-side-view rules) |
| `src/app/api/{detect,analyze,skill}/route.ts` | Thin Node.js App Router handlers (`runtime = "nodejs"`, `force-dynamic`, `outputFileTracingIncludes` for `skills/**/*`) |
| `src/components/VideoUploader.tsx` | Consumer upload UI, codec/size/duration validation, recording tips, progress stepper |
| `src/components/AnnotatedPlayer.tsx` | `<video>` + `rVFC` playback sync, custom bottom controls, 1-click plate seed, rep jump pills |
| `src/components/player/{drawOverlay.ts,TechnicalDetailsDrawer.tsx}` | Pure `<canvas>` 2D renderer and collapsible debug/telemetry/JSON export drawer |
| `src/components/{ReportPanel.tsx,UnsuitableGateCard.tsx}` | Overall summary, shimmer skeletons, per-rep cards with clickable timestamp seek, live diff banner, Session Rule Override, and gatekeeper rejection UI |
| `src/app/page.tsx` | Consumer orchestration wired via a single `ACTIVE_EXERCISE` seam |
| `src/lib/{vision,eval}/__tests__/` | Vitest unit tests for occlusion, rep segmentation, skill loading + path safety, rule evaluation, gatekeeper, and synthesis helpers |

## Data contracts

All modules and docs share the exact field names below (canonical definitions live in `src/lib/types.ts`).

### Landmark & frame tracking
```ts
export type PointStatus = "observed" | "estimated" | "missing";

export interface LandmarkPoint {
  x: number;              // normalized [0, 1] in displayed frame space
  y: number;              // normalized [0, 1] in displayed frame space
  visibility: number;     // raw MediaPipe visibility [0, 1]
  status: PointStatus;    // downgraded to "estimated" if inside tracked plate disc or below threshold
  reason?: string;        // e.g. "occluded_by_plate", "low_visibility", "out_of_frame"
}

export interface BarTrackPoint {
  x: number;
  y: number;
  radiusNorm?: number;    // estimated plate disc radius (normalized to frame width) for occlusion masking
  confidence: number;     // [0, 1]
  status: PointStatus;    // never "observed" from a shoulder proxy
  source: "auto_plate" | "manual_seed_plate" | "unavailable";
}

export interface FrameData {
  frameIndex: number;
  mediaTimeSec: number;   // actual decoded timestamp from requestVideoFrameCallback
  facing: "left" | "right" | "unknown";
  landmarks: {
    shoulder: LandmarkPoint;
    hip: LandmarkPoint;
    knee: LandmarkPoint;
    ankle: LandmarkPoint;
    heel: LandmarkPoint;
    footIndex: LandmarkPoint;
    ear: LandmarkPoint;
    nose: LandmarkPoint;
  };
  bar: BarTrackPoint;
}
```

### Quality gate, rep metrics & video metrics
```ts
export interface VideoQualityDiagnostics {
  personCountMode: number;              // 0, 1, or >1
  sideViewRatio: number;                // fraction of frames matching side-view geometry
  observedCoverage: Record<string, number>; // per-landmark fraction of frames with status === "observed"
  plateOccludedShoulderFraction: number;
  feetVisibleFraction: number;
  framingIssues: string[];
  passesQualityGate: boolean;
}

export interface RepMetrics {
  repNumber: number;
  startFrame: number;
  bottomFrame: number;
  endFrame: number;
  startTimeSec: number;
  bottomTimeSec: number;
  endTimeSec: number;
  // Deterministic measurements (null if required landmarks were missing/occluded)
  depthDeltaNorm: number | null;        // unit: × median thigh length; + = hip below knee, - = above knee, 0 = level
  depthBorderline: boolean;             // true when |depthDeltaNorm| <= engineering heuristic band near parallel
  backAngleStartDeg: number | null;     // unit: degrees [0, 90] vs horizontal floor at rep start (90 = vertical; Fig 2-5)
  backAngleBottomDeg: number | null;    // unit: degrees [0, 90] vs horizontal floor at bottom (Fig 2-5)
  backAngleAscentDeg: number | null;    // unit: degrees [0, 90] vs horizontal floor at ~30% ascent recovery
  hipAngleBottomDeg: number | null;     // unit: degrees [0, 180] interior torso-hip-femur angle at bottom (Fig 2-5)
  kneeAngleBottomDeg: number | null;    // unit: degrees [0, 180] interior femur-knee-tibia angle at bottom (Fig 2-5)
  backAngleAscentDeltaDeg: number | null; // unit: degrees (ascent - bottom); + = more vertical, - = pitched more horizontal
  bottomDwellSec: number | null;        // unit: seconds spent within engineering heuristic bottom depth band
  barVerticalDisplacementNorm: number | null; // unit: fraction of frame height [0, 1]; always >= 0
  barHorizontalDriftFootRatio: number | null; // unit: × median foot length (outlier-filtered); always >= 0
  barMidfootOffsetFootRatio: number | null;   // unit: × median foot length; + = forward toward toes, - = behind midfoot
  kneeForwardOfToeFootRatio: number | null;   // unit: × median foot length at bottom; + = knee past toes, - = behind toes
  heelLiftNorm: number | null;          // unit: × median foot length vs rep start heel Y; + = heel lifted upward
  headTiltDeg: number | null;           // unit: degrees ear->nose vs horizontal (null unless ear/nose observed & forwardDx > 0); + = up, - = down
  bottomLandmarkStatuses: Record<string, PointStatus>;
  barTrackStatus: PointStatus;
  uncertainties: string[];
}

export interface VideoMetrics {
  videoId: string;
  durationSec: number;
  width: number;
  height: number;
  fpsEstimate: number;
  frameCount: number;
  manualStepsUsed: string[];            // e.g. ["manual_seed_plate"] — always disclosed
  quality: VideoQualityDiagnostics;
  reps: RepMetrics[];
}
```

### Gatekeeper, skill & assessment report
```ts
export interface GatekeeperResult {
  exercise: "barbell-squat" | "other" | "none";
  supported: boolean;
  cameraView: "side" | "front" | "rear" | "oblique" | "unclear";
  suitability: "suitable" | "suitable_with_warnings" | "unsuitable";
  reasons: string[];
  warnings: string[];
  guidance: string[];
  signals: {
    personCountMode: number;
    sideViewRatio: number;
    frontalViewRatio: number;
    feetVisibleFraction: number;
    repCount: number;
    hipVerticalRomThighRatio: number;
    plateOccludedShoulderFraction: number;
    fpsEstimate: number;
  };
}

export interface EngineeringHeuristic {
  id: string;
  metricField: keyof RepMetrics;
  operator: "gt" | "gte" | "lt" | "lte" | "between";
  value: number | [number, number];
  unit: string;
  label: "engineering_heuristic";       // mandatory explicit label; never presented as a PDF rule
  rationale: string;
  borderlineMargin?: number;            // within margin -> cannot_assess
}

export interface SkillRule {
  id: string;
  name: string;
  citations: string[];                  // exact Ref p. 1-35, "<Heading>"[, Figure 2-X]
  pdfStandard: string;                  // verbatim or tightly faithful statement from Ref PDF
  sideView: "assessable" | "conditional" | "not_assessable";
  conditions: string[];                 // required when sideView === "conditional"
  sideViewReason: string;
  engineeringHeuristics: EngineeringHeuristic[]; // empty => cannot_assess ("document defines no measurable threshold")
  coachingGuidance: string;             // strictly grounded in PDF text
}

export interface ExerciseSkill {
  exerciseId: "barbell-squat";
  version: string;
  sourceDocument: string;
  citationRule: string;                 // Ref page = Combined PDF page - 3
  rules: SkillRule[];
}

export type FindingStatus = "meets_standard" | "does_not_meet_standard" | "cannot_assess";

export interface Finding {
  repNumber: number;                    // 0 for video-level rules, 1..N for per-rep rules
  ruleId: string;
  ruleName: string;
  citations: string[];
  status: FindingStatus;                // computed deterministically by evaluator.ts
  timestampSec: number | null;
  frameIndex: number | null;
  observedMeasurement: string | null;   // human-readable observed value + units, or null
  basis: "pdf_rule" | "engineering_heuristic" | "insufficient_evidence";
  heuristicApplied?: string;            // populated and labeled whenever basis === "engineering_heuristic"
  explanation: string;                  // LLM-synthesized at temp=0 from deterministic verdict + citation
  actionableFeedback: string;           // PDF-grounded coaching cue
  uncertaintyNote: string | null;       // explicit caveat (e.g., plate occlusion, borderline parallel)
}

export interface AssessmentReport {
  exerciseId: string;
  skillHash: string;                    // SHA-256 of loaded skill JSON for auditability & live-edit diffs
  overallSummary: string;
  repCount: number;
  disclosures: string[];                // e.g., local processing, manual bar seed, engineering heuristics used
  findings: Finding[];
}

export interface RuleEditDiff {
  previousSkillHash: string;
  currentSkillHash: string;
  changedFindings: Array<{
    repNumber: number;
    ruleId: string;
    beforeStatus: FindingStatus;
    afterStatus: FindingStatus;
    beforeExplanation: string;
    afterExplanation: string;
  }>;
}
```

## Key patterns & architectural decisions

### 1. Deterministic status evaluation + `temperature: 0` LLM synthesis
- `src/lib/skills/evaluator.ts` deterministically evaluates every `SkillRule` against `VideoMetrics` to produce each finding's `status` (`meets_standard` | `does_not_meet_standard` | `cannot_assess`).
- If a rule is `not_assessable`, its `conditions` fail, required landmarks are missing/occluded, depth is borderline, or `engineeringHeuristics` is empty on a qualitative PDF rule, `evaluator.ts` returns `cannot_assess` with an explicit reason (e.g., `"document defines no measurable threshold"`).
- The LLM in `/api/analyze` runs at `temperature: 0` and receives the deterministic verdicts, observed measurements, and exact skill citations—its sole job is writing concise, non-technical explanations and PDF-grounded coaching feedback. It cannot alter statuses or invent rules.
- Because statuses are computed directly from the JSON skill loaded fresh from disk, editing a rule and clicking **Re-run Analysis** on cached `VideoMetrics` produces an immediate, reproducible `RuleEditDiff` without re-tracking the video or risking LLM run-to-run variance.

### 2. Plate occlusion masking & `observed` vs. `estimated` provenance
- In a strict side view, the near-side weight plate frequently covers the lifter's shoulder and hands while MediaPipe still emits high synthetic visibility scores.
- Any MediaPipe landmark whose `(x, y)` falls inside the tracked plate disc (`bar.x, bar.y, bar.radiusNorm`) is automatically downgraded from `observed` to `estimated` with `reason: "occluded_by_plate"`.
- The `<canvas>` renderer draws `observed` points as solid markers and `estimated` points as dashed amber markers with a clear legend, and omits `missing` points.

### 3. Frame-accurate timing via `requestVideoFrameCallback`
- Portrait 9:16 mobile/Shorts videos commonly have variable frame rates (VFR) and rotation metadata. Both frame extraction (`video-sampler.ts`) and overlay sync (`AnnotatedVideoPlayer.tsx`) use `HTMLVideoElement.requestVideoFrameCallback` (reading `metadata.mediaTime`) with a fallback to `video.currentTime` on unsupported browsers, preventing skeleton/bar-path drift relative to the video.

### 4. Dual-stage suitability gating
- **Stage A (`/api/detect`):** Multimodal LLM classifies exercise, camera view (`side` / `front` / `rear` / `oblique` / `unclear`), and gross suitability from 3–5 compact JPEG frames.
- **Stage B (Deterministic Pose Quality Gate):** After pose extraction, TypeScript verifies single-person count, side-view profile geometry, landmark visibility coverage, and framing before running assessment—catching shaky, multi-person, or cropped clips that 3–5 static frames can miss.

## External dependencies & hosting considerations

- **Client-side WASM:** `@mediapipe/tasks-vision` (runs locally in browser; zero server GPU cost).
- **LLM API (server-side only):** Accessed exclusively via Next.js API routes using env var names documented in `.env.example` (never commit secrets).
- **Payload & hosting (estimates — verify in Slice 5):** Raw video stays in the browser. Only 3–5 resized JPEG frames (estimated `<500 KB` total) go to `/api/detect`, and compact `VideoMetrics` JSON (estimated `<100 KB`) goes to `/api/analyze`. Local launch is the primary guaranteed target for the 4–6h time box (and gives instant on-disk live rule editing); Vercel deployment is an optional Slice 5 step using `outputFileTracingIncludes` for `skills/barbell-squat.json`.
