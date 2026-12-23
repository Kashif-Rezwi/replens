import type {
  BarTrackPoint,
  FrameData,
  LandmarkPoint,
  PointStatus,
  RepMetrics,
  VideoMetrics,
  VideoQualityDiagnostics,
} from "@/lib/types";

/**
 * Deterministic rep segmentation and side-view biomechanics calculator.
 *
 * IMPORTANT: Every numeric constant below is an engineering heuristic for signal processing
 * or vision tolerance—NEVER a rule from the reference PDF.
 */
const HIP_SMOOTH_WINDOW_SEC = 0.25; // engineering heuristic: time-aware hip smoothing (~3 frames at 10-15fps, 5 at 20fps)
const MAX_GAP_BRIDGE_SEC = 0.4; // engineering heuristic: bridge brief pose dropouts up to 0.4s for segmentation only
const MIN_REP_DESCENT_THIGH_RATIO = 0.25; // engineering heuristic: min hip drop to count as a squat attempt
const MIN_REP_RECOVERY_FRACTION = 0.6; // engineering heuristic: min ascent recovery to exclude incomplete trailing dips
const MIN_REP_SEPARATION_SEC = 1.0; // engineering heuristic: min spacing between distinct rep bottoms
const STANDING_RECOVERY_FRACTION = 0.15; // engineering heuristic: within 15% of standing baseline marks rep boundary
const DEPTH_BORDERLINE_BAND = 0.08; // engineering heuristic: ±8% of thigh length near parallel -> borderline/cannot_assess
const BOTTOM_DWELL_DEPTH_BAND = 0.03; // engineering heuristic: within 3% of bottom depth counts as dwell time
const ASCENT_CHECK_RECOVERY_FRACTION = 0.3; // engineering heuristic: measure early-ascent torso shift at 30% ascent
const MIN_BAR_REP_COVERAGE = 0.6; // engineering heuristic: min non-missing bar frames inside a rep
const BAR_PREFER_OBSERVED_FRACTION = 0.6; // engineering heuristic: prefer observed-only bar points for drift when >=60% observed
const MIN_QUALITY_OBSERVED_CORE = 0.5; // engineering heuristic: min observed hip/knee/ankle coverage for quality gate
const MULTI_PERSON_WARNING_FRACTION = 0.1; // engineering heuristic: >10% multi-person frames flags quality warning
const LOW_FPS_WARNING_THRESHOLD = 12; // engineering heuristic: avoid false warnings on normal half-rate 30fps (~14.8 fps) clips
const SCALE_COLLAPSE_DEVIATION = 0.2; // engineering heuristic: >20% torso/foot deviation from standing median indicates BlazePose collapse
const THIGH_COLLAPSE_DEVIATION = 0.25; // engineering heuristic: >25% thigh deviation (allows ~15% natural 30-deg knees-out 2D foreshortening)
const STANDING_HIP_QUANTILE = 0.35; // engineering heuristic: top 35% highest-hip frames represent standing anatomical baseline

const CORE_LANDMARKS: Array<keyof FrameData["landmarks"]> = [
  "shoulder",
  "hip",
  "knee",
  "ankle",
  "heel",
  "footIndex",
];

export interface ComputeVideoMetricsInput {
  videoId?: string;
  frames: FrameData[];
  barTrack?: BarTrackPoint[];
  durationSec: number;
  width: number;
  height: number;
  fpsEstimate: number;
  multiPersonFrames?: number;
  zeroPersonFrames?: number;
  manualStepsUsed?: string[];
}

interface StandingAnatomicalBaselines {
  torsoPx: number | null;
  thighPx: number | null;
  footPx: number | null;
  midfootPxX: number | null;
  toePxX: number | null;
}

function toPx(pt: LandmarkPoint, width: number, height: number): { x: number; y: number } {
  return { x: pt.x * width, y: pt.y * height };
}

function segLenPx(
  a: LandmarkPoint,
  b: LandmarkPoint,
  width: number,
  height: number
): number | null {
  if (a.status === "missing" || b.status === "missing") return null;
  const pa = toPx(a, width, height);
  const pb = toPx(b, width, height);
  return Math.hypot(pa.x - pb.x, pa.y - pb.y);
}

function round(val: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function median3(a: number, b: number, c: number): number {
  if (a > b) {
    if (b > c) return b;
    return a > c ? c : a;
  }
  if (a > c) return a;
  return b > c ? c : b;
}

function medianFilter1D(values: number[]): number[] {
  if (values.length < 3) return values;
  return values.map((v, i) =>
    i === 0 || i === values.length - 1 ? v : median3(values[i - 1], v, values[i + 1])
  );
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/** Computes standing-frame rigid-segment & stationary-foot baselines (least affected by bottom occlusion) */
function computeStandingBaselines(
  frames: FrameData[],
  width: number,
  height: number
): StandingAnatomicalBaselines {
  const validHipFrames = frames.filter((f) => f.landmarks.hip.status !== "missing");
  const sortedByHipY = [...validHipFrames].sort((a, b) => a.landmarks.hip.y - b.landmarks.hip.y);
  const standingFrames =
    sortedByHipY.length > 0
      ? sortedByHipY.slice(0, Math.max(3, Math.ceil(sortedByHipY.length * STANDING_HIP_QUANTILE)))
      : frames;

  const collect = (subset: FrameData[]) => {
    const torsos: number[] = [];
    const thighs: number[] = [];
    const feet: number[] = [];
    const midfeetX: number[] = [];
    const toesX: number[] = [];

    for (const f of subset) {
      const t = segLenPx(f.landmarks.shoulder, f.landmarks.hip, width, height);
      if (t !== null && t > 4) torsos.push(t);
      const th = segLenPx(f.landmarks.hip, f.landmarks.knee, width, height);
      if (th !== null && th > 4) thighs.push(th);
      const ft = segLenPx(f.landmarks.heel, f.landmarks.footIndex, width, height);
      if (ft !== null && ft > 4) {
        feet.push(ft);
        const hlX = f.landmarks.heel.x * width;
        const tiX = f.landmarks.footIndex.x * width;
        midfeetX.push((hlX + tiX) * 0.5);
        toesX.push(tiX);
      }
    }
    return {
      torsoPx: median(torsos),
      thighPx: median(thighs),
      footPx: median(feet),
      midfootPxX: median(midfeetX),
      toePxX: median(toesX),
    };
  };

  const standing = collect(standingFrames);
  const all = collect(frames);

  return {
    torsoPx: standing.torsoPx ?? all.torsoPx,
    thighPx: standing.thighPx ?? all.thighPx,
    footPx: standing.footPx ?? all.footPx,
    midfootPxX: standing.midfootPxX ?? all.midfootPxX,
    toePxX: standing.toePxX ?? all.toePxX,
  };
}

function downgradeCollapse(pt: LandmarkPoint): LandmarkPoint {
  if (pt.status !== "observed") return pt;
  return {
    ...pt,
    status: "estimated",
    reason: "anatomical_scale_collapse",
  };
}

/**
 * Pure helper that detects per-frame BlazePose anatomical scale collapse (>20% deviation in
 * torso, thigh, or foot length vs. standing median) and downgrades affected observed landmarks
 * to "estimated" (reason: "anatomical_scale_collapse") so both the overlay and VideoMetrics
 * reflect honest tracking certainty.
 */
export function flagAnatomicalScaleCollapse(
  frames: FrameData[],
  width: number,
  height: number
): FrameData[] {
  if (frames.length < 5) return frames;
  const base = computeStandingBaselines(frames, width, height);

  return frames.map((frame) => {
    const lm = frame.landmarks;
    const torso = segLenPx(lm.shoulder, lm.hip, width, height);
    const thigh = segLenPx(lm.hip, lm.knee, width, height);
    const foot = segLenPx(lm.heel, lm.footIndex, width, height);

    const torsoBad =
      torso !== null &&
      base.torsoPx !== null &&
      Math.abs(torso - base.torsoPx) / base.torsoPx > SCALE_COLLAPSE_DEVIATION;
    const thighBad =
      thigh !== null &&
      base.thighPx !== null &&
      Math.abs(thigh - base.thighPx) / base.thighPx > THIGH_COLLAPSE_DEVIATION;
    const footBad =
      foot !== null &&
      base.footPx !== null &&
      Math.abs(foot - base.footPx) / base.footPx > SCALE_COLLAPSE_DEVIATION;

    if (!torsoBad && !thighBad && !footBad) return frame;

    const next = { ...lm };
    if (torsoBad) {
      next.shoulder = downgradeCollapse(next.shoulder);
      next.hip = downgradeCollapse(next.hip);
    }
    if (thighBad) {
      next.hip = downgradeCollapse(next.hip);
      next.knee = downgradeCollapse(next.knee);
    }
    if (footBad) {
      next.heel = downgradeCollapse(next.heel);
      next.footIndex = downgradeCollapse(next.footIndex);
    }
    return { ...frame, landmarks: next };
  });
}

/**
 * Back angle relative to horizontal floor in degrees [0, 90] (Ref p. 9, Figure 2-5).
 * 90 deg = vertical torso, 45 deg = 45-degree lean, 0 deg = horizontal torso.
 */
export function computeBackAngleDeg(
  shoulder: LandmarkPoint,
  hip: LandmarkPoint,
  width: number,
  height: number
): number | null {
  if (shoulder.status === "missing" || hip.status === "missing") return null;
  const s = toPx(shoulder, width, height);
  const h = toPx(hip, width, height);
  const dx = Math.abs(s.x - h.x);
  const dy = Math.abs(h.y - s.y);
  if (dx < 1e-4 && dy < 1e-4) return null;
  return round((Math.atan2(dy, dx) * 180) / Math.PI, 1);
}

/**
 * Interior angle in degrees [0, 180] formed at `vertex` between `a -> vertex` and `c -> vertex`.
 * Used for hip angle (shoulder-hip-knee) and knee angle (hip-knee-ankle) per Ref p. 9, Figure 2-5.
 */
export function computeInteriorAngleDeg(
  a: LandmarkPoint,
  vertex: LandmarkPoint,
  c: LandmarkPoint,
  width: number,
  height: number
): number | null {
  if (a.status === "missing" || vertex.status === "missing" || c.status === "missing") {
    return null;
  }
  const pa = toPx(a, width, height);
  const pv = toPx(vertex, width, height);
  const pc = toPx(c, width, height);

  const v1x = pa.x - pv.x;
  const v1y = pa.y - pv.y;
  const v2x = pc.x - pv.x;
  const v2y = pc.y - pv.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 < 1e-4 || m2 < 1e-4) return null;

  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
  return round((Math.acos(cos) * 180) / Math.PI, 1);
}

/**
 * Smooths hip Y with a time-aware moving average (~0.25s) and bridges short gaps (<= 0.4s)
 * strictly for segmentation without mutating FrameData statuses.
 */
function buildSmoothedHipY(frames: FrameData[], fpsEstimate: number): Array<number | null> {
  const raw: Array<number | null> = frames.map((f) =>
    f.landmarks.hip.status !== "missing" ? f.landmarks.hip.y : null
  );

  const filled = [...raw];
  for (let i = 0; i < filled.length; i += 1) {
    if (filled[i] !== null) continue;
    let prev = i - 1;
    while (prev >= 0 && raw[prev] === null) prev -= 1;
    let next = i + 1;
    while (next < filled.length && raw[next] === null) next += 1;
    if (prev >= 0 && next < filled.length) {
      const gapSec = frames[next].mediaTimeSec - frames[prev].mediaTimeSec;
      if (gapSec <= MAX_GAP_BRIDGE_SEC) {
        const dt = Math.max(1e-4, gapSec);
        const t = (frames[i].mediaTimeSec - frames[prev].mediaTimeSec) / dt;
        filled[i] = raw[prev]! + t * (raw[next]! - raw[prev]!);
      }
    }
  }

  const effectiveFps = fpsEstimate > 1 ? fpsEstimate : 15;
  const rawWin = Math.max(3, Math.round(effectiveFps * HIP_SMOOTH_WINDOW_SEC));
  const windowFrames = rawWin % 2 === 0 ? rawWin - 1 : rawWin;
  const half = Math.floor(windowFrames / 2);

  return filled.map((val, i) => {
    if (val === null) return null;
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(filled.length - 1, i + half); j += 1) {
      if (filled[j] !== null) {
        sum += filled[j]!;
        count += 1;
      }
    }
    return count > 0 ? sum / count : null;
  });
}

interface RepRange {
  startIdx: number;
  bottomIdx: number;
  endIdx: number;
}

function segmentReps(
  frames: FrameData[],
  smoothedHipY: Array<number | null>,
  thighLenNormY: number
): RepRange[] {
  const validY = smoothedHipY.filter((v): v is number => v !== null);
  if (validY.length < 5) return [];

  const standingY = percentile(validY, 0.2)!;
  const minDrop = Math.max(0.04, thighLenNormY * MIN_REP_DESCENT_THIGH_RATIO);

  const candidates: number[] = [];
  for (let i = 1; i < smoothedHipY.length - 1; i += 1) {
    const curr = smoothedHipY[i];
    if (curr === null) continue;
    let prevIdx = i - 1;
    while (prevIdx >= 0 && smoothedHipY[prevIdx] === null) prevIdx -= 1;
    let nextIdx = i + 1;
    while (nextIdx < smoothedHipY.length && smoothedHipY[nextIdx] === null) nextIdx += 1;
    if (prevIdx < 0 || nextIdx >= smoothedHipY.length) continue;

    if (curr >= smoothedHipY[prevIdx]! && curr >= smoothedHipY[nextIdx]! && curr - standingY >= minDrop) {
      candidates.push(i);
    }
  }

  const mergedBottoms: number[] = [];
  for (const idx of candidates) {
    if (mergedBottoms.length === 0) {
      mergedBottoms.push(idx);
      continue;
    }
    const lastIdx = mergedBottoms[mergedBottoms.length - 1];
    const dt = frames[idx].mediaTimeSec - frames[lastIdx].mediaTimeSec;
    if (dt < MIN_REP_SEPARATION_SEC) {
      if ((smoothedHipY[idx] ?? -1) > (smoothedHipY[lastIdx] ?? -1)) {
        mergedBottoms[mergedBottoms.length - 1] = idx;
      }
    } else {
      mergedBottoms.push(idx);
    }
  }

  const reps: RepRange[] = [];
  for (let r = 0; r < mergedBottoms.length; r += 1) {
    const roughBottomIdx = mergedBottoms[r];
    const bottomY = smoothedHipY[roughBottomIdx]!;
    const dropAmp = bottomY - standingY;
    const recoveryCutoffY = standingY + dropAmp * STANDING_RECOVERY_FRACTION;

    const prevBound = r > 0 ? mergedBottoms[r - 1] : 0;
    const nextBound = r < mergedBottoms.length - 1 ? mergedBottoms[r + 1] : frames.length - 1;

    let startIdx = roughBottomIdx;
    let bestStartY = bottomY;
    for (let i = roughBottomIdx - 1; i >= prevBound; i -= 1) {
      const y = smoothedHipY[i];
      if (y === null) continue;
      if (y < bestStartY) {
        bestStartY = y;
        startIdx = i;
      }
      if (y <= recoveryCutoffY) break;
    }

    let endIdx = roughBottomIdx;
    let bestEndY = bottomY;
    for (let i = roughBottomIdx + 1; i <= nextBound; i += 1) {
      const y = smoothedHipY[i];
      if (y === null) continue;
      if (y < bestEndY) {
        bestEndY = y;
        endIdx = i;
      }
      if (y <= recoveryCutoffY) break;
    }

    const ascentRecovery = bottomY - bestEndY;
    const descentDrop = bottomY - bestStartY;
    if (
      descentDrop < minDrop ||
      ascentRecovery < dropAmp * MIN_REP_RECOVERY_FRACTION ||
      startIdx >= roughBottomIdx ||
      endIdx <= roughBottomIdx
    ) {
      continue;
    }

    let exactBottomIdx = roughBottomIdx;
    let deepestRawY = -Infinity;
    for (
      let i = Math.max(startIdx + 1, roughBottomIdx - 3);
      i <= Math.min(endIdx - 1, roughBottomIdx + 3);
      i += 1
    ) {
      const hip = frames[i].landmarks.hip;
      if (hip.status !== "missing" && hip.y > deepestRawY) {
        deepestRawY = hip.y;
        exactBottomIdx = i;
      }
    }

    reps.push({ startIdx, bottomIdx: exactBottomIdx, endIdx });
  }

  return reps;
}

function inferMajorityFacing(frames: FrameData[]): "left" | "right" | "unknown" {
  let leftVotes = 0;
  let rightVotes = 0;
  for (const f of frames) {
    if (f.facing === "left") leftVotes += 1;
    else if (f.facing === "right") rightVotes += 1;
  }
  if (leftVotes === 0 && rightVotes === 0) return "unknown";
  return rightVotes >= leftVotes ? "right" : "left";
}

function buildQualityDiagnostics(
  frames: FrameData[],
  fpsEstimate: number,
  multiPersonFrames: number,
  zeroPersonFrames: number
): VideoQualityDiagnostics {
  const n = Math.max(1, frames.length);
  const observedCoverage: Record<string, number> = {};

  for (const key of CORE_LANDMARKS) {
    const obsCount = frames.filter((f) => f.landmarks[key].status === "observed").length;
    observedCoverage[key] = round(obsCount / n, 3);
  }

  const plateOccludedShoulderCount = frames.filter(
    (f) => f.landmarks.shoulder.reason === "occluded_by_plate"
  ).length;
  const plateOccludedShoulderFraction = round(plateOccludedShoulderCount / n, 3);

  const feetVisibleCount = frames.filter(
    (f) => f.landmarks.heel.status !== "missing" && f.landmarks.footIndex.status !== "missing"
  ).length;
  const feetVisibleFraction = round(feetVisibleCount / n, 3);

  const sideFrames = frames.filter((f) => f.facing !== "unknown").length;
  const sideViewRatio = round(sideFrames / n, 3);

  const multiPersonFraction = multiPersonFrames / n;
  const personCountMode =
    zeroPersonFrames === frames.length
      ? 0
      : multiPersonFraction > MULTI_PERSON_WARNING_FRACTION
        ? 2
        : 1;

  const framingIssues: string[] = [];
  if (fpsEstimate > 0 && fpsEstimate < LOW_FPS_WARNING_THRESHOLD) {
    framingIssues.push(
      `low_fps: effective tracking rate (${fpsEstimate} fps) is below ${LOW_FPS_WARNING_THRESHOLD} fps — fast bottom turnarounds may have added timing uncertainty.`
    );
  }
  if (personCountMode === 0) framingIssues.push("No person detected in video.");
  if (personCountMode > 1) {
    framingIssues.push(
      `Multiple people detected in ${multiPersonFrames} frame(s) (${Math.round(multiPersonFraction * 100)}%).`
    );
  }
  if (feetVisibleFraction < 0.7) {
    framingIssues.push("Feet/shoes are cropped or occluded in part of the video.");
  }
  const outOfFrameCount = frames.filter((f) =>
    CORE_LANDMARKS.some((k) => f.landmarks[k].reason === "out_of_frame")
  ).length;
  if (outOfFrameCount / n > 0.15) {
    framingIssues.push("Key body landmarks moved outside the camera frame.");
  }
  if (observedCoverage.hip < MIN_QUALITY_OBSERVED_CORE || observedCoverage.knee < MIN_QUALITY_OBSERVED_CORE) {
    framingIssues.push("Low observed visibility on hip or knee landmarks.");
  }
  if (plateOccludedShoulderFraction > 0.3) {
    framingIssues.push(
      `Weight plate occluded shoulder in ${Math.round(plateOccludedShoulderFraction * 100)}% of frames (downgraded to estimated).`
    );
  }

  const passesQualityGate =
    personCountMode === 1 &&
    observedCoverage.hip >= MIN_QUALITY_OBSERVED_CORE &&
    observedCoverage.knee >= MIN_QUALITY_OBSERVED_CORE &&
    sideViewRatio >= 0.5;

  return {
    personCountMode,
    sideViewRatio,
    observedCoverage,
    plateOccludedShoulderFraction,
    feetVisibleFraction,
    framingIssues,
    passesQualityGate,
  };
}

/**
 * Pure deterministic computation of VideoMetrics from decoded FrameData[] (with optional BarTrackPoint[]).
 */
export function computeVideoMetrics(input: ComputeVideoMetricsInput): VideoMetrics {
  const {
    videoId = `vid-${Date.now()}`,
    frames: rawFrames,
    barTrack,
    durationSec,
    width,
    height,
    fpsEstimate,
    multiPersonFrames = 0,
    zeroPersonFrames = 0,
    manualStepsUsed = [],
  } = input;

  // Apply anatomical scale-collapse check so metrics stay honest even if caller didn't pre-run it
  const frames = flagAnatomicalScaleCollapse(rawFrames, width, height);

  const getBar = (idx: number): BarTrackPoint =>
    barTrack?.[idx] ?? frames[idx]?.bar ?? {
      x: 0,
      y: 0,
      confidence: 0,
      status: "missing",
      source: "unavailable",
    };

  const baselines = computeStandingBaselines(frames, width, height);
  const standingThighPx = baselines.thighPx ?? height * 0.2;
  const standingFootPx = baselines.footPx;
  const videoFacing = inferMajorityFacing(frames);

  const smoothedHipY = buildSmoothedHipY(frames, fpsEstimate);
  const repRanges = segmentReps(frames, smoothedHipY, standingThighPx / Math.max(1, height));

  const reps: RepMetrics[] = repRanges.map((range, rIdx) => {
    const startFrame = frames[range.startIdx];
    const bottomFrame = frames[range.bottomIdx];
    const endFrame = frames[range.endIdx];
    const lmB = bottomFrame.landmarks;
    const uncertainties: string[] = [];

    // Check anatomical scale collapse & adjacent dropout-at-deeper-bar on bottomFrame
    const bottomTorsoPx = segLenPx(lmB.shoulder, lmB.hip, width, height);
    const bottomThighPx = segLenPx(lmB.hip, lmB.knee, width, height);
    const bottomFootPx = segLenPx(lmB.heel, lmB.footIndex, width, height);

    const torsoCollapsed =
      bottomTorsoPx !== null &&
      baselines.torsoPx !== null &&
      Math.abs(bottomTorsoPx - baselines.torsoPx) / baselines.torsoPx > SCALE_COLLAPSE_DEVIATION;
    const thighCollapsed =
      bottomThighPx !== null &&
      baselines.thighPx !== null &&
      Math.abs(bottomThighPx - baselines.thighPx) / baselines.thighPx > THIGH_COLLAPSE_DEVIATION;
    const footCollapsed =
      bottomFootPx !== null &&
      standingFootPx !== null &&
      Math.abs(bottomFootPx - standingFootPx) / standingFootPx > SCALE_COLLAPSE_DEVIATION;

    // Check if >=2 frames near bottom dropped pose while tracked bar continued deeper
    const bottomBar = getBar(range.bottomIdx);
    let droppedNearBottom = 0;
    let deeperBarDuringDropout = false;
    for (
      let i = Math.max(range.startIdx, range.bottomIdx - 3);
      i <= Math.min(range.endIdx, range.bottomIdx + 3);
      i += 1
    ) {
      if (frames[i].landmarks.hip.status === "missing") {
        droppedNearBottom += 1;
        const b = getBar(i);
        if (
          b.status !== "missing" &&
          bottomBar.status !== "missing" &&
          b.y > bottomBar.y + 0.005
        ) {
          deeperBarDuringDropout = true;
        }
      }
    }
    const bottomDropoutCompromised = droppedNearBottom >= 2 && deeperBarDuringDropout;

    // Ascent check frame (~30% of ascent recovery above bottom)
    const startHipY = smoothedHipY[range.startIdx] ?? startFrame.landmarks.hip.y;
    const bottomHipY = smoothedHipY[range.bottomIdx] ?? bottomFrame.landmarks.hip.y;
    const targetAscentY = bottomHipY - (bottomHipY - startHipY) * ASCENT_CHECK_RECOVERY_FRACTION;
    let ascentIdx = Math.min(range.endIdx, range.bottomIdx + 1);
    for (let i = range.bottomIdx + 1; i <= range.endIdx; i += 1) {
      ascentIdx = i;
      const y = frames[i].landmarks.hip.y;
      if (frames[i].landmarks.hip.status !== "missing" && y <= targetAscentY) break;
    }

    // Diagnostic angles (Ref p. 9, Figure 2-5)
    const backAngleStartDeg = computeBackAngleDeg(
      startFrame.landmarks.shoulder,
      startFrame.landmarks.hip,
      width,
      height
    );
    const backAngleBottomDeg = computeBackAngleDeg(lmB.shoulder, lmB.hip, width, height);
    const backAngleAscentDeg = computeBackAngleDeg(
      frames[ascentIdx].landmarks.shoulder,
      frames[ascentIdx].landmarks.hip,
      width,
      height
    );
    const backAngleAscentDeltaDeg =
      backAngleAscentDeg !== null && backAngleBottomDeg !== null
        ? round(backAngleAscentDeg - backAngleBottomDeg, 1)
        : null;

    const hipAngleBottomDeg = computeInteriorAngleDeg(lmB.shoulder, lmB.hip, lmB.knee, width, height);
    const kneeAngleBottomDeg = computeInteriorAngleDeg(lmB.hip, lmB.knee, lmB.ankle, width, height);

    if (lmB.shoulder.status === "estimated") {
      uncertainties.push(
        `Shoulder landmark at bottom was estimated (${lmB.shoulder.reason ?? "low_visibility"}) — back and hip angles are approximate.`
      );
    }
    if (
      startFrame.landmarks.shoulder.status === "estimated" ||
      frames[ascentIdx].landmarks.shoulder.status === "estimated"
    ) {
      uncertainties.push(
        "Shoulder landmark was estimated at rep start or early ascent — back-angle ascent delta is approximate."
      );
    }
    if (torsoCollapsed || thighCollapsed) {
      uncertainties.push(
        "Anatomical scale collapse detected at bottom (>20% torso/thigh length deviation from standing baseline) — depth and bottom angles cannot be reliably assessed."
      );
    } else if (lmB.hip.status === "estimated" || lmB.knee.status === "estimated") {
      uncertainties.push(
        "Hip or knee landmark at bottom was estimated — depth and hip/knee angles carry added uncertainty."
      );
    }
    if (bottomDropoutCompromised) {
      uncertainties.push(
        "Pose dropped out during deeper bar travel near rep bottom — true bottom frame may be deeper than measured."
      );
    }
    if (lmB.ankle.status === "estimated") {
      uncertainties.push("Ankle landmark at bottom was estimated — knee angle is approximate.");
    }

    // Depth geometry (Ref p. 2, Figure 2-1 honesty)
    let depthDeltaNorm: number | null = null;
    let depthBorderline = false;
    if (lmB.hip.status !== "missing" && lmB.knee.status !== "missing") {
      const hp = toPx(lmB.hip, width, height);
      const kp = toPx(lmB.knee, width, height);
      depthDeltaNorm = round((hp.y - kp.y) / Math.max(1, standingThighPx), 3);
      depthBorderline =
        Math.abs(depthDeltaNorm) <= DEPTH_BORDERLINE_BAND ||
        torsoCollapsed ||
        thighCollapsed ||
        bottomDropoutCompromised;
      if (Math.abs(depthDeltaNorm) <= DEPTH_BORDERLINE_BAND) {
        uncertainties.push(
          "Depth is near parallel; MediaPipe hip/knee joint centers differ slightly from Figure 2-1 shorts-crease and top-of-patella landmarks (borderline)."
        );
      }
    } else {
      uncertainties.push("Hip or knee landmark missing at bottom — depth cannot be reliably measured.");
    }

    // Bottom dwell time
    let dwellStart = range.bottomIdx;
    let dwellEnd = range.bottomIdx;
    const dwellTolY = (standingThighPx / Math.max(1, height)) * BOTTOM_DWELL_DEPTH_BAND;
    while (
      dwellStart > range.startIdx &&
      frames[dwellStart - 1].landmarks.hip.status !== "missing" &&
      Math.abs(frames[dwellStart - 1].landmarks.hip.y - bottomHipY) <= dwellTolY
    ) {
      dwellStart -= 1;
    }
    while (
      dwellEnd < range.endIdx &&
      frames[dwellEnd + 1].landmarks.hip.status !== "missing" &&
      Math.abs(frames[dwellEnd + 1].landmarks.hip.y - bottomHipY) <= dwellTolY
    ) {
      dwellEnd += 1;
    }
    const bottomDwellSec = round(
      Math.max(0, frames[dwellEnd].mediaTimeSec - frames[dwellStart].mediaTimeSec),
      2
    );

    // Facing sign with video-wide majority fallback (+1 right, -1 left)
    const effectiveFacing = bottomFrame.facing !== "unknown" ? bottomFrame.facing : videoFacing;
    const facingSign = effectiveFacing === "right" ? 1 : effectiveFacing === "left" ? -1 : null;

    // Stationary-foot anchor: if bottom foot shrank >20%, anchor midfoot/toe/footLen to standing frames
    const bottomFeetPresent = lmB.heel.status !== "missing" && lmB.footIndex.status !== "missing";
    const useStandingFootAnchor =
      (footCollapsed || !bottomFeetPresent) &&
      standingFootPx !== null &&
      standingFootPx > 4 &&
      baselines.midfootPxX !== null &&
      baselines.toePxX !== null;

    const effectiveFootPx = standingFootPx;
    const midfootPxX = useStandingFootAnchor
      ? baselines.midfootPxX
      : bottomFeetPresent
        ? (toPx(lmB.heel, width, height).x + toPx(lmB.footIndex, width, height).x) * 0.5
        : null;
    const toePxX = useStandingFootAnchor
      ? baselines.toePxX
      : lmB.footIndex.status !== "missing"
        ? toPx(lmB.footIndex, width, height).x
        : null;

    if (footCollapsed && useStandingFootAnchor) {
      uncertainties.push(
        "Bottom foot landmarks collapsed (>20% length deviation) — anchored midfoot and toe reference to standing frames."
      );
    } else if (lmB.heel.status === "estimated" || lmB.footIndex.status === "estimated") {
      uncertainties.push(
        "Heel or toe landmark at bottom was estimated — midfoot, heel-lift, and knee-over-toe metrics are approximate."
      );
    }

    // Bar path metrics (Ref p. 8 & Ref p. 32) with outlier filtering
    const repBars: BarTrackPoint[] = [];
    for (let i = range.startIdx; i <= range.endIdx; i += 1) {
      repBars.push(getBar(i));
    }
    const validBars = repBars.filter((b) => b.status !== "missing" && b.source !== "unavailable");
    const repBarCoverage = repBars.length > 0 ? validBars.length / repBars.length : 0;

    let barVerticalDisplacementNorm: number | null = null;
    let barHorizontalDriftFootRatio: number | null = null;
    let barMidfootOffsetFootRatio: number | null = null;
    let barTrackStatus: PointStatus = "missing";

    if (repBarCoverage >= MIN_BAR_REP_COVERAGE && validBars.length > 0) {
      const observedBars = validBars.filter((b) => b.status === "observed");
      const observedRatio = observedBars.length / validBars.length;
      barTrackStatus = observedRatio >= 0.7 ? "observed" : "estimated";

      const metricBars =
        observedRatio >= BAR_PREFER_OBSERVED_FRACTION && observedBars.length >= 3
          ? observedBars
          : validBars;

      const filteredYs = medianFilter1D(metricBars.map((b) => b.y));
      const filteredXsPx = medianFilter1D(metricBars.map((b) => b.x * width));
      barVerticalDisplacementNorm = round(Math.max(...filteredYs) - Math.min(...filteredYs), 3);

      if (effectiveFootPx && effectiveFootPx > 4) {
        barHorizontalDriftFootRatio = round(
          (Math.max(...filteredXsPx) - Math.min(...filteredXsPx)) / effectiveFootPx,
          2
        );
        if (midfootPxX !== null && facingSign !== null) {
          const meanBarPxX = filteredXsPx.reduce((acc, v) => acc + v, 0) / filteredXsPx.length;
          barMidfootOffsetFootRatio = round(
            ((meanBarPxX - midfootPxX) * facingSign) / effectiveFootPx,
            2
          );
        }
      } else {
        uncertainties.push("Feet/shoe landmarks unavailable — midfoot bar offset cannot be computed.");
      }

      if (barTrackStatus === "estimated") {
        uncertainties.push("Barbell tracking relied on low-confidence estimated frames during this rep.");
      }
    } else {
      uncertainties.push("Barbell plate tracking unavailable for this rep.");
    }

    // Sagittal knee forward of toe ratio
    let kneeForwardOfToeFootRatio: number | null = null;
    if (
      lmB.knee.status !== "missing" &&
      toePxX !== null &&
      effectiveFootPx &&
      effectiveFootPx > 4 &&
      facingSign !== null
    ) {
      const kneePxX = toPx(lmB.knee, width, height).x;
      kneeForwardOfToeFootRatio = round(((kneePxX - toePxX) * facingSign) / effectiveFootPx, 2);
    }

    // Heel lift anchored to rep start heel Y; omit (null) if lower body suffered >20% scale collapse
    let heelLiftNorm: number | null = null;
    if (footCollapsed || thighCollapsed) {
      uncertainties.push(
        "Lower-body scale collapse (>20% foot/thigh deviation) at bottom — heel lift omitted."
      );
    } else {
      let startHeel: LandmarkPoint | null =
        startFrame.landmarks.heel.status !== "missing" ? startFrame.landmarks.heel : null;
      if (!startHeel) {
        for (let i = range.startIdx + 1; i <= Math.min(range.bottomIdx - 1, range.startIdx + 3); i += 1) {
          if (frames[i].landmarks.heel.status !== "missing") {
            startHeel = frames[i].landmarks.heel;
            break;
          }
        }
      }
      if (lmB.heel.status !== "missing" && startHeel && effectiveFootPx && effectiveFootPx > 4) {
        const startHeelYPx = toPx(startHeel, width, height).y;
        const bottomHeelYPx = toPx(lmB.heel, width, height).y;
        heelLiftNorm = round((startHeelYPx - bottomHeelYPx) / effectiveFootPx, 2);
        if (startHeel.status === "estimated") {
          uncertainties.push("Rep-start heel landmark was estimated — heel-lift measurement is approximate.");
        }
      }
    }

    // Head tilt: ONLY emit when ear and nose are strictly "observed" AND forwardDx > 0
    let headTiltDeg: number | null = null;
    if (
      lmB.ear.status === "observed" &&
      lmB.nose.status === "observed" &&
      facingSign !== null
    ) {
      const earPx = toPx(lmB.ear, width, height);
      const nosePx = toPx(lmB.nose, width, height);
      const forwardDx = (nosePx.x - earPx.x) * facingSign;
      const upwardDy = earPx.y - nosePx.y;
      if (forwardDx > 2) {
        headTiltDeg = round((Math.atan2(upwardDy, forwardDx) * 180) / Math.PI, 1);
      } else {
        uncertainties.push("Ear-to-nose geometry was inverted/unreliable at bottom — head tilt omitted.");
      }
    } else {
      uncertainties.push("Ear or nose landmark was not observed at bottom (occluded/estimated) — head tilt omitted.");
    }

    const bottomLandmarkStatuses: Record<string, PointStatus> = {
      shoulder: lmB.shoulder.status,
      hip: bottomDropoutCompromised && lmB.hip.status === "observed" ? "estimated" : lmB.hip.status,
      knee: lmB.knee.status,
      ankle: lmB.ankle.status,
      heel: lmB.heel.status,
      footIndex: lmB.footIndex.status,
      ear: lmB.ear.status,
      nose: lmB.nose.status,
    };

    return {
      repNumber: rIdx + 1,
      startFrame: startFrame.frameIndex,
      bottomFrame: bottomFrame.frameIndex,
      endFrame: endFrame.frameIndex,
      startTimeSec: round(startFrame.mediaTimeSec, 3),
      bottomTimeSec: round(bottomFrame.mediaTimeSec, 3),
      endTimeSec: round(endFrame.mediaTimeSec, 3),
      depthDeltaNorm,
      depthBorderline,
      backAngleStartDeg,
      backAngleBottomDeg,
      backAngleAscentDeg,
      hipAngleBottomDeg,
      kneeAngleBottomDeg,
      backAngleAscentDeltaDeg,
      bottomDwellSec,
      barVerticalDisplacementNorm,
      barHorizontalDriftFootRatio,
      barMidfootOffsetFootRatio,
      kneeForwardOfToeFootRatio,
      heelLiftNorm,
      headTiltDeg,
      bottomLandmarkStatuses,
      barTrackStatus,
      uncertainties,
    };
  });

  const quality = buildQualityDiagnostics(
    frames,
    fpsEstimate,
    multiPersonFrames,
    zeroPersonFrames
  );

  return {
    videoId,
    durationSec: round(durationSec, 2),
    width,
    height,
    fpsEstimate,
    frameCount: frames.length,
    manualStepsUsed,
    quality,
    reps,
  };
}
