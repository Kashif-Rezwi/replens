import type { DetectMotionSignals, GatekeeperResult, VideoMetrics } from "@/lib/types";

/**
 * Deterministic, privacy-first suitability gate thresholds.
 * NOTE: Every constant below is an engineering heuristic for video-quality gating,
 * NOT a form rule from any exercise reference manual.
 */
const MIN_SIDE_VIEW_RATIO = 0.5; // engineering heuristic
const MAX_FRONTAL_VIEW_RATIO = 0.45; // engineering heuristic: >45% frontal shoulder/hip spread -> front/rear view
const OBLIQUE_FRONTAL_VIEW_RATIO = 0.25; // engineering heuristic: 25-45% spread -> oblique warning
const MIN_CORE_COVERAGE = 0.35; // engineering heuristic: hip/knee observed coverage floor
const MIN_FEET_VISIBLE_FOR_SUITABLE = 0.35; // engineering heuristic: below 35% feet visible -> unsuitable
const FEET_WARNING_THRESHOLD = 0.75; // engineering heuristic: 35-75% feet visible -> warning
const LOW_FPS_WARNING = 12; // engineering heuristic
const PLATE_OCCLUSION_WARNING = 0.3; // engineering heuristic
const HEAD_CROPPED_WARNING = 0.25; // engineering heuristic

export interface ExerciseGateProfile {
  exerciseId: string;
  exerciseLabel: string;
  minHipRomThighRatio: number; // engineering heuristic: minimum vertical hip travel to confirm active movement
}

export const DEFAULT_EXERCISE_GATE_PROFILE: ExerciseGateProfile = {
  exerciseId: "barbell-squat",
  exerciseLabel: "barbell squat",
  minHipRomThighRatio: 0.3, // engineering heuristic: minimal vertical hip travel -> non-squat/standing clip
};

/**
 * Pure deterministic exercise & view suitability gatekeeper (server-only).
 * Blocks misleading form grading on front-view, multi-person, non-movement, or severely
 * cropped clips, while surfacing transparent warnings on degraded-but-usable side-view videos.
 */
export function evaluateSuitability(
  metrics: VideoMetrics,
  motionSignals?: Partial<DetectMotionSignals>,
  profile: ExerciseGateProfile = DEFAULT_EXERCISE_GATE_PROFILE
): GatekeeperResult {
  const { quality, reps, fpsEstimate, manualStepsUsed } = metrics;
  const frontalViewRatio = motionSignals?.frontalViewRatio ?? 0;
  const hipVerticalRomThighRatio =
    motionSignals?.hipVerticalRomThighRatio ?? (reps.length > 0 ? 0.6 : 0);
  const headCroppedFraction = motionSignals?.headCroppedFraction ?? 0;

  const signals: GatekeeperResult["signals"] = {
    personCountMode: quality.personCountMode,
    sideViewRatio: quality.sideViewRatio,
    frontalViewRatio,
    feetVisibleFraction: quality.feetVisibleFraction,
    repCount: reps.length,
    hipVerticalRomThighRatio,
    plateOccludedShoulderFraction: quality.plateOccludedShoulderFraction,
    fpsEstimate,
  };

  const reasons: string[] = [];
  const warnings: string[] = [];
  const guidance: string[] = [];

  // 1. Zero-person / empty video
  if (quality.personCountMode === 0 || metrics.frameCount === 0) {
    return {
      exercise: "none",
      supported: false,
      cameraView: "unclear",
      suitability: "unsuitable",
      reasons: ["No person was reliably detected in this video."],
      warnings: [],
      guidance: [
        "Ensure one lifter is clearly visible head-to-shoes in good lighting.",
        "Place the camera at roughly hip height, directly to the side.",
      ],
      signals,
    };
  }

  // 2. Multi-person clip
  if (quality.personCountMode > 1) {
    reasons.push(
      "Multiple people appear in frame across a significant portion of the clip, so Replens cannot reliably isolate a single lifter."
    );
    guidance.push(
      "Re-record with only the lifter in frame (or crop/angle away from people walking behind the rack)."
    );
  }

  // 3. Camera angle check (front/rear/unclear vs side view)
  let cameraView: GatekeeperResult["cameraView"] = "side";
  if (frontalViewRatio > MAX_FRONTAL_VIEW_RATIO) {
    cameraView = "front";
    reasons.push(
      `Camera appears to be facing the front or rear (${Math.round(frontalViewRatio * 100)}% of frames show wide frontal shoulder/hip spread) rather than a side profile.`
    );
    guidance.push(
      "Move the camera ~90° to the side (hip height) so your profile, bar path, and body angles are clearly visible."
    );
  } else if (quality.sideViewRatio < MIN_SIDE_VIEW_RATIO) {
    cameraView = "unclear";
    reasons.push(
      `Side-view profile could not be confirmed reliably (detected in only ${Math.round(quality.sideViewRatio * 100)}% of frames).`
    );
    guidance.push(
      "Position the camera directly perpendicular to the barbell (strict side view) with clear contrast between lifter and background."
    );
  } else if (frontalViewRatio >= OBLIQUE_FRONTAL_VIEW_RATIO) {
    cameraView = "oblique";
    warnings.push(
      `Camera angle looks slightly oblique (${Math.round(frontalViewRatio * 100)}% angled frames) — side-view bar offset and depth measurements may carry extra perspective error.`
    );
  }

  // 4. Severe framing / visibility checks (hips, knees, or feet cropped out)
  const hipCov = quality.observedCoverage.hip ?? 0;
  const kneeCov = quality.observedCoverage.knee ?? 0;
  if (hipCov < MIN_CORE_COVERAGE || kneeCov < MIN_CORE_COVERAGE) {
    reasons.push(
      `Core lower-body landmarks were poorly visible (hip observed ${Math.round(hipCov * 100)}%, knee ${Math.round(kneeCov * 100)}%).`
    );
    guidance.push(
      "Step the camera back so hips, knees, and legs stay unobstructed inside the frame for the whole set."
    );
  }

  if (quality.feetVisibleFraction < MIN_FEET_VISIBLE_FOR_SUITABLE) {
    reasons.push(
      `Feet and shoes were cropped or blocked in ${Math.round((1 - quality.feetVisibleFraction) * 100)}% of frames, preventing midfoot balance and foot-scale calibration.`
    );
    guidance.push(
      "Tilt the camera slightly lower or back up 1–2 steps so both shoes and the floor stay completely in frame."
    );
  }

  // 5. Rep / movement detection (catch non-target or standing-only videos)
  if (reps.length === 0) {
    if (hipVerticalRomThighRatio < profile.minHipRomThighRatio) {
      reasons.push(
        `No ${profile.exerciseLabel} movement was detected (vertical hip travel was only ${hipVerticalRomThighRatio.toFixed(2)}× thigh length). This clip appears to be a different exercise, walkout only, or standing clip.`
      );
      guidance.push(
        `Upload a side-view ${profile.exerciseLabel} clip containing at least one complete repetition.`
      );
    } else {
      reasons.push(
        `No completed ${profile.exerciseLabel} repetition (full cycle returning to start) could be segmented in this video.`
      );
      guidance.push(
        "Ensure the video includes at least one full repetition from start through bottom and back to finish without cutting off mid-rep."
      );
    }
  }

  if (reasons.length > 0) {
    return {
      exercise: quality.personCountMode > 1 || reps.length === 0 ? "other" : profile.exerciseId,
      supported: false,
      cameraView,
      suitability: "unsuitable",
      reasons,
      warnings,
      guidance: Array.from(new Set(guidance)),
      signals,
    };
  }

  // 6. Usable side-view set — gather honest non-blocking quality warnings
  if (quality.plateOccludedShoulderFraction >= PLATE_OCCLUSION_WARNING) {
    warnings.push(
      `Weight plate covers the near-side shoulder in ${Math.round(quality.plateOccludedShoulderFraction * 100)}% of frames — upper-body angle checks will be marked Cannot assess rather than guessed.`
    );
  }

  if (quality.feetVisibleFraction < FEET_WARNING_THRESHOLD) {
    warnings.push(
      `Shoes were only visible in ${Math.round(quality.feetVisibleFraction * 100)}% of frames — midfoot and heel checks may carry added uncertainty.`
    );
  }

  if (fpsEstimate > 0 && fpsEstimate < LOW_FPS_WARNING) {
    warnings.push(
      `Effective tracking frame rate is low (~${fpsEstimate.toFixed(1)} fps), which adds timing uncertainty at the bottom turnaround.`
    );
  }

  if (headCroppedFraction > HEAD_CROPPED_WARNING) {
    warnings.push(
      "Head and face moved near or outside the top of the frame — head/neck alignment checks may return Cannot assess."
    );
  }

  if (manualStepsUsed.includes("manual_seed_plate")) {
    warnings.push(
      "Manual step disclosed: barbell path used your 1-click plate seed before template tracking across frames."
    );
  }

  if (reps.every((r) => r.barTrackStatus === "missing")) {
    warnings.push(
      "Weight plate could not be automatically locked — bar-path rules will return Cannot assess unless you use the 1-click plate seed above."
    );
  }

  if (reps.every((r) => r.depthBorderline)) {
    warnings.push(
      "Bottom-frame landmarks were borderline or compressed under occlusion — depth checks will be marked Cannot assess for manual visual verification."
    );
  }

  const repLabel = `${reps.length} ${reps.length === 1 ? "rep" : "reps"}`;
  if (warnings.length > 0) {
    return {
      exercise: profile.exerciseId,
      supported: true,
      cameraView,
      suitability: "suitable_with_warnings",
      reasons: [`Side-view ${profile.exerciseLabel} detected (${repLabel}), with tracking caveats noted below.`],
      warnings,
      guidance: [],
      signals,
    };
  }

  return {
    exercise: profile.exerciseId,
    supported: true,
    cameraView,
    suitability: "suitable",
    reasons: [`Clean side-view ${profile.exerciseLabel} detected (${repLabel}).`],
    warnings: [],
    guidance: [],
    signals,
  };
}
