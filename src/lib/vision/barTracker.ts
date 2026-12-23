import type { BarTrackPoint, FrameData, PointStatus } from "@/lib/types";
import type { GrayscaleFrame } from "@/lib/vision/poseTracker";

/**
 * Side-view barbell / weight plate disc tracker.
 *
 * Fallback order (strictly enforced):
 *   1. Automatic circular plate-disc detection + circular-masked ZNCC tracker ("auto_plate")
 *   2. One-click plate seed + circular-masked ZNCC tracker ("manual_seed_plate")
 *   3. Unavailable ("unavailable", status: "missing") — NEVER falls back to a shoulder proxy.
 *
 * All numeric constants below are engineering heuristics for browser computer vision,
 * NOT rules from the reference PDF.
 */
const AUTO_CIRCLE_MIN_SCORE = 14; // engineering heuristic: minimum radial edge alignment strength
const ZNCC_OBSERVED_THRESHOLD = 0.65; // engineering heuristic: high-confidence template lock
const ZNCC_ESTIMATED_THRESHOLD = 0.45; // engineering heuristic: degraded/blurred template lock
const TEMPLATE_EMA_ALPHA = 0.08; // engineering heuristic: gentle appearance adaptation
const MIN_VALID_TRACK_FRACTION = 0.5; // engineering heuristic: min fraction of non-missing bar frames
const MAX_STEP_PER_FRAME_NORM = 0.075; // engineering heuristic: local search window half-size
const HORIZONTAL_JUMP_WEIGHT = 2.0; // engineering heuristic: penalize lateral hops more than vertical squat travel
const SPATIAL_JUMP_PENALTY = 0.6; // engineering heuristic: mild proximity prior inside search window
const DEFAULT_PLATE_RADIUS_NORM = 0.085; // engineering heuristic: fallback plate radius (~45cm plate in side view)
const STATIC_LOCK_MIN_HIP_RANGE = 0.08; // engineering heuristic: hip movement indicating active squatting
const STATIC_LOCK_MIN_BAR_RATIO = 0.25; // engineering heuristic: bar must move >=25% of hip vertical range

export interface ManualPlateSeed {
  x: number; // normalized [0, 1]
  y: number; // normalized [0, 1]
  frameIndex: number;
}

export interface BarTrackingResult {
  points: BarTrackPoint[];
  source: "auto_plate" | "manual_seed_plate" | "unavailable";
  manualSeedUsed: boolean;
  seedFrameIndex?: number;
  validFraction: number;
  failureReason?: string;
}

interface CircularMask {
  halfSize: number;
  offsetsX: Int16Array;
  offsetsY: Int16Array;
  count: number;
}

function unavailablePoints(count: number): BarTrackPoint[] {
  return Array.from({ length: count }, () => ({
    x: 0,
    y: 0,
    confidence: 0,
    status: "missing" as const,
    source: "unavailable" as const,
  }));
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/** Builds circular pixel offsets inside radius `halfSize` so shifting background corners are excluded */
function buildCircularMask(halfSize: number): CircularMask {
  const xs: number[] = [];
  const ys: number[] = [];
  const r2 = halfSize * halfSize;
  for (let dy = -halfSize; dy <= halfSize; dy += 1) {
    for (let dx = -halfSize; dx <= halfSize; dx += 1) {
      if (dx * dx + dy * dy <= r2) {
        xs.push(dx);
        ys.push(dy);
      }
    }
  }
  return {
    halfSize,
    offsetsX: Int16Array.from(xs),
    offsetsY: Int16Array.from(ys),
    count: xs.length,
  };
}

/** Computes image gradient (gx, gy) at integer pixel (x, y) via central differences */
function sampleGradient(
  frame: GrayscaleFrame,
  x: number,
  y: number
): { gx: number; gy: number } {
  const { width, height, data } = frame;
  if (x <= 0 || x >= width - 1 || y <= 0 || y >= height - 1) return { gx: 0, gy: 0 };
  const idx = y * width + x;
  const gx = (data[idx + 1] - data[idx - 1]) * 0.5;
  const gy = (data[idx + width] - data[idx - width]) * 0.5;
  return { gx, gy };
}

/**
 * Scores how strongly a circle of radius `rPx` centered at `(cx, cy)` matches a circular plate rim
 * by measuring gradient alignment along radial directions around 16 perimeter samples.
 */
function scoreCircleRim(
  frame: GrayscaleFrame,
  cx: number,
  cy: number,
  rPx: number
): number {
  const samples = 16;
  let signedSum = 0;
  let absSum = 0;

  for (let k = 0; k < samples; k += 1) {
    const theta = (k / samples) * Math.PI * 2;
    const ux = Math.cos(theta);
    const uy = Math.sin(theta);
    const px = Math.round(cx + ux * rPx);
    const py = Math.round(cy + uy * rPx);
    if (px <= 1 || px >= frame.width - 2 || py <= 1 || py >= frame.height - 2) {
      return 0;
    }
    const { gx, gy } = sampleGradient(frame, px, py);
    const radial = gx * ux + gy * uy;
    signedSum += radial;
    absSum += Math.abs(radial);
  }

  const consistency = absSum > 1e-3 ? Math.abs(signedSum) / absSum : 0;
  return (Math.abs(signedSum) / samples) * consistency;
}

/** Estimates best plate radius around a given center (cx, cy) within expected pixel radii */
function estimatePlateRadiusPx(
  frame: GrayscaleFrame,
  cx: number,
  cy: number,
  minR: number,
  maxR: number
): { radiusPx: number; score: number } {
  let bestR = Math.round((minR + maxR) * 0.5);
  let bestScore = -1;
  const step = Math.max(1, Math.round((maxR - minR) / 6));

  for (let r = minR; r <= maxR; r += step) {
    const score = scoreCircleRim(frame, cx, cy, r);
    if (score > bestScore) {
      bestScore = score;
      bestR = r;
    }
  }
  return { radiusPx: bestR, score: bestScore };
}

/**
 * Attempts automatic circular plate-disc detection in a shoulder-anchored ROI on an early clear frame.
 * Returns null if no confident circular plate rim is found.
 */
function detectAutoPlateSeed(
  frames: FrameData[],
  thumbnails: GrayscaleFrame[]
): { frameIndex: number; cx: number; cy: number; radiusPx: number; score: number } | null {
  const anchorIdx = frames.findIndex(
    (f) => f.landmarks.shoulder.status !== "missing" && f.landmarks.hip.status !== "missing"
  );
  if (anchorIdx < 0 || !thumbnails[anchorIdx]) return null;

  const thumb = thumbnails[anchorIdx];
  const lm = frames[anchorIdx].landmarks;
  const shX = lm.shoulder.x * thumb.width;
  const shY = lm.shoulder.y * thumb.height;
  const hipX = lm.hip.x * thumb.width;
  const hipY = lm.hip.y * thumb.height;
  const torsoPx = Math.hypot(shX - hipX, shY - hipY);
  if (torsoPx < 12) return null;

  // Engineering heuristic: Olympic 45cm plate radius is ~0.20–0.45 of torso height in side view
  const minR = Math.max(6, Math.round(torsoPx * 0.2));
  const maxR = Math.min(
    Math.round(Math.min(thumb.width, thumb.height) * 0.25),
    Math.round(torsoPx * 0.45)
  );
  if (maxR <= minR) return null;

  const roiHalf = Math.round(torsoPx * 0.45);
  const xStart = clamp(Math.round(shX - roiHalf), minR + 2, thumb.width - minR - 3);
  const xEnd = clamp(Math.round(shX + roiHalf), minR + 2, thumb.width - minR - 3);
  const yStart = clamp(Math.round(shY - roiHalf * 0.8), minR + 2, thumb.height - minR - 3);
  const yEnd = clamp(Math.round(shY + roiHalf * 0.7), minR + 2, thumb.height - minR - 3);

  let best = { cx: shX, cy: shY, radiusPx: Math.round((minR + maxR) * 0.5), score: -1 };
  const coarseStep = 3;

  for (let y = yStart; y <= yEnd; y += coarseStep) {
    for (let x = xStart; x <= xEnd; x += coarseStep) {
      const est = estimatePlateRadiusPx(thumb, x, y, minR, maxR);
      if (est.score > best.score) {
        best = { cx: x, cy: y, radiusPx: est.radiusPx, score: est.score };
      }
    }
  }

  const refineBase = { ...best };
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const cx = clamp(refineBase.cx + dx, minR + 2, thumb.width - minR - 3);
      const cy = clamp(refineBase.cy + dy, minR + 2, thumb.height - minR - 3);
      const score = scoreCircleRim(thumb, cx, cy, refineBase.radiusPx);
      if (score > best.score) {
        best = { cx, cy, radiusPx: refineBase.radiusPx, score };
      }
    }
  }

  if (best.score < AUTO_CIRCLE_MIN_SCORE) return null;

  return {
    frameIndex: anchorIdx,
    cx: best.cx,
    cy: best.cy,
    radiusPx: best.radiusPx,
    score: best.score,
  };
}

function extractCircularPatch(
  frame: GrayscaleFrame,
  cx: number,
  cy: number,
  mask: CircularMask
): Float32Array {
  const patch = new Float32Array(mask.count);
  const { width, height, data } = frame;
  const rcx = Math.round(cx);
  const rcy = Math.round(cy);

  for (let i = 0; i < mask.count; i += 1) {
    const px = clamp(rcx + mask.offsetsX[i], 0, width - 1);
    const py = clamp(rcy + mask.offsetsY[i], 0, height - 1);
    patch[i] = data[py * width + px];
  }
  return patch;
}

/** Circular-masked Zero-Mean Normalized Cross-Correlation (ZNCC) in [-1, 1] */
function computeCircularZncc(
  template: Float32Array,
  tMean: number,
  tDenom: number,
  frame: GrayscaleFrame,
  cx: number,
  cy: number,
  mask: CircularMask
): number {
  if (tDenom < 1e-4) return 0;
  const { width, height, data } = frame;
  const n = mask.count;

  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const px = clamp(cx + mask.offsetsX[i], 0, width - 1);
    const py = clamp(cy + mask.offsetsY[i], 0, height - 1);
    sum += data[py * width + px];
  }
  const fMean = sum / n;

  let num = 0;
  let fSq = 0;
  for (let i = 0; i < n; i += 1) {
    const px = clamp(cx + mask.offsetsX[i], 0, width - 1);
    const py = clamp(cy + mask.offsetsY[i], 0, height - 1);
    const fd = data[py * width + px] - fMean;
    const td = template[i] - tMean;
    num += fd * td;
    fSq += fd * fd;
  }

  const denom = tDenom * Math.sqrt(fSq);
  return denom > 1e-4 ? num / denom : 0;
}

function templateStats(template: Float32Array): { mean: number; denom: number } {
  let sum = 0;
  for (let i = 0; i < template.length; i += 1) sum += template[i];
  const mean = sum / template.length;
  let sq = 0;
  for (let i = 0; i < template.length; i += 1) {
    const d = template[i] - mean;
    sq += d * d;
  }
  return { mean, denom: Math.sqrt(sq) };
}

function classifyBarStatus(zncc: number): PointStatus {
  if (zncc >= ZNCC_OBSERVED_THRESHOLD) return "observed";
  if (zncc >= ZNCC_ESTIMATED_THRESHOLD) return "estimated";
  return "missing";
}

function spatialJumpPenalty(
  cx: number,
  cy: number,
  prevCx: number,
  prevCy: number,
  width: number,
  height: number
): number {
  const dxNorm = (cx - prevCx) / Math.max(1, width);
  const dyNorm = (cy - prevCy) / Math.max(1, height);
  return Math.hypot(dxNorm * HORIZONTAL_JUMP_WEIGHT, dyNorm) * SPATIAL_JUMP_PENALTY;
}

function trackTemplateDirection(
  thumbnails: GrayscaleFrame[],
  startIdx: number,
  step: 1 | -1,
  initialCx: number,
  initialCy: number,
  radiusPx: number,
  mask: CircularMask,
  initialTemplate: Float32Array,
  source: "auto_plate" | "manual_seed_plate",
  output: BarTrackPoint[]
) {
  const halfSize = mask.halfSize;
  const template = new Float32Array(initialTemplate);
  let stats = templateStats(template);
  let prevCx = initialCx;
  let prevCy = initialCy;

  for (let i = startIdx + step; i >= 0 && i < thumbnails.length; i += step) {
    const thumb = thumbnails[i];
    const searchHalfX = Math.max(6, Math.round(thumb.width * MAX_STEP_PER_FRAME_NORM));
    const searchHalfY = Math.max(10, Math.round(thumb.height * MAX_STEP_PER_FRAME_NORM));

    let bestCx = Math.round(prevCx);
    let bestCy = Math.round(prevCy);
    let bestObjective = -Infinity;
    let bestRawZncc = 0;

    // Coarse 2px pass with horizontal-dominant proximity prior
    for (let dy = -searchHalfY; dy <= searchHalfY; dy += 2) {
      const cy = Math.round(prevCy + dy);
      if (cy < halfSize || cy >= thumb.height - halfSize) continue;
      for (let dx = -searchHalfX; dx <= searchHalfX; dx += 2) {
        const cx = Math.round(prevCx + dx);
        if (cx < halfSize || cx >= thumb.width - halfSize) continue;
        const zncc = computeCircularZncc(template, stats.mean, stats.denom, thumb, cx, cy, mask);
        const obj = zncc - spatialJumpPenalty(cx, cy, prevCx, prevCy, thumb.width, thumb.height);
        if (obj > bestObjective) {
          bestObjective = obj;
          bestRawZncc = zncc;
          bestCx = cx;
          bestCy = cy;
        }
      }
    }

    // Fine 1px pass
    const refineX = bestCx;
    const refineY = bestCy;
    for (let dy = -1; dy <= 1; dy += 1) {
      const cy = refineY + dy;
      if (cy < halfSize || cy >= thumb.height - halfSize) continue;
      for (let dx = -1; dx <= 1; dx += 1) {
        const cx = refineX + dx;
        if (cx < halfSize || cx >= thumb.width - halfSize) continue;
        const zncc = computeCircularZncc(template, stats.mean, stats.denom, thumb, cx, cy, mask);
        const obj = zncc - spatialJumpPenalty(cx, cy, prevCx, prevCy, thumb.width, thumb.height);
        if (obj > bestObjective) {
          bestObjective = obj;
          bestRawZncc = zncc;
          bestCx = cx;
          bestCy = cy;
        }
      }
    }

    const confidence = clamp(bestRawZncc, 0, 1);
    const status = classifyBarStatus(confidence);
    const radiusNorm = Number((radiusPx / thumb.width).toFixed(4));

    if (status === "missing") {
      output[i] = {
        x: prevCx / thumb.width,
        y: prevCy / thumb.height,
        radiusNorm,
        confidence: Number(confidence.toFixed(3)),
        status: "missing",
        source,
      };
      continue;
    }

    prevCx = bestCx;
    prevCy = bestCy;

    if (status === "observed") {
      const fresh = extractCircularPatch(thumb, bestCx, bestCy, mask);
      for (let k = 0; k < template.length; k += 1) {
        template[k] = template[k] * (1 - TEMPLATE_EMA_ALPHA) + fresh[k] * TEMPLATE_EMA_ALPHA;
      }
      stats = templateStats(template);
    }

    output[i] = {
      x: Number((bestCx / thumb.width).toFixed(4)),
      y: Number((bestCy / thumb.height).toFixed(4)),
      radiusNorm,
      confidence: Number(confidence.toFixed(3)),
      status,
      source,
    };
  }
}

function median3(a: number, b: number, c: number): number {
  if (a > b) {
    if (b > c) return b;
    return a > c ? c : a;
  }
  if (a > c) return a;
  return b > c ? c : b;
}

/** 3-frame median filter on non-missing bar coordinates to suppress single-frame lateral jitter */
export function smoothBarTrack(points: BarTrackPoint[]): BarTrackPoint[] {
  return points.map((pt, i) => {
    if (pt.status === "missing" || i === 0 || i === points.length - 1) return pt;
    const prev = points[i - 1];
    const next = points[i + 1];
    if (prev.status === "missing" || next.status === "missing") return pt;
    return {
      ...pt,
      x: Number(median3(prev.x, pt.x, next.x).toFixed(4)),
      y: Number(median3(prev.y, pt.y, next.y).toFixed(4)),
    };
  });
}

/** Rejects false auto-locks stuck on stationary background racks/plates when hips clearly moved */
function isStuckOnStaticBackground(frames: FrameData[], points: BarTrackPoint[]): boolean {
  let minHipY = Infinity;
  let maxHipY = -Infinity;
  let minBarY = Infinity;
  let maxBarY = -Infinity;

  for (let i = 0; i < frames.length; i += 1) {
    const hip = frames[i].landmarks.hip;
    if (hip.status !== "missing") {
      if (hip.y < minHipY) minHipY = hip.y;
      if (hip.y > maxHipY) maxHipY = hip.y;
    }
    const bar = points[i];
    if (bar && bar.status !== "missing") {
      if (bar.y < minBarY) minBarY = bar.y;
      if (bar.y > maxBarY) maxBarY = bar.y;
    }
  }

  const hipRange = maxHipY > minHipY ? maxHipY - minHipY : 0;
  const barRange = maxBarY > minBarY ? maxBarY - minBarY : 0;
  return hipRange >= STATIC_LOCK_MIN_HIP_RANGE && barRange < hipRange * STATIC_LOCK_MIN_BAR_RATIO;
}

/**
 * Tracks the barbell weight plate disc center across all decoded video frames.
 * Strictly enforces: auto_plate -> manual_seed_plate -> unavailable (never shoulder proxy).
 */
export function trackBarbell(
  frames: FrameData[],
  thumbnails: GrayscaleFrame[],
  manualSeed?: ManualPlateSeed
): BarTrackingResult {
  if (frames.length === 0 || thumbnails.length !== frames.length) {
    return {
      points: unavailablePoints(frames.length),
      source: "unavailable",
      manualSeedUsed: false,
      validFraction: 0,
      failureReason: "Missing frame image thumbnails for barbell tracking.",
    };
  }

  let seedFrameIdx: number;
  let seedCx: number;
  let seedCy: number;
  let radiusPx: number;
  let source: "auto_plate" | "manual_seed_plate";

  if (manualSeed) {
    seedFrameIdx = clamp(manualSeed.frameIndex, 0, thumbnails.length - 1);
    const thumb = thumbnails[seedFrameIdx];
    seedCx = clamp(Math.round(manualSeed.x * thumb.width), 8, thumb.width - 9);
    seedCy = clamp(Math.round(manualSeed.y * thumb.height), 8, thumb.height - 9);
    const minR = Math.max(6, Math.round(thumb.width * 0.04));
    const maxR = Math.max(minR + 4, Math.round(thumb.width * 0.16));
    const est = estimatePlateRadiusPx(thumb, seedCx, seedCy, minR, maxR);
    radiusPx =
      est.score >= AUTO_CIRCLE_MIN_SCORE * 0.6
        ? est.radiusPx
        : Math.max(8, Math.round(thumb.width * DEFAULT_PLATE_RADIUS_NORM));
    source = "manual_seed_plate";
  } else {
    const auto = detectAutoPlateSeed(frames, thumbnails);
    if (!auto) {
      return {
        points: unavailablePoints(frames.length),
        source: "unavailable",
        manualSeedUsed: false,
        validFraction: 0,
        failureReason:
          "Automatic plate detector could not find a clear weight plate disc. Use 1-click plate seed or leave bar path unavailable.",
      };
    }
    seedFrameIdx = auto.frameIndex;
    seedCx = auto.cx;
    seedCy = auto.cy;
    radiusPx = auto.radiusPx;
    source = "auto_plate";
  }

  const seedThumb = thumbnails[seedFrameIdx];
  const halfSize = clamp(Math.round(radiusPx * 0.9), 8, 18);
  const mask = buildCircularMask(halfSize);
  const initialTemplate = extractCircularPatch(seedThumb, seedCx, seedCy, mask);

  const rawPoints = unavailablePoints(frames.length);
  rawPoints[seedFrameIdx] = {
    x: Number((seedCx / seedThumb.width).toFixed(4)),
    y: Number((seedCy / seedThumb.height).toFixed(4)),
    radiusNorm: Number((radiusPx / seedThumb.width).toFixed(4)),
    confidence: 1,
    status: "observed",
    source,
  };

  trackTemplateDirection(
    thumbnails,
    seedFrameIdx,
    1,
    seedCx,
    seedCy,
    radiusPx,
    mask,
    initialTemplate,
    source,
    rawPoints
  );
  trackTemplateDirection(
    thumbnails,
    seedFrameIdx,
    -1,
    seedCx,
    seedCy,
    radiusPx,
    mask,
    initialTemplate,
    source,
    rawPoints
  );

  const points = smoothBarTrack(rawPoints);
  const validCount = points.filter((p) => p.status !== "missing").length;
  const validFraction = frames.length > 0 ? validCount / frames.length : 0;

  if (validFraction < MIN_VALID_TRACK_FRACTION) {
    return {
      points: unavailablePoints(frames.length),
      source: "unavailable",
      manualSeedUsed: Boolean(manualSeed),
      validFraction: Number(validFraction.toFixed(3)),
      failureReason: `Plate lock dropped below ${Math.round(MIN_VALID_TRACK_FRACTION * 100)}% of frames (${Math.round(validFraction * 100)}%).`,
    };
  }

  if (!manualSeed && isStuckOnStaticBackground(frames, points)) {
    return {
      points: unavailablePoints(frames.length),
      source: "unavailable",
      manualSeedUsed: false,
      validFraction: Number(validFraction.toFixed(3)),
      failureReason:
        "Automatic tracker locked onto a stationary background object instead of the moving plate. Use 1-click plate seed to anchor the plate.",
    };
  }

  return {
    points,
    source,
    manualSeedUsed: Boolean(manualSeed),
    seedFrameIndex: seedFrameIdx,
    validFraction: Number(validFraction.toFixed(3)),
  };
}
