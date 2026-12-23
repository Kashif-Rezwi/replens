import { describe, expect, it } from "vitest";
import type { DetectMotionSignals, VideoMetrics } from "@/lib/types";
import { evaluateSuitability } from "@/lib/eval/detectSuitability";

function buildBaseMetrics(overrides?: Partial<VideoMetrics>): VideoMetrics {
  return {
    videoId: "vid-detect-test",
    durationSec: 8.0,
    width: 608,
    height: 1080,
    fpsEstimate: 15.0,
    frameCount: 120,
    manualStepsUsed: [],
    quality: {
      personCountMode: 1,
      sideViewRatio: 0.95,
      observedCoverage: {
        shoulder: 0.85,
        hip: 0.95,
        knee: 0.95,
        ankle: 0.92,
        heel: 0.9,
        footIndex: 0.9,
        ear: 0.8,
        nose: 0.8,
      },
      plateOccludedShoulderFraction: 0.05,
      feetVisibleFraction: 0.95,
      framingIssues: [],
      passesQualityGate: true,
    },
    reps: [
      {
        repNumber: 1,
        startFrame: 10,
        bottomFrame: 35,
        endFrame: 60,
        startTimeSec: 0.67,
        bottomTimeSec: 2.33,
        endTimeSec: 4.0,
        depthDeltaNorm: 0.12,
        depthBorderline: false,
        backAngleStartDeg: 80,
        backAngleBottomDeg: 47,
        backAngleAscentDeg: 49,
        hipAngleBottomDeg: 70,
        kneeAngleBottomDeg: 68,
        backAngleAscentDeltaDeg: 2,
        bottomDwellSec: 0.15,
        barVerticalDisplacementNorm: 0.3,
        barHorizontalDriftFootRatio: 0.25,
        barMidfootOffsetFootRatio: 0.05,
        kneeForwardOfToeFootRatio: 0.2,
        heelLiftNorm: 0.02,
        headTiltDeg: -8,
        bottomLandmarkStatuses: {
          shoulder: "observed",
          hip: "observed",
          knee: "observed",
          ankle: "observed",
          heel: "observed",
          footIndex: "observed",
          ear: "observed",
          nose: "observed",
        },
        barTrackStatus: "observed",
        uncertainties: [],
      },
    ],
    ...overrides,
  };
}

const CLEAN_SIGNALS: DetectMotionSignals = {
  frontalViewRatio: 0.05,
  hipVerticalRomThighRatio: 0.85,
  headCroppedFraction: 0.0,
  feetCroppedFraction: 0.05,
};

describe("evaluateSuitability (privacy-first /api/detect gatekeeper)", () => {
  it("classifies a clean side-view barbell squat as suitable", () => {
    const res = evaluateSuitability(buildBaseMetrics(), CLEAN_SIGNALS);
    expect(res.suitability).toBe("suitable");
    expect(res.supported).toBe(true);
    expect(res.exercise).toBe("barbell-squat");
    expect(res.cameraView).toBe("side");
    expect(res.warnings).toHaveLength(0);
  });

  it("classifies a plate-occluded side-view squat as suitable_with_warnings with transparent caveats", () => {
    const metrics = buildBaseMetrics();
    metrics.quality.plateOccludedShoulderFraction = 1.0;
    metrics.reps[0].depthBorderline = true;
    const res = evaluateSuitability(metrics, CLEAN_SIGNALS);

    expect(res.suitability).toBe("suitable_with_warnings");
    expect(res.supported).toBe(true);
    expect(res.warnings.some((w) => w.includes("Weight plate covers"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("borderline"))).toBe(true);
  });

  it("rejects front-view video as unsuitable with clear side-view re-recording guidance", () => {
    const res = evaluateSuitability(buildBaseMetrics(), {
      ...CLEAN_SIGNALS,
      frontalViewRatio: 0.88,
    });
    expect(res.suitability).toBe("unsuitable");
    expect(res.supported).toBe(false);
    expect(res.cameraView).toBe("front");
    expect(res.reasons.some((r) => r.toLowerCase().includes("front or rear"))).toBe(true);
    expect(res.guidance.length).toBeGreaterThan(0);
  });

  it("rejects multi-person video as unsuitable", () => {
    const metrics = buildBaseMetrics();
    metrics.quality.personCountMode = 2;
    const res = evaluateSuitability(metrics, CLEAN_SIGNALS);

    expect(res.suitability).toBe("unsuitable");
    expect(res.supported).toBe(false);
    expect(res.reasons.some((r) => r.toLowerCase().includes("multiple people"))).toBe(true);
  });

  it("rejects zero-rep / non-squat standing clip as unsuitable", () => {
    const metrics = buildBaseMetrics({ reps: [] });
    const res = evaluateSuitability(metrics, {
      ...CLEAN_SIGNALS,
      hipVerticalRomThighRatio: 0.08,
    });
    expect(res.suitability).toBe("unsuitable");
    expect(res.supported).toBe(false);
    expect(res.exercise).toBe("other");
    expect(res.reasons.some((r) => r.toLowerCase().includes("no squatting movement"))).toBe(true);
  });

  it("handles cropped feet honestly (unsuitable when severely cropped, warning when partially cropped)", () => {
    const severe = buildBaseMetrics();
    severe.quality.feetVisibleFraction = 0.15;
    const severeRes = evaluateSuitability(severe, {
      ...CLEAN_SIGNALS,
      feetCroppedFraction: 0.85,
    });
    expect(severeRes.suitability).toBe("unsuitable");
    expect(severeRes.reasons.some((r) => r.toLowerCase().includes("feet and shoes"))).toBe(true);

    const partial = buildBaseMetrics();
    partial.quality.feetVisibleFraction = 0.6;
    const partialRes = evaluateSuitability(partial, {
      ...CLEAN_SIGNALS,
      feetCroppedFraction: 0.4,
    });
    expect(partialRes.suitability).toBe("suitable_with_warnings");
    expect(partialRes.warnings.some((w) => w.toLowerCase().includes("shoes were only visible"))).toBe(
      true
    );
  });
});
