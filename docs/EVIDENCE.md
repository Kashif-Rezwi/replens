# Verification Evidence — Replens

> Working deliverable per `.context/AI_Engineer_Hiring_Assignment.pdf` (p. 3). Document live end-to-end verification on the common sample video, at least one difficult/unsuitable video, and a live skill-rule edit.

## 1. Test Corpus & Disclosures

- **Manual acquisition disclosure:** v1 processes local video file uploads in the browser (no server-side YouTube downloading). Acquiring the common sample YouTube Short (`TRvg083BrXY`) as a local `.mp4` file is an explicitly disclosed manual step.
- **Inaccessible common sample fallback (PDF p. 3):** If `https://www.youtube.com/shorts/TRvg083BrXY` becomes inaccessible or fails to download during testing, we will report that explicitly here and identify the exact substitute side-view multi-rep barbell squat recording used.

| Case ID | Video | Source | Expected Outcome | Status |
|---|---|---|---|---|
| `SAMPLE-01` | Common Sample Squat Video | [YouTube Shorts `TRvg083BrXY`](https://www.youtube.com/shorts/TRvg083BrXY) (linked on PDF p. 1; manually downloaded to gitignored `.context/`) | Detected as side-view barbell squat; all reps & bottom frames segmented; `requestVideoFrameCallback` overlays stay synced on 9:16 video; cited per-rep assessment | *Pending Slice 1–3* |
| `DIFF-01` | Difficult / Unsuitable Video #1 | *TBD (e.g., front-view squat, non-squat exercise, or heavily occluded/shaky clip)* | Honest `unsuitable` gatekeeper / Pose Quality Gate rejection or `cannot_assess` with concrete reasons—zero fabricated scores | *Pending Slice 4* |
| `SKILL-EDIT-01` | Live Skill-Rule Edit Test | `SAMPLE-01` re-run via cached `VideoMetrics` after editing `skills/barbell-squat.json` (zero app code changes) | Deterministic `RuleEditDiff` reflects edited rule immediately with updated `skillHash` | *Pending Slice 3* |

---

## 2. Common Sample Verification (`SAMPLE-01`)

- **Video details:** *Duration, resolution (portrait 9:16 check), VFR/FPS estimate, rep count observed manually, camera angle, bar style (low-bar vs. high-bar).*
- **Manual steps / fallbacks triggered:** *Record whether auto plate tracker locked or 1-click first-frame plate seed / `cannot_assess` triggered.*
- **Dual gate output (`/api/detect` + Pose Quality Gate):** *Record detected exercise, view, suitability, visibility coverage, and latency.*

### 2.1 Landmark Placement (`observed` vs. `estimated` vs. `missing`)
- *Verify hip, knee, ankle, heel/toe, and torso/shoulder tracking at standing, descent, bottom, and ascent frames.*
- *Verify `requestVideoFrameCallback` alignment at every rep bottom frame (zero drift on portrait/VFR clip).*
- *Verify plate-disc occlusion downgrade (any shoulder/landmark inside the plate disc marked `estimated`, not `observed`).*

### 2.2 Barbell Path Tracking
- *Verify tracked plate/bar path against actual bar motion across every rep (confirming shoulder proxy was never used).*
- *Record midfoot reference accuracy, horizontal drift measurement, and any frames where tracking degraded.*

### 2.3 Source Grounding & Citations
- *Audit every finding's citation against `.context/AI_Engineer_Hiring_Assignment.pdf` using `Ref = Combined PDF - 3` (Ref pp. 1–35).*
- *Confirm verbatim `pdfStandard` vs. explicitly labeled `engineering_heuristic` separation, zero invented PDF thresholds, and zero generic squat advice.*

### 2.4 Final Feedback & Actionable Coaching
- *Record rep count, per-rep statuses (`meets_standard` / `does_not_meet_standard` / `cannot_assess`), clickable timestamp seek accuracy, borderline depth handling, coaching usefulness, and uncertainty notes.*

---

## 3. Difficult / Unsuitable Recording Verification (`DIFF-01`)

- **Video details & why it is difficult/unsuitable:** *TBD*
- **Dual gate output (`/api/detect` + Pose Quality Gate):** *TBD*
- **Landmark placement / bar path behavior (if reached):** *TBD*
- **Source grounding & final feedback honesty:** *Confirm the app refused to guess or explicitly returned `cannot_assess` with clear user-facing explanation.*

---

## 4. Live Skill-Rule Edit Proof (`SKILL-EDIT-01`)

- **File edited:** `skills/barbell-squat.json` (zero application code edits)
- **Exact rule change made:** *TBD*
- **Previous `skillHash` → New `skillHash`:** *TBD*
- **`RuleEditDiff` (BEFORE vs. AFTER on cached `VideoMetrics`):** *TBD*
