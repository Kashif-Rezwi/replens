import { describe, expect, it } from "vitest";
import { evaluateSuitability } from "@/lib/eval/detectSuitability";
import {
  buildCleanSquatMetrics,
  CLEAN_SIDE_MOTION_SIGNALS,
} from "@/lib/eval/__tests__/fixtures";

describe("evaluateSuitability (privacy-first /api/detect gatekeeper)", () => {
  it("classifies a clean side-view barbell squat as suitable", () => {
    const res = evaluateSuitability(buildCleanSquatMetrics(), CLEAN_SIDE_MOTION_SIGNALS);
    expect(res.suitability).toBe("suitable");
    expect(res.supported).toBe(true);
    expect(res.exercise).toBe("barbell-squat");
    expect(res.cameraView).toBe("side");
    expect(res.warnings).toHaveLength(0);
  });

  it("classifies a plate-occluded side-view squat as suitable_with_warnings with transparent caveats", () => {
    const metrics = buildCleanSquatMetrics();
    metrics.quality.plateOccludedShoulderFraction = 1.0;
    metrics.reps[0].depthBorderline = true;
    const res = evaluateSuitability(metrics, CLEAN_SIDE_MOTION_SIGNALS);

    expect(res.suitability).toBe("suitable_with_warnings");
    expect(res.supported).toBe(true);
    expect(res.warnings.some((w) => w.includes("Weight plate covers"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("borderline"))).toBe(true);
  });

  it("rejects front-view video as unsuitable with clear side-view re-recording guidance", () => {
    const res = evaluateSuitability(buildCleanSquatMetrics(), {
      ...CLEAN_SIDE_MOTION_SIGNALS,
      frontalViewRatio: 0.88,
    });
    expect(res.suitability).toBe("unsuitable");
    expect(res.supported).toBe(false);
    expect(res.cameraView).toBe("front");
    expect(res.reasons.some((r) => r.toLowerCase().includes("front or rear"))).toBe(true);
    expect(res.guidance.length).toBeGreaterThan(0);
  });

  it("rejects multi-person video as unsuitable", () => {
    const metrics = buildCleanSquatMetrics();
    metrics.quality.personCountMode = 2;
    const res = evaluateSuitability(metrics, CLEAN_SIDE_MOTION_SIGNALS);

    expect(res.suitability).toBe("unsuitable");
    expect(res.supported).toBe(false);
    expect(res.reasons.some((r) => r.toLowerCase().includes("multiple people"))).toBe(true);
  });

  it("rejects zero-rep / non-squat standing clip as unsuitable", () => {
    const metrics = buildCleanSquatMetrics({ reps: [] });
    const res = evaluateSuitability(metrics, {
      ...CLEAN_SIDE_MOTION_SIGNALS,
      hipVerticalRomThighRatio: 0.08,
    });
    expect(res.suitability).toBe("unsuitable");
    expect(res.supported).toBe(false);
    expect(res.exercise).toBe("other");
    expect(res.reasons.some((r) => r.toLowerCase().includes("movement was detected"))).toBe(true);
  });

  it("handles cropped feet honestly (unsuitable when severely cropped, warning when partially cropped)", () => {
    const severe = buildCleanSquatMetrics();
    severe.quality.feetVisibleFraction = 0.15;
    const severeRes = evaluateSuitability(severe, {
      ...CLEAN_SIDE_MOTION_SIGNALS,
      feetCroppedFraction: 0.85,
    });
    expect(severeRes.suitability).toBe("unsuitable");
    expect(severeRes.reasons.some((r) => r.toLowerCase().includes("feet and shoes"))).toBe(true);

    const partial = buildCleanSquatMetrics();
    partial.quality.feetVisibleFraction = 0.6;
    const partialRes = evaluateSuitability(partial, {
      ...CLEAN_SIDE_MOTION_SIGNALS,
      feetCroppedFraction: 0.4,
    });
    expect(partialRes.suitability).toBe("suitable_with_warnings");
    expect(partialRes.warnings.some((w) => w.toLowerCase().includes("shoes were only visible"))).toBe(
      true
    );
  });
});
