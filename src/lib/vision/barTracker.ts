import type { BarTrackPoint, FrameData, PointStatus } from "@/lib/types";
import type { GrayscaleFrame } from "@/lib/vision/poseTracker";

/**
 * Side-view barbell / weight plate disc tracker.
 *
 * Key design choices (verified against cluttered gym recordings):
 *   - Tracks ONLY the tight inner hub/core disc (patchRadius <= 0.50 * outerRadius),
 *     keeping 100% of the correlation pixels inside the black bumper plate so shifting
 *     ceiling lights, rings, or racks behind the plate never hijack the lock.
 *   - Correlates against the FROZEN seed template (zero runaway EMA drift).
 *   - Stores the full OUTER bumper-plate disc radius in `radiusNorm` so the overlay ring
 *     and `occlusion.ts` accurately mask plate-occluded shoulders/ears/nose.
 *   - Strictly enforces fallback order:
 *       1. auto_plate (validated by bar-hip vertical correlation >= 0.5)
 *       2. manual_seed_plate (1-click plate seed, disclosed)
 *       3. unavailable (status: "missing") — NEVER falls back to a shoulder proxy.
 *
 * All numeric constants below are engineering heuristics for browser computer vision,
 * NOT rules from the reference PDF.
 */
const AUTO_CIRCLE_MIN_SCORE = 14; // engineering heuristic: min radial edge alignment strength
const ZNCC_OBSERVED_THRESHOLD = 0.65; // engineering heuristic: high-confidence inner-hub lock
const ZNCC_ESTIMATED_THRESHOLD = 0.45; // engineering heuristic: degraded/blurred lock
const MIN_VALID_TRACK_FRACTION = 0.5; // engineering heuristic: min fraction of non-missing bar frames
const MAX_STEP_X_NORM = 0.055; // engineering heuristic: horizontal search half-width per frame
const MAX_STEP_Y_NORM = 0.065; // engineering heuristic: vertical search half-height per frame
const HORIZONTAL_JUMP_WEIGHT = 2.5; // engineering heuristic: penalize lateral slips more than vertical travel
const SPATIAL_JUMP_PENALTY = 0.55; // engineering heuristic: mild proximity prior inside search window
const INNER_CORE_RADIUS_RATIO = 0.46; // engineering heuristic: <= 0.50 * outerRadius keeps patch inside plate
const OUTER_PLATE_MIN_NORM = 0.11; // engineering heuristic: prevent locking occlusion radius onto inner metal sleeve
const OUTER_PLATE_MAX_NORM = 0.2; // engineering heuristic: max expected 45cm plate radius in side view
const OUTER_PLATE_DEFAULT_NORM = 0.155; // engineering heuristic: typical Olympic 45cm plate radius in portrait side view
const OUTER_PLATE_TORSO_FLOOR_RATIO = 0.28; // engineering heuristic: 22.5cm radius >= ~28% of standing torso
const STATIC_LOCK_MIN_HIP_RANGE = 0.08; // engineering heuristic: hip movement indicating active squatting
const STATIC_LOCK_MIN_BAR_RATIO = 0.25; // engineering heuristic: bar must move >=25% of hip vertical range
const AUTO_MIN_BAR_HIP_CORR = 0.5; // engineering heuristic: require positive barY/hipY correlation on auto_plate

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

function estimateOuterPlateRadiusPx(
  frame: GrayscaleFrame,
  cx: number,
  cy: number,
  minR: number,
  maxR: number
): { radiusPx: number; score: number } {
  let bestR = Math.round((minR + maxR) * 0.5);
  let bestScore = -1;
  const step = Math.max(1, Math.round((maxR - minR) / 7));

  for (let r = minR; r <= maxR; r += step) {
    const score = scoreCircleRim(frame, cx, cy, r);
    if (score > bestScore) {
      bestScore = score;
      bestR = r;
    }
  }
  return { radiusPx: bestR, score: bestScore };
}

/** Computes standing torso pixel height in thumbnail space to floor the outer plate disc radius */
function estimateStandingTorsoThumbPx(
  frames: FrameData[],
  thumbW: number,
  thumbH: number
): number {
  const pairs: Array<{ hipY: number; torsoPx: number }> = [];
  for (const f of frames) {
    if (f.landmarks.shoulder.status !== "missing" && f.landmarks.hip.status !== "missing") {
      const torsoPx = Math.hypot(
        (f.landmarks.shoulder.x - f.landmarks.hip.x) * thumbW,
        (f.landmarks.shoulder.y - f.landmarks.hip.y) * thumbH
      );
      pairs.push({ hipY: f.landmarks.hip.y, torsoPx });
    }
  }
  if (pairs.length === 0) return thumbH * 0.16;
  pairs.sort((a, b) => a.hipY - b.hipY);
  const standing = pairs.slice(0, Math.max(1, Math.ceil(pairs.length * 0.35)));
  const lengths = standing.map((p) => p.torsoPx).sort((a, b) => a - b);
  return lengths[Math.floor(lengths.length / 2)];
}

function detectAutoPlateSeed(
  frames: FrameData[],
  thumbnails: GrayscaleFrame[]
): { frameIndex: number; cx: number; cy: number; outerRadiusPx: number; score: number } | null {
  const anchorIdx = frames.findIndex(
    (f) => f.landmarks.shoulder.status !== "missing" && f.landmarks.hip.status !== "missing"
  );
  if (anchorIdx < 0 || !thumbnails[anchorIdx]) return null;

  const thumb = thumbnails[anchorIdx];
  const lm = frames[anchorIdx].landmarks;
  const shX = lm.shoulder.x * thumb.width;
  const shY = lm.shoulder.y * thumb.height;
  const torsoPx = estimateStandingTorsoThumbPx(frames, thumb.width, thumb.height);
  if (torsoPx < 12) return null;

  const minR = Math.max(
    Math.round(thumb.width * OUTER_PLATE_MIN_NORM),
    Math.round(torsoPx * OUTER_PLATE_TORSO_FLOOR_RATIO)
  );
  const maxR = Math.max(minR + 4, Math.round(thumb.width * OUTER_PLATE_MAX_NORM));

  const roiHalf = Math.round(torsoPx * 0.5);
  const xStart = clamp(Math.round(shX - roiHalf), minR + 2, thumb.width - minR - 3);
  const xEnd = clamp(Math.round(shX + roiHalf), minR + 2, thumb.width - minR - 3);
  const yStart = clamp(Math.round(shY - roiHalf * 0.8), minR + 2, thumb.height - minR - 3);
  const yEnd = clamp(Math.round(shY + roiHalf * 0.7), minR + 2, thumb.height - minR - 3);

  let best = { cx: shX, cy: shY, outerRadiusPx: Math.round((minR + maxR) * 0.5), score: -1 };
  const coarseStep = 3;

  for (let y = yStart; y <= yEnd; y += coarseStep) {
    for (let x = xStart; x <= xEnd; x += coarseStep) {
      const est = estimateOuterPlateRadiusPx(thumb, x, y, minR, maxR);
      if (est.score > best.score) {
        best = { cx: x, cy: y, outerRadiusPx: est.radiusPx, score: est.score };
      }
    }
  }

  const refineBase = { ...best };
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const cx = clamp(refineBase.cx + dx, minR + 2, thumb.width - minR - 3);
      const cy = clamp(refineBase.cy + dy, minR + 2, thumb.height - minR - 3);
      const score = scoreCircleRim(thumb, cx, cy, refineBase.outerRadiusPx);
      if (score > best.score) {
        best = { cx, cy, outerRadiusPx: refineBase.outerRadiusPx, score };
      }
    }
  }

  if (best.score < AUTO_CIRCLE_MIN_SCORE) return null;

  return {
    frameIndex: anchorIdx,
    cx: best.cx,
    cy: best.cy,
    outerRadiusPx: best.outerRadiusPx,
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

/**
 * Tracks the inner hub/core template in one temporal direction using the FROZEN seed template
 * (no EMA drift), while recording the full outer bumper-plate radius for occlusion masking.
 */
function trackFrozenTemplateDirection(
  thumbnails: GrayscaleFrame[],
  startIdx: number,
  step: 1 | -1,
  initialCx: number,
  initialCy: number,
  outerRadiusPx: number,
  mask: CircularMask,
  frozenTemplate: Float32Array,
  frozenStats: { mean: number; denom: number },
  source: "auto_plate" | "manual_seed_plate",
  output: BarTrackPoint[]
) {
  const halfSize = mask.halfSize;
  let prevCx = initialCx;
  let prevCy = initialCy;

  for (let i = startIdx + step; i >= 0 && i < thumbnails.length; i += step) {
    const thumb = thumbnails[i];
    const searchHalfX = Math.max(6, Math.round(thumb.width * MAX_STEP_X_NORM));
    const searchHalfY = Math.max(10, Math.round(thumb.height * MAX_STEP_Y_NORM));

    let bestCx = Math.round(prevCx);
    let bestCy = Math.round(prevCy);
    let bestObjective = -Infinity;
    let bestRawZncc = 0;

    // Coarse 2px pass
    for (let dy = -searchHalfY; dy <= searchHalfY; dy += 2) {
      const cy = Math.round(prevCy + dy);
      if (cy < halfSize || cy >= thumb.height - halfSize) continue;
      for (let dx = -searchHalfX; dx <= searchHalfX; dx += 2) {
        const cx = Math.round(prevCx + dx);
        if (cx < halfSize || cx >= thumb.width - halfSize) continue;
        const zncc = computeCircularZncc(
          frozenTemplate,
          frozenStats.mean,
          frozenStats.denom,
          thumb,
          cx,
          cy,
          mask
        );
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
        const zncc = computeCircularZncc(
          frozenTemplate,
          frozenStats.mean,
          frozenStats.denom,
          thumb,
          cx,
          cy,
          mask
        );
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
    const outerRadiusNorm = Number((outerRadiusPx / thumb.width).toFixed(4));

    if (status === "missing") {
      output[i] = {
        x: Number((prevCx / thumb.width).toFixed(4)),
        y: Number((prevCy / thumb.height).toFixed(4)),
        radiusNorm: outerRadiusNorm,
        confidence: Number(confidence.toFixed(3)),
        status: "missing",
        source,
      };
      continue;
    }

    prevCx = bestCx;
    prevCy = bestCy;

    output[i] = {
      x: Number((bestCx / thumb.width).toFixed(4)),
      y: Number((bestCy / thumb.height).toFixed(4)),
      radiusNorm: outerRadiusNorm,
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

/** Pearson correlation coefficient r in [-1, 1] (null if < 5 pairs or zero variance) */
export function computeBarHipCorrelation(
  frames: FrameData[],
  points: BarTrackPoint[]
): number | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < Math.min(frames.length, points.length); i += 1) {
    const hip = frames[i].landmarks.hip;
    const bar = points[i];
    if (hip.status !== "missing" && bar.status !== "missing") {
      xs.push(hip.y);
      ys.push(bar.y);
    }
  }
  if (xs.length < 5) return null;
  const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
  const meanY = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < xs.length; i += 1) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    sx += dx * dx;
    sy += dy * dy;
  }
  const denom = Math.sqrt(sx * sy);
  return denom > 1e-6 ? num / denom : 0;
}

/** Rejects false auto-locks stuck on stationary background racks/plates or uncorrelated with hip motion */
export function isAutoBarTrackInvalid(frames: FrameData[], points: BarTrackPoint[]): boolean {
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
  if (hipRange >= STATIC_LOCK_MIN_HIP_RANGE && barRange < hipRange * STATIC_LOCK_MIN_BAR_RATIO) {
    return true;
  }

  const corr = computeBarHipCorrelation(frames, points);
  if (hipRange >= STATIC_LOCK_MIN_HIP_RANGE && (corr === null || corr < AUTO_MIN_BAR_HIP_CORR)) {
    return true;
  }

  return false;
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
  let outerRadiusPx: number;
  let source: "auto_plate" | "manual_seed_plate";

  if (manualSeed) {
    seedFrameIdx = clamp(manualSeed.frameIndex, 0, thumbnails.length - 1);
    const thumb = thumbnails[seedFrameIdx];
    seedCx = clamp(Math.round(manualSeed.x * thumb.width), 10, thumb.width - 11);
    seedCy = clamp(Math.round(manualSeed.y * thumb.height), 10, thumb.height - 11);

    // Estimate FULL outer bumper plate radius with an anatomical floor so it never locks onto the tiny inner sleeve
    const torsoPx = estimateStandingTorsoThumbPx(frames, thumb.width, thumb.height);
    const minOuterR = Math.max(
      Math.round(thumb.width * OUTER_PLATE_MIN_NORM),
      Math.round(torsoPx * OUTER_PLATE_TORSO_FLOOR_RATIO)
    );
    const maxOuterR = Math.max(minOuterR + 4, Math.round(thumb.width * OUTER_PLATE_MAX_NORM));
    const est = estimateOuterPlateRadiusPx(thumb, seedCx, seedCy, minOuterR, maxOuterR);
    outerRadiusPx =
      est.score >= AUTO_CIRCLE_MIN_SCORE * 0.5
        ? est.radiusPx
        : Math.max(minOuterR, Math.round(thumb.width * OUTER_PLATE_DEFAULT_NORM));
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
    outerRadiusPx = auto.outerRadiusPx;
    source = "auto_plate";
  }

  const seedThumb = thumbnails[seedFrameIdx];
  // Track ONLY the tight inner hub/core patch (<= 0.50 * outerRadius) so shifting gym background stays outside the patch
  const innerPatchRadius = clamp(Math.round(outerRadiusPx * INNER_CORE_RADIUS_RATIO), 8, 16);
  const mask = buildCircularMask(innerPatchRadius);
  const frozenTemplate = extractCircularPatch(seedThumb, seedCx, seedCy, mask);
  const frozenStats = templateStats(frozenTemplate);
  const outerRadiusNorm = Number((outerRadiusPx / seedThumb.width).toFixed(4));

  const rawPoints = unavailablePoints(frames.length);
  rawPoints[seedFrameIdx] = {
    x: Number((seedCx / seedThumb.width).toFixed(4)),
    y: Number((seedCy / seedThumb.height).toFixed(4)),
    radiusNorm: outerRadiusNorm,
    confidence: 1,
    status: "observed",
    source,
  };

  trackFrozenTemplateDirection(
    thumbnails,
    seedFrameIdx,
    1,
    seedCx,
    seedCy,
    outerRadiusPx,
    mask,
    frozenTemplate,
    frozenStats,
    source,
    rawPoints
  );
  trackFrozenTemplateDirection(
    thumbnails,
    seedFrameIdx,
    -1,
    seedCx,
    seedCy,
    outerRadiusPx,
    mask,
    frozenTemplate,
    frozenStats,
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

  if (!manualSeed && isAutoBarTrackInvalid(frames, points)) {
    return {
      points: unavailablePoints(frames.length),
      source: "unavailable",
      manualSeedUsed: false,
      validFraction: Number(validFraction.toFixed(3)),
      failureReason:
        "Automatic tracker did not correlate with vertical squat movement (likely background rack lock). Use 1-click plate seed to anchor the plate.",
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
