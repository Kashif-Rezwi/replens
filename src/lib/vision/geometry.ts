import type { DetectMotionSignals, FrameData, LandmarkPoint } from "@/lib/types";

/**
 * Pure 2D kinematics, statistical filters, standing anatomical baselines, scale-collapse
 * detection, and privacy-first motion-signal helpers shared across browser vision modules.
 *
 * NOTE: Every numeric threshold below is a computer-vision engineering heuristic,
 * NOT a form standard from the reference PDF.
 */
export const SCALE_COLLAPSE_DEVIATION = 0.2; // engineering heuristic: >20% torso/foot deviation indicates BlazePose collapse
export const THIGH_COLLAPSE_DEVIATION = 0.25; // engineering heuristic: >25% thigh deviation (allows ~15% natural 30-deg knees-out 2D foreshortening)
export const STANDING_HIP_QUANTILE = 0.35; // engineering heuristic: top 35% highest-hip frames represent standing anatomical baseline

export interface StandingAnatomicalBaselines {
  torsoPx: number | null;
  thighPx: number | null;
  footPx: number | null;
  midfootPxX: number | null;
  toePxX: number | null;
}

export function toPx(
  pt: LandmarkPoint,
  width: number,
  height: number
): { x: number; y: number } {
  return { x: pt.x * width, y: pt.y * height };
}

export function segLenPx(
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

export function round(val: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function median3(a: number, b: number, c: number): number {
  if (a > b) {
    if (b > c) return b;
    return a > c ? c : a;
  }
  if (a > c) return a;
  return b > c ? c : b;
}

export function medianFilter1D(values: number[]): number[] {
  if (values.length < 3) return values;
  return values.map((v, i) =>
    i === 0 || i === values.length - 1 ? v : median3(values[i - 1], v, values[i + 1])
  );
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/** Computes standing-frame rigid-segment & stationary-foot baselines (least affected by bottom occlusion) */
export function computeStandingBaselines(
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
 * torso/foot or >25% in thigh vs. standing median) and downgrades affected observed landmarks
 * to "estimated" (reason: "anatomical_scale_collapse") so overlays and VideoMetrics stay honest.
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
 * Computes compact, privacy-preserving motion & framing signals from browser FrameData[]
 * so /api/detect can gate suitability without any video frames leaving the device.
 */
export function computeDetectMotionSignals(
  frames: FrameData[],
  width: number,
  height: number,
  frontalViewRatio: number
): DetectMotionSignals {
  if (frames.length === 0) {
    return {
      frontalViewRatio: 0,
      hipVerticalRomThighRatio: 0,
      headCroppedFraction: 0,
      feetCroppedFraction: 1,
    };
  }

  const thighLengthsPx: number[] = [];
  const hipYsPx: number[] = [];
  let headCropped = 0;
  let feetCropped = 0;

  for (const f of frames) {
    const { hip, knee, heel, footIndex, ear, nose } = f.landmarks;
    if (hip.status !== "missing") {
      hipYsPx.push(hip.y * height);
    }
    if (hip.status !== "missing" && knee.status !== "missing") {
      thighLengthsPx.push(Math.hypot((hip.x - knee.x) * width, (hip.y - knee.y) * height));
    }
    const headOut =
      (nose.status === "missing" && ear.status === "missing") ||
      nose.reason === "out_of_frame" ||
      ear.reason === "out_of_frame" ||
      (nose.status !== "missing" && nose.y < 0.03);
    if (headOut) headCropped += 1;

    const feetOut =
      heel.status === "missing" ||
      footIndex.status === "missing" ||
      heel.reason === "out_of_frame" ||
      footIndex.reason === "out_of_frame";
    if (feetOut) feetCropped += 1;
  }

  const medianThighPx = Math.max(12, median(thighLengthsPx) ?? height * 0.2);

  let hipVerticalRomThighRatio = 0;
  if (hipYsPx.length >= 2) {
    // 5th-to-95th percentile vertical hip span rejects isolated 1-frame landmark glitches
    const p05 = percentile(hipYsPx, 0.05);
    const p95 = percentile(hipYsPx, 0.95);
    if (p05 !== null && p95 !== null) {
      hipVerticalRomThighRatio = round(Math.max(0, (p95 - p05) / medianThighPx), 2);
    }
  }

  return {
    frontalViewRatio: round(Math.max(0, Math.min(1, frontalViewRatio)), 3),
    hipVerticalRomThighRatio,
    headCroppedFraction: round(headCropped / frames.length, 3),
    feetCroppedFraction: round(feetCropped / frames.length, 3),
  };
}
