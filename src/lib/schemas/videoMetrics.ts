import { z } from "zod";

/**
 * Shared Zod schemas for API boundary validation (/api/detect and /api/analyze).
 * Single source of truth preventing drift between route handlers and src/lib/types.ts.
 */

export const PointStatusSchema = z.enum(["observed", "estimated", "missing"]);

export const VideoQualityDiagnosticsSchema = z.object({
  personCountMode: z.number().int().nonnegative(),
  sideViewRatio: z.number().min(0).max(1),
  observedCoverage: z.record(z.string(), z.number()),
  plateOccludedShoulderFraction: z.number().min(0).max(1),
  feetVisibleFraction: z.number().min(0).max(1),
  framingIssues: z.array(z.string()),
  passesQualityGate: z.boolean(),
});

export const RepMetricsSchema = z.object({
  repNumber: z.number().int().positive(),
  startFrame: z.number().int().nonnegative(),
  bottomFrame: z.number().int().nonnegative(),
  endFrame: z.number().int().nonnegative(),
  startTimeSec: z.number().nonnegative(),
  bottomTimeSec: z.number().nonnegative(),
  endTimeSec: z.number().nonnegative(),
  depthDeltaNorm: z.number().finite().nullable(),
  depthBorderline: z.boolean(),
  backAngleStartDeg: z.number().finite().nullable(),
  backAngleBottomDeg: z.number().finite().nullable(),
  backAngleAscentDeg: z.number().finite().nullable(),
  hipAngleBottomDeg: z.number().finite().nullable(),
  kneeAngleBottomDeg: z.number().finite().nullable(),
  backAngleAscentDeltaDeg: z.number().finite().nullable(),
  bottomDwellSec: z.number().finite().nullable(),
  barVerticalDisplacementNorm: z.number().finite().nullable(),
  barHorizontalDriftFootRatio: z.number().finite().nullable(),
  barMidfootOffsetFootRatio: z.number().finite().nullable(),
  kneeForwardOfToeFootRatio: z.number().finite().nullable(),
  heelLiftNorm: z.number().finite().nullable(),
  headTiltDeg: z.number().finite().nullable(),
  bottomLandmarkStatuses: z.record(z.string(), PointStatusSchema),
  barTrackStatus: PointStatusSchema,
  uncertainties: z.array(z.string()),
});

export const VideoMetricsSchema = z.object({
  videoId: z.string().min(1),
  durationSec: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
  fpsEstimate: z.number().nonnegative(),
  frameCount: z.number().int().nonnegative(),
  manualStepsUsed: z.array(z.string()),
  quality: VideoQualityDiagnosticsSchema,
  reps: z.array(RepMetricsSchema),
});

export const DetectMotionSignalsSchema = z
  .object({
    frontalViewRatio: z.number().min(0).max(1),
    hipVerticalRomThighRatio: z.number().nonnegative(),
    headCroppedFraction: z.number().min(0).max(1),
    feetCroppedFraction: z.number().min(0).max(1),
  })
  .partial()
  .optional();
