import type { FrameData, LandmarkPoint, RepMetrics } from "@/lib/types";
import type { BarTrackingResult } from "@/lib/vision/barTracker";

const SEGMENTS: Array<[keyof FrameData["landmarks"], keyof FrameData["landmarks"]]> = [
  ["shoulder", "hip"],
  ["hip", "knee"],
  ["knee", "ankle"],
  ["ankle", "heel"],
  ["heel", "footIndex"],
  ["ankle", "footIndex"],
];

const OVERLAY_POINT_KEYS: Array<keyof FrameData["landmarks"]> = [
  "shoulder",
  "hip",
  "knee",
  "ankle",
  "heel",
  "footIndex",
];

export interface RenderedVideoRect {
  elW: number;
  elH: number;
  drawW: number;
  drawH: number;
  offsetX: number;
  offsetY: number;
}

/** Binary search for the nearest precomputed FrameData by mediaTimeSec */
export function findNearestFrame(frames: FrameData[], timeSec: number): FrameData | null {
  if (frames.length === 0) return null;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].mediaTimeSec < timeSec) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0) {
    const prev = frames[lo - 1];
    const curr = frames[lo];
    if (Math.abs(timeSec - prev.mediaTimeSec) < Math.abs(curr.mediaTimeSec - timeSec)) {
      return prev;
    }
  }
  return frames[lo];
}

/** Computes exact rendered video rect inside an object-contain <video> element */
export function getRenderedVideoRect(
  video: HTMLVideoElement,
  fallbackW: number,
  fallbackH: number
): RenderedVideoRect {
  const elW = video.clientWidth;
  const elH = video.clientHeight;
  const vidW = video.videoWidth || fallbackW || 1;
  const vidH = video.videoHeight || fallbackH || 1;

  const scale = Math.min(elW / vidW, elH / vidH);
  const drawW = vidW * scale;
  const drawH = vidH * scale;
  const offsetX = (elW - drawW) / 2;
  const offsetY = (elH - drawH) / 2;

  return { elW, elH, drawW, drawH, offsetX, offsetY };
}

export interface DrawOverlayParams {
  ctx: CanvasRenderingContext2D;
  rect: RenderedVideoRect;
  frame: FrameData;
  frames: FrameData[];
  reps: RepMetrics[];
  barSource: BarTrackingResult["source"];
}

/**
 * Pure 2D canvas overlay renderer: draws bar path trail, bottom-frame knee parallel line,
 * skeleton segments/joints (solid emerald = observed, dashed amber = estimated), and outer plate disc.
 */
export function drawFrameOverlay({
  ctx,
  rect,
  frame,
  frames,
  reps,
  barSource,
}: DrawOverlayParams): void {
  const { drawW, drawH, offsetX, offsetY } = rect;
  const toCanvasXY = (nx: number, ny: number) => ({
    x: offsetX + nx * drawW,
    y: offsetY + ny * drawH,
  });
  const toCanvas = (pt: LandmarkPoint) => toCanvasXY(pt.x, pt.y);

  // 1. Barbell path trail (active rep prominent; walkout & prior reps subtly faded)
  if (barSource !== "unavailable") {
    const currentRepRange = reps.find(
      (r) => frame.frameIndex >= r.startFrame && frame.frameIndex <= r.endFrame
    );
    const insideAnyRep = (idx: number) =>
      reps.some((r) => idx >= r.startFrame && idx <= r.endFrame);

    let prevIdx = -1;
    for (let i = 0; i <= frame.frameIndex && i < frames.length; i += 1) {
      const b = frames[i].bar;
      if (b.status === "missing") {
        prevIdx = -1;
        continue;
      }
      if (prevIdx >= 0) {
        const prevB = frames[prevIdx].bar;
        const p1 = toCanvasXY(prevB.x, prevB.y);
        const p2 = toCanvasXY(b.x, b.y);
        const bothObserved = prevB.status === "observed" && b.status === "observed";
        const inActiveRep = currentRepRange
          ? i >= currentRepRange.startFrame && i <= currentRepRange.endFrame
          : insideAnyRep(i);

        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.lineWidth = inActiveRep ? 3 : 1.5;
        ctx.strokeStyle = bothObserved
          ? inActiveRep
            ? "#38bdf8"
            : "rgba(56, 189, 248, 0.22)"
          : inActiveRep
            ? "#f59e0b"
            : "rgba(245, 158, 11, 0.22)";
        ctx.setLineDash(bothObserved ? [] : [5, 4]);
        ctx.stroke();
      }
      prevIdx = i;
    }
    ctx.setLineDash([]);
  }

  // 2. Horizontal knee parallel reference line on exact rep bottom frame
  const exactBottomRep = reps.find((r) => frame.frameIndex === r.bottomFrame);
  if (exactBottomRep && frame.landmarks.knee.status !== "missing") {
    const kneePt = toCanvas(frame.landmarks.knee);
    ctx.beginPath();
    ctx.moveTo(Math.max(offsetX, kneePt.x - drawW * 0.28), kneePt.y);
    ctx.lineTo(Math.min(offsetX + drawW, kneePt.x + drawW * 0.28), kneePt.y);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#f43f5e";
    ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 3. Skeleton segments (solid emerald when both observed; dashed amber when either estimated)
  for (const [aKey, bKey] of SEGMENTS) {
    const a = frame.landmarks[aKey];
    const b = frame.landmarks[bKey];
    if (a.status === "missing" || b.status === "missing") continue;

    const pA = toCanvas(a);
    const pB = toCanvas(b);
    const isObserved = a.status === "observed" && b.status === "observed";

    ctx.beginPath();
    ctx.moveTo(pA.x, pA.y);
    ctx.lineTo(pB.x, pB.y);
    ctx.lineWidth = aKey === "shoulder" && bKey === "hip" ? 3.5 : 2.5;
    ctx.strokeStyle = isObserved ? "#10b981" : "#f59e0b";
    ctx.setLineDash(isObserved ? [] : [6, 4]);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // 4. Landmarks: solid filled circle for observed, hollow dashed ring for estimated
  for (const key of OVERLAY_POINT_KEYS) {
    const pt = frame.landmarks[key];
    if (pt.status === "missing") continue;
    const { x, y } = toCanvas(pt);
    const isPrimary = key === "shoulder" || key === "hip" || key === "knee" || key === "ankle";
    const r = isPrimary ? 6 : 4;

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);

    if (pt.status === "observed") {
      ctx.fillStyle = "#10b981";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#09090b";
      ctx.stroke();
    } else {
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#f59e0b";
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // 5. Outer barbell plate disc outline + center marker
  if (frame.bar.status !== "missing" && frame.bar.source !== "unavailable") {
    const bc = toCanvasXY(frame.bar.x, frame.bar.y);
    const discR = (frame.bar.radiusNorm ?? 0.08) * drawW;
    const barObs = frame.bar.status === "observed";

    ctx.beginPath();
    ctx.arc(bc.x, bc.y, discR, 0, Math.PI * 2);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = barObs ? "rgba(56, 189, 248, 0.7)" : "rgba(245, 158, 11, 0.7)";
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(bc.x, bc.y, 5, 0, Math.PI * 2);
    if (barObs) {
      ctx.fillStyle = "#38bdf8";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#09090b";
      ctx.stroke();
    } else {
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#f59e0b";
      ctx.stroke();
    }
  }
}
