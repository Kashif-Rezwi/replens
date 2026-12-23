# Replens

Automated, document-grounded exercise form analysis in the browser.

Upload a side-view barbell squat video to track body landmarks, barbell path, repetitions, and bottom positions locally on your device, then receive per-repetition coaching feedback grounded strictly in a standalone, live-editable rulebook (`skills/barbell-squat.json`).

> **Live Demo:** [https://replens-ochre.vercel.app](https://replens-ochre.vercel.app) *(use **Session Rule Override** to test live rule edits in production, or edit `skills/barbell-squat.json` directly on disk when running locally)*

## What Replens Does

- **Private, local-first video tracking:** Video decoding, MediaPipe Pose Landmarker (`pose_landmarker_heavy` WASM), barbell/plate tracking, plate-occlusion masking, and rep segmentation run entirely in the browser. Raw video never leaves your device; only compact numeric metrics are sent to the API.
- **Privacy-first suitability gate (`/api/detect`):** Evaluates camera view (`side` vs. `front`/`oblique`/`unclear`), person count, framing, and vertical hip range of motion before grading—blocking misleading squat scores on unsuitable clips and surfacing honest warnings when occlusion or framing limits apply.
- **Standalone runtime skill (`skills/barbell-squat.json`):** Encodes 14 low-bar back squat standards cited directly to Reference pages 1–35 (`Ref p. = Combined PDF p. - 3`). Separates verbatim reference standards from explicitly labeled `engineeringHeuristics[]` and marks frontal-plane / occluded criteria `not_assessable` (`cannot_assess`) instead of guessing.
- **Deterministic grading + grounded coaching (`/api/analyze`):** TypeScript computes `meets_standard` / `does_not_meet_standard` / `cannot_assess` deterministically from the skill file read fresh from disk on every request; Gemini (`temperature: 0`, structured JSON) writes concise, cited explanations and coaching cues without altering verdicts.
- **Synced playback & live rule-edit diffs:** Click any finding timestamp to jump straight to that frame on the `<canvas>` overlay (`observed` solid vs. `estimated` dashed markers). Edit `skills/barbell-squat.json` on disk (or via **Session Rule Override** on read-only hosts) and click **Re-run with latest rules** to inspect an instant before/after diff on cached metrics.

## Repository Structure

```text
skills/
  barbell-squat.json              # Standalone runtime rulebook (Ref pp. 1–35)
src/
  app/
    page.tsx                      # Upload -> Gatekeeper -> Synced Player + Report flow
    api/
      detect/route.ts             # POST: privacy-first deterministic suitability gatekeeper
      analyze/route.ts            # POST: fresh disk skill load -> deterministic grade -> Gemini prose
      skill/route.ts              # GET: live skill JSON & SHA-256 version hash
  lib/
    types.ts                      # Canonical TypeScript contracts
    schemas/
      videoMetrics.ts             # Shared Zod request schemas for /api/detect and /api/analyze
    vision/
      poseTracker.ts              # Browser MediaPipe Heavy WASM + stepped-seek sampler + frontal check
      barTracker.ts               # Inner-core frozen-seed ZNCC plate tracker (1-click seed fallback)
      occlusion.ts                # Outer-disc plate occlusion downgrade (observed -> estimated)
      geometry.ts                 # Pure 2D angle/segment math, scale-collapse guard & motion signals
      repSegmenter.ts             # Deterministic hip-Y rep segmentation & VideoMetrics assembly
    eval/
      loadSkill.ts                # Fresh-from-disk reader (safe skillId path guard), Zod + SHA-256 hash
      detectSuitability.ts        # Deterministic suitability gate (suitable / warnings / unsuitable)
      evaluateRules.ts            # Pure deterministic rule grader & declarative uncertainty filter
      synthesizeFeedback.ts       # @google/genai structured JSON coaching synthesis (temp=0 + fallback)
  components/
    VideoUploader.tsx             # Consumer upload UI, format/length validation, recording tips
    AnnotatedPlayer.tsx           # Synced <video> + rVFC playback, controls, 1-click seed, rep jumps
    UnsuitableGateCard.tsx        # Honest rejection card with re-recording tips & inspect toggle
    player/
      drawOverlay.ts              # Pure 2D <canvas> overlay renderer (skeleton, bar path, plate disc)
      TechnicalDetailsDrawer.tsx  # Collapsible frame/LLM telemetry, heuristic keys & JSON exports
    ReportPanel.tsx               # Overall summary, shimmer skeletons, per-rep cards & live diff banner
docs/
  architecture.md                 # System flow, module map, and data contracts
  EVIDENCE.md                     # Real-video verification & live rule-edit proof
BUILD_NOTE.md                     # Architecture, models, time, API costs, trade-offs, known limits
AI_USAGE_LOG.md                   # AI delegation, human verification, and bugs caught/fixed
```

## Local Setup

### Prerequisites
- **Node.js** `v20+` (tested on `v22.20.0`) and **npm** (`10.9+`)
- A **Google Gemini API key** (server-side only, used by `/api/analyze`)

### 1. Install dependencies
```bash
npm install
```

### 2. Configure environment variables
Copy `.env.example` to `.env.local` (or `.env`) and fill in your server-side API key:
```bash
cp .env.example .env.local
```

| Variable | Required | Description |
|---|---|---|
| `GEMINI_API_KEY` | Yes | Server-side Google Gemini API key for `/api/analyze` |
| `GEMINI_MODEL` | No | Optional primary Gemini model ID override (defaults to `gemini-3.1-flash-lite`) |
| `GEMINI_FALLBACK_MODEL` | No | Optional comma-separated fallback Gemini model IDs (e.g. `gemini-3.5-flash-lite,gemini-3.8-flash`) |

> Never commit `.env` or `.env.local`—both are gitignored.

### 3. Run the app locally
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) and upload a side-view barbell squat clip (`MP4`, `MOV`, or `WebM`, up to `60s` / `100 MB`).

### 4. Run automated checks
```bash
npm test            # Vitest unit suite (vision, occlusion, skill loader, evaluator, gatekeeper)
npm run typecheck   # TypeScript strict check (tsc --noEmit)
npm run build       # Production Next.js build
```

## Live Rule-Edit Demo (Zero Code Changes)

1. Upload a side-view squat clip and wait for the **Document-Grounded Form Assessment** to render. Note the active skill hash (e.g., `4a4e0a4d6b2e (disk)`).
2. Open [`skills/barbell-squat.json`](skills/barbell-squat.json), find `"id": "bar-path-verticality"`, and change `"max_bar_horizontal_drift_foot_ratio"` `"value"` from `0.45` to `0.30` (then save).
3. Click **Re-run with latest rules** in the UI (no video re-tracking needed).
4. `/api/analyze` reads `skills/barbell-squat.json` fresh from disk, updates the SHA-256 hash, flips affected reps deterministically, and displays the **Live Rule-Edit Diff** banner showing exact `Before → After` status changes.
5. On read-only serverless deployments (such as Vercel), use the **Session Rule Override** editor right beside **Re-run with latest rules** to test rule edits live in-browser.

## Documentation

- [docs/architecture.md](docs/architecture.md) — Data flow, module boundaries, and canonical contracts
- [BUILD_NOTE.md](BUILD_NOTE.md) — Architecture, model/tool choices, actual time spent, API costs, disclosures, trade-offs, and limits
- [AI_USAGE_LOG.md](AI_USAGE_LOG.md) — AI delegation, manual inspection, and real bugs caught and fixed
- [docs/EVIDENCE.md](docs/EVIDENCE.md) — Common sample verification, difficult-video tracking, and live rule-edit proof
