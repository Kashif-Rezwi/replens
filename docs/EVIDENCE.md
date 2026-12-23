# Verification Evidence — Replens

> Live end-to-end verification across the common sample video (`SAMPLE-01`), a live on-disk skill rule edit (`SKILL-EDIT-01`), and a structured slot for an additional difficult/unsuitable clip (`DIFF-01`). All observations below were measured directly on the production Next.js build (`npm run build && npx next start`).

## 1. Test Corpus & Disclosures

- **Manual acquisition disclosure:** v1 processes local video file uploads in the browser (no server-side YouTube downloading). Acquiring the common sample YouTube Short (`https://www.youtube.com/shorts/TRvg083BrXY`) as local `Back Squat (side view).mp4` is an explicitly disclosed manual step.
- **Privacy disclosure:** Video decoding, MediaPipe Pose Landmarker Heavy (WASM), and plate tracking run locally in the browser. Zero raw video frames leave the device—both `/api/detect` and `/api/analyze` receive compact numeric metrics only.

| Case ID | Video | Source | Expected Outcome | Status |
|---|---|---|---|---|
| `SAMPLE-01` | `Back Squat (side view).mp4` (`608×1080` portrait 9:16, `7.92 s`, 2 reps) | [YouTube Shorts `TRvg083BrXY`](https://www.youtube.com/shorts/TRvg083BrXY) (common sample from brief p. 1, manually downloaded locally) | `suitable_with_warnings` gatekeeper; 2 reps + bottom frames detected; `auto_plate` bar path tracked; honest `cannot_assess` on plate-occluded/scale-collapsed rules; verified Ref pp. 1–35 citations | **Verified** |
| `SKILL-EDIT-01` | `SAMPLE-01` re-run on cached `VideoMetrics` after editing `skills/barbell-squat.json` on disk (`0.45 → 0.30`) | Zero code edits; clicked **Re-run with latest rules** | Immediate SHA-256 hash update (`4a4e0a4d6b2e → fbf376eea74e`) and deterministic `Live Rule-Edit Diff` flipping Reps 1–2 `bar-path-verticality` | **Verified** |
| `DIFF-01` | Difficult / Unsuitable Video #1 | *Not yet present on disk — ready for user test clip (see Section 3 below for exact clip suggestions & automated unit-test coverage)* | Honest `/api/detect` `unsuitable` rejection (skipping LLM cost) or `cannot_assess` with plain-English re-recording guidance | **Slot Ready** (unit-tested in `detect.test.ts`; awaiting real clip upload) |

---

## 2. Common Sample Verification (`SAMPLE-01`)

- **Video details:** `608×1080` portrait (9:16), `7.918 s`, `120` stepped-seek frames (`0.000 s → 7.878 s`, `0.04 s` tail gap), `15.2 fps`, **2 full barbell squat reps** observed manually (Rep 1 bottom at `1.933 s · Frame #29`, Rep 2 bottom at `6.200 s · Frame #93`).
- **Manual steps / fallbacks triggered:** None during tracking (`barTracking.source = "auto_plate"`, `manualSeedUsed = false`).
- **Suitability gate (`/api/detect`):** Returned `suitable_with_warnings` (`cameraView: "side"`, `repCount: 2`), surfacing two honest warnings before grading:
  1. Weight plate covers the near-side shoulder in `100%` of frames — torso back-angle and hip-drive checks will be marked `Cannot assess` rather than guessed.
  2. Bottom-frame landmarks were borderline near parallel or compressed under occlusion — squat depth will be marked `Cannot assess` for manual visual verification.

![Rep 1 bottom frame overlay showing cyan bar path, outer bumper-plate disc, solid observed vs dashed estimated landmarks, and bottom badge](evidence/sample-01-overlay-rep1-bottom.png)

### 2.1 Landmark Placement (`observed` vs. `estimated` vs. `missing`)
- **Zero pose dropouts:** `0 / 120` zero-pose frames after WebGL dual warm-up (`VIDEO` + `IMAGE` modes) + `pose_landmarker_heavy` + video-wide near-side lock.
- **Plate-disc occlusion honesty:** The outer bumper plate (`radiusNorm = 0.1458`) covers the lifter's near-side shoulder across `100%` of frames (`plateOccludedShoulderFraction = 1.0`). `occlusion.ts` accurately downgraded `shoulder` from `observed` → `estimated` (`reason: "occluded_by_plate"`), rendered visually as a dashed amber circle instead of a solid green dot.
- **Bottom anatomical scale-collapse honesty:** At Rep 1 bottom (`1.933 s · #29`) and Rep 2 bottom (`6.200 s · #93`), heavy plate occlusion caused BlazePose's torso/thigh/foot segment lengths to shrink `>20%` relative to the standing median (floating the hip marker upward on the shirt). `flagAnatomicalScaleCollapse` caught this deterministically, downgraded affected bottom landmarks to `estimated`, marked `depthBorderline = true`, omitted `heelLiftNorm` (`null`), and anchored `midfoot` to standing frames—preventing bogus shallow-depth or heel-lift fail verdicts.
- **Canvas sync & clickable seek:** Clicking **`Jump to 1.93s · #29`** in the report seeked `<video>` cleanly to `1.933 s` with `<canvas>` markers aligned on the 9:16 portrait frame (`object-contain` + DPR scaling).

### 2.2 Barbell Path Tracking
- **Automatic plate lock:** `auto_plate` locked onto the inner hub/core (`<= 0.50 × outerRadius`, frozen-seed ZNCC) and tracked **`118 / 120` observed + `2 / 120` estimated (`0` missing)** with zero background freeze and zero shoulder-proxy substitution.
- **Rep consistency:**
  - Rep 1: `barVerticalDisplacementNorm = 0.284`, `barHorizontalDriftFootRatio = 0.35 × foot length`, `barMidfootOffsetFootRatio = +0.25 × foot length`.
  - Rep 2: `barVerticalDisplacementNorm = 0.279`, `barHorizontalDriftFootRatio = 0.37 × foot length`, `barMidfootOffsetFootRatio = +0.17 × foot length`.

### 2.3 Source Grounding & Spot-Checked Citations (`Ref p. = Combined PDF p. - 3`)
All 14 rules in `skills/barbell-squat.json` were extracted and verified programmatically against `pdftotext` output of Combined PDF pp. 4–38 (`Ref pp. 1–35`). Spot check on rendered findings:
- `squat-depth` → `Ref p. 2 · The Squat · Figure 2-1` (Combined PDF p. 5: *"The top of the patella (A) and the hip joint, as identified by the apex in the crease of the shorts (B). The B side of the plane formed by these two points must drop below parallel with the ground."*), `Ref p. 15`, `Ref p. 17 · Figure 2-10`, `Ref p. 33`, `Ref p. 35`.
- `bar-path-verticality` → `Ref p. 6 · Loaded Human Movement` (Combined PDF p. 9: *"a straight vertical line is also the most efficient bar path"*), `Ref pp. 11–12 · Figure 2-7`, `Ref p. 32 · Figure 2-22`.
- `bar-over-midfoot` → `Ref p. 8 · Loaded Human Movement` (Combined PDF p. 11: *"the midfoot is exactly halfway between either end of the sole of the shoe"*; notes light-load forward balance caveat), `Ref p. 9 · Figure 2-5`, `Ref p. 10 · Figure 2-6`, `Ref p. 11`.
- `back-angle` / `hip-drive` → `Ref p. 9 · Figure 2-5`, `Ref p. 13 · Figure 2-8`, `Ref p. 22–23 · Figures 2-13, 2-14`, `Ref p. 32 · Figure 2-22`, `Ref p. 35`.
- **Heuristic separation:** Every numeric cutoff applied (`≤ 0.45 × foot length`, `|offset| ≤ 0.45 × foot length from midfoot`) is visibly badged `Heuristic limit: ...` and explained as an engineering heuristic—never presented as a PDF cutoff.

### 2.4 Final Assessment Output (`SAMPLE-01`)
- **Skill hash:** `4a4e0a4d6b2e (disk)` · **Model:** `gemini-3.1-flash-lite` (`thinkingBudget: 0`, `temperature: 0`) · **Cost:** `~$0.0022` (`3,445` in / `868` out, `2.8 s` warm).
- **Verdict counts:** **`4 Meets standard · 0 Does not meet · 18 Cannot assess (12 per-rep · 6 non-side-view)`**:
  - **Meets standard (4):** `bar-path-verticality` (Reps 1 & 2: `0.35`, `0.37 ≤ 0.45 × foot length`) and `bar-over-midfoot` (Reps 1 & 2: `+0.25`, `+0.17`, `|offset| ≤ 0.45 × foot length`, noting unknown barbell weight per Ref p. 8).
  - **Cannot assess — per-rep (12):** `squat-depth`, `back-angle`, `hip-drive`, `foot-balance-heels-flat`, `knee-forward-travel`, and `eye-gaze-neck` across Reps 1–2, each with rule-scoped uncertainties (zero cross-rule uncertainty bleed) and camera/visual-verification guidance rather than false fault coaching.
  - **Cannot assess — non-side-view (6, deterministic at 0 LLM tokens):** `bar-placement`, `stance-width-toe-angle`, `knees-out-tracking`, `grip-and-wrists`, `back-rigidity-flatness`, `rack-height-and-walkout`.

![Overall Summary, Tracking & Framing Notes banner, and Rep 1 Per-Rep Findings cards](evidence/sample-01-report-summary.png)

---

## 3. Live Skill-Rule Edit Proof (`SKILL-EDIT-01`)

- **File edited on disk:** `skills/barbell-squat.json` (**zero application code edits, zero video re-tracking**)
- **Exact change:** Under `rules[id="bar-path-verticality"].evaluationSpec.engineeringHeuristics[0]`, tightened `max_bar_horizontal_drift_foot_ratio` `"value"` from `0.45` → `0.30` and saved.
- **Action:** Clicked **Re-run with latest rules** on cached `VideoMetrics`.
- **Observed result:**
  - **Skill hash updated immediately:** `4a4e0a4d6b2e → fbf376eea74e`
  - **Live Rule-Edit Diff banner (`2 status changes`):**
    - `Rep 1 · Vertical Bar Path` (`0.35 × foot length`): **`Meets standard → Does not meet standard`**
    - `Rep 2 · Vertical Bar Path` (`0.37 × foot length`): **`Meets standard → Does not meet standard`**
  - **Summary counts flipped:** `4 Meets · 0 Does not meet · 18 Cannot assess` → **`2 Meets · 2 Does not meet · 18 Cannot assess`**.
- **Cleanup:** Reverted `max_bar_horizontal_drift_foot_ratio` back to `0.45` (`4a4e0a4d6b2e`) after capturing evidence.

![Live Rule-Edit Diff banner showing hash 4a4e0a4d6b2e to fbf376eea74e and Reps 1 and 2 flipping from Meets standard to Does not meet standard](evidence/skill-edit-01-diff.png)

---

## 4. Difficult / Unsuitable Recording Verification (`DIFF-01`)

> **Status: Awaiting real difficult/unsuitable clip on disk.** No second video file was present locally during automated verification—results below are **not** fabricated. Automated unit coverage for all unsuitable paths lives in [`src/lib/eval/__tests__/detect.test.ts`](../src/lib/eval/__tests__/detect.test.ts) (6/6 passing: front view, multi-person, zero-rep/non-squat, severely cropped feet, partially cropped feet, plate-occluded warnings).

### Suggested Clip to Drop In & Record Before Final Submission
Pick any 5–15 s clip of one of the following (phone recording or public clip):
- **Option A (Recommended):** A **front-view squat** video (verifies `frontalViewRatio > 0.45` → `/api/detect` returns `unsuitable`, `cameraView: "front"`, blocks misleading squat grading, skips LLM spend, and shows side-view re-recording tips).
- **Option B:** A **non-squat / upper-body / standing clip** (e.g., bench press, curls, or walking — verifies `reps.length === 0` + low `hipVerticalRomThighRatio` → `unsuitable`, `exercise: "other"`).
- **Option C:** A **cropped-feet or multi-person gym clip** (verifies `feetVisibleFraction < 0.35` or `personCountMode > 1` → `unsuitable` with actionable guidance + **Inspect tracking anyway** toggle).

### Real-Clip Observation Template (Fill After Running Your Clip)
- **Video file & specs:** `[filename, resolution, duration, why difficult/unsuitable]`
- **`/api/detect` verdict:** `[unsuitable / suitable_with_warnings · cameraView · repCount · reasons]`
- **LLM cost avoided?:** `[Yes — skipped /api/analyze on unsuitable | N/A if suitable_with_warnings]`
- **Overlay inspection (`Inspect tracking anyway`):** `[landmark & bar-tracker observations]`
- **Screenshot:** `![Difficult video gatekeeper result](evidence/diff-01-result.png)` *(save screenshot here once tested)*
