import { describe, expect, it } from "vitest";
import type { VideoMetrics } from "@/lib/types";
import { evaluateRules } from "@/lib/eval/evaluateRules";
import { loadSkillFromDisk } from "@/lib/eval/loadSkill";

/**
 * Realistic fixture matching our actual verified 2-rep common-sample capture
 * (`Back Squat (side view).mp4`, 608x1080 portrait, 7.918 s, 120 frames @ 15.2 fps):
 * - Plate occludes shoulder (`estimated`) on 100% of frames
 * - Bottom pose scale collapse flags `depthBorderline: true` and `heelLiftNorm: null`
 * - `ear` / `nose` occluded/estimated -> `headTiltDeg: null`
 * - `auto_plate` cleanly observed on both reps (`barHorizontalDriftFootRatio` 0.35 & 0.37)
 */
function buildCommonSampleMetrics(): VideoMetrics {
  return {
    videoId: "vid-common-sample",
    durationSec: 7.918,
    width: 608,
    height: 1080,
    fpsEstimate: 15.2,
    frameCount: 120,
    manualStepsUsed: [],
    quality: {
      personCountMode: 1,
      sideViewRatio: 0.98,
      observedCoverage: {
        shoulder: 0,
        hip: 0.9,
        knee: 0.92,
        ankle: 0.88,
        heel: 0.85,
        footIndex: 0.85,
        ear: 0.1,
        nose: 0.1,
      },
      plateOccludedShoulderFraction: 1.0,
      feetVisibleFraction: 0.95,
      framingIssues: [],
      passesQualityGate: true,
    },
    reps: [
      {
        repNumber: 1,
        startFrame: 9,
        bottomFrame: 29,
        endFrame: 50,
        startTimeSec: 0.6,
        bottomTimeSec: 1.933,
        endTimeSec: 3.333,
        depthDeltaNorm: -0.276,
        depthBorderline: true,
        backAngleStartDeg: 81.2,
        backAngleBottomDeg: 61.4,
        backAngleAscentDeg: 64.0,
        hipAngleBottomDeg: 78.5,
        kneeAngleBottomDeg: 68.1,
        backAngleAscentDeltaDeg: 2.6,
        bottomDwellSec: 0.2,
        barVerticalDisplacementNorm: 0.284,
        barHorizontalDriftFootRatio: 0.35,
        barMidfootOffsetFootRatio: 0.22,
        kneeForwardOfToeFootRatio: 0.38,
        heelLiftNorm: null,
        headTiltDeg: null,
        bottomLandmarkStatuses: {
          shoulder: "estimated",
          hip: "estimated",
          knee: "estimated",
          ankle: "estimated",
          heel: "estimated",
          footIndex: "estimated",
          ear: "estimated",
          nose: "estimated",
        },
        barTrackStatus: "observed",
        uncertainties: [
          "Bottom-frame anatomical scale collapse detected (torso/thigh/foot shrank >20%); depth marked borderline and heel lift omitted.",
          "Shoulder occluded by weight plate at bottom frame.",
        ],
      },
      {
        repNumber: 2,
        startFrame: 70,
        bottomFrame: 93,
        endFrame: 112,
        startTimeSec: 4.667,
        bottomTimeSec: 6.2,
        endTimeSec: 7.467,
        depthDeltaNorm: -0.049,
        depthBorderline: true,
        backAngleStartDeg: 80.5,
        backAngleBottomDeg: 63.1,
        backAngleAscentDeg: 65.0,
        hipAngleBottomDeg: 74.2,
        kneeAngleBottomDeg: 64.9,
        backAngleAscentDeltaDeg: 1.9,
        bottomDwellSec: 0.2,
        barVerticalDisplacementNorm: 0.279,
        barHorizontalDriftFootRatio: 0.37,
        barMidfootOffsetFootRatio: 0.28,
        kneeForwardOfToeFootRatio: 0.42,
        heelLiftNorm: null,
        headTiltDeg: null,
        bottomLandmarkStatuses: {
          shoulder: "estimated",
          hip: "estimated",
          knee: "observed",
          ankle: "observed",
          heel: "estimated",
          footIndex: "estimated",
          ear: "estimated",
          nose: "estimated",
        },
        barTrackStatus: "observed",
        uncertainties: [
          "Bottom-frame anatomical scale collapse detected; depth marked borderline and heel lift omitted.",
        ],
      },
    ],
  };
}

describe("evaluateRules", () => {
  it("returns cannot_assess honestly for borderline/occluded rules and not_assessable side-view rules", async () => {
    const { skill } = await loadSkillFromDisk();
    const metrics = buildCommonSampleMetrics();
    const result = evaluateRules(metrics, skill);

    expect(result.repCount).toBe(2);

    // 1. Borderline / occluded per-rep rules MUST return cannot_assess with concrete uncertainty
    for (const repNum of [1, 2]) {
      for (const ruleId of [
        "squat-depth",
        "back-angle",
        "hip-drive",
        "foot-balance-heels-flat",
        "eye-gaze-neck",
      ]) {
        const finding = result.findings.find(
          (f) => f.repNumber === repNum && f.ruleId === ruleId
        );
        expect(finding, `Missing finding ${repNum}:${ruleId}`).toBeDefined();
        expect(finding!.status).toBe("cannot_assess");
        expect(finding!.uncertaintyNote).toBeTruthy();
        expect(finding!.citations.length).toBeGreaterThan(0);
      }
    }

    // 2. All 5 not_assessable side-view rules + plate-occluded bar-placement MUST return cannot_assess
    for (const ruleId of [
      "stance-width-toe-angle",
      "knees-out-tracking",
      "grip-and-wrists",
      "back-rigidity-flatness",
      "rack-height-and-walkout",
      "bar-placement",
    ]) {
      const finding = result.findings.find((f) => f.repNumber === 0 && f.ruleId === ruleId);
      expect(finding, `Missing video-level finding 0:${ruleId}`).toBeDefined();
      expect(finding!.status).toBe("cannot_assess");
      expect(finding!.basis).toBe("insufficient_evidence");
    }
  });

  it("evaluates cleanly observed bar-path metrics deterministically and flips status immediately when a skill heuristic is edited", async () => {
    const { skill } = await loadSkillFromDisk();
    const metrics = buildCommonSampleMetrics();

    // Baseline skill (max_bar_horizontal_drift_foot_ratio <= 0.45): Rep 1 (0.35) & Rep 2 (0.37) both meet standard
    const baseline = evaluateRules(metrics, skill);
    const rep1Before = baseline.findings.find(
      (f) => f.repNumber === 1 && f.ruleId === "bar-path-verticality"
    );
    const rep2Before = baseline.findings.find(
      (f) => f.repNumber === 2 && f.ruleId === "bar-path-verticality"
    );
    expect(rep1Before?.status).toBe("meets_standard");
    expect(rep2Before?.status).toBe("meets_standard");
    expect(rep1Before?.basis).toBe("engineering_heuristic");
    expect(rep1Before?.heuristicApplied).toContain("Engineering heuristic");

    // Live rule edit: tighten threshold in skill JSON from 0.45 -> 0.36 with ZERO code changes
    const editedSkill = structuredClone(skill);
    const barPathRule = editedSkill.rules.find((r) => r.id === "bar-path-verticality")!;
    barPathRule.evaluationSpec.engineeringHeuristics[0].value = 0.36;

    const afterEdit = evaluateRules(metrics, editedSkill);
    const rep1After = afterEdit.findings.find(
      (f) => f.repNumber === 1 && f.ruleId === "bar-path-verticality"
    );
    const rep2After = afterEdit.findings.find(
      (f) => f.repNumber === 2 && f.ruleId === "bar-path-verticality"
    );

    // Rep 1 (0.35 <= 0.36) stays meets_standard; Rep 2 (0.37 > 0.36) immediately flips to does_not_meet_standard!
    expect(rep1After?.status).toBe("meets_standard");
    expect(rep2After?.status).toBe("does_not_meet_standard");
  });

  it("evaluates squat-depth cleanly when hip and knee are observed and depth is not borderline", async () => {
    const { skill } = await loadSkillFromDisk();
    const metrics = buildCommonSampleMetrics();
    metrics.reps[0].bottomLandmarkStatuses.hip = "observed";
    metrics.reps[0].bottomLandmarkStatuses.knee = "observed";
    metrics.reps[0].depthBorderline = false;
    metrics.reps[0].depthDeltaNorm = 0.14; // clearly below parallel

    metrics.reps[1].bottomLandmarkStatuses.hip = "observed";
    metrics.reps[1].bottomLandmarkStatuses.knee = "observed";
    metrics.reps[1].depthBorderline = false;
    metrics.reps[1].depthDeltaNorm = -0.22; // clearly above parallel

    const res = evaluateRules(metrics, skill);
    expect(
      res.findings.find((f) => f.repNumber === 1 && f.ruleId === "squat-depth")?.status
    ).toBe("meets_standard");
    expect(
      res.findings.find((f) => f.repNumber === 2 && f.ruleId === "squat-depth")?.status
    ).toBe("does_not_meet_standard");
  });
});
