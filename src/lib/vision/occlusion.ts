import type { BarTrackPoint, FrameData, LandmarkPoint } from "@/lib/types";

/**
 * Engineering heuristic: slight padding multiplier around tracked plate radius
 * to account for plate rim thickness and MediaPipe pose estimation spread near the disc edge.
 */
const PLATE_RADIUS_PADDING = 1.1; // engineering heuristic

const LANDMARK_KEYS: Array<keyof FrameData["landmarks"]> = [
  "shoulder",
  "hip",
  "knee",
  "ankle",
  "heel",
  "footIndex",
  "ear",
  "nose",
];

function downgradeIfOccludedByPlate(
  point: LandmarkPoint,
  bar: BarTrackPoint,
  aspectRatio: number
): LandmarkPoint {
  if (point.status !== "observed") return point;
  if (bar.status === "missing" || !bar.radiusNorm || bar.radiusNorm <= 0) return point;

  // Convert normalized coordinates to isotropic width-normalized units so a circular plate
  // stays circular on both portrait (9:16) and landscape (16:9) frames.
  const dx = point.x - bar.x;
  const dy = (point.y - bar.y) / aspectRatio;
  const dist = Math.hypot(dx, dy);
  const paddedRadius = bar.radiusNorm * PLATE_RADIUS_PADDING;

  if (dist <= paddedRadius) {
    return {
      ...point,
      status: "estimated",
      reason: "occluded_by_plate",
    };
  }

  return point;
}

/**
 * Pure helper that downgrades any MediaPipe landmark falling inside the tracked plate disc
 * from "observed" to "estimated" (preserving coordinates and tagging reason: "occluded_by_plate"),
 * and attaches each frame's BarTrackPoint immutably.
 *
 * @param frames Decoded pose frames
 * @param barTrack Synced barbell plate points (same length as frames)
 * @param aspectRatio width / height of the displayed video frame (default 1)
 */
export function applyPlateOcclusion(
  frames: FrameData[],
  barTrack: BarTrackPoint[],
  aspectRatio = 1
): FrameData[] {
  const safeAspect = aspectRatio > 0 ? aspectRatio : 1;

  return frames.map((frame, i) => {
    const bar: BarTrackPoint = barTrack[i] ?? {
      x: 0,
      y: 0,
      confidence: 0,
      status: "missing",
      source: "unavailable",
    };

    const nextLandmarks = { ...frame.landmarks };
    for (const key of LANDMARK_KEYS) {
      nextLandmarks[key] = downgradeIfOccludedByPlate(frame.landmarks[key], bar, safeAspect);
    }

    return {
      ...frame,
      landmarks: nextLandmarks,
      bar,
    };
  });
}
