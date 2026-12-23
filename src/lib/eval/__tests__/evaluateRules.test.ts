import { describe, expect, it } from "vitest";
import type { VideoMetrics } from "@/lib/types";
import { evaluateRules } from "@/lib/eval/evaluateRules";
import { loadSkillFromDisk } from "@/lib/eval/loadSkill";

/**
 * Realistic fixture matching our actual verified 2-rep common-sample capture
 * (`Back Squat (side view).mp4`, 608x1080 portrait, 7.918 s, 120 frames @ 15.2 fps):
 * Uses exact uncertainty wording emitted by `repSegmenter.ts` so per-rule filtering is tested faithfully.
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
        backAngleBottomDeg: 73.6,
        backAngleAscentDeg: 74.0,
        hipAngleBottomDeg: 78.5,
        kneeAngleBottomDeg: 68.1,
        backAngleAscentDeltaDeg: 0.4,
        bottomDwellSec: 0.2,
        barVerticalDisplacementNorm: 0.284,
        barHorizontalDriftFootRatio: 0.35,
        barMidfootOffsetFootRatio: 0.25,
        kneeForwardOfToeFootRatio: 0.38,
        heelLiftNorm: null,
        headTiltDeg: null,
        bottomLandmarkStatuses: {
          shoulder: "estimated",
          hip: "estimated",
          knee: "estimated",
          ankle: "estimated",
          heel: "observed",
          footIndex: "observed",
          ear: "estimated",
          nose: "estimated",
        },
        barTrackStatus: "observed",
        uncertainties: [
          "Shoulder landmark at bottom was estimated (occluded_by_plate) — back and hip angles are approximate.",
          "Shoulder landmark was estimated at rep start or early ascent — back-angle ascent delta is approximate.",
          "Anatomical scale collapse detected at bottom (>20% torso/thigh length deviation from standing baseline) — depth and bottom angles cannot be reliably assessed.",
          "Lower-body scale collapse (>20% foot/thigh deviation) at bottom — heel lift omitted.",
          "Ear or nose landmark was not observed at bottom (occluded/estimated) — head tilt omitted.",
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
        backAngleBottomDeg: 75.1,
        backAngleAscentDeg: 76.0,
        hipAngleBottomDeg: 74.2,
        kneeAngleBottomDeg: 64.9,
        backAngleAscentDeltaDeg: 0.9,
        bottomDwellSec: 0.2,
        barVerticalDisplacementNorm: 0.279,
        barHorizontalDriftFootRatio: 0.37,
        barMidfootOffsetFootRatio: 0.17,
        kneeForwardOfToeFootRatio: 0.42,
        heelLiftNorm: null,
        headTiltDeg: null,
        bottomLandmarkStatuses: {
          shoulder: "estimated",
          hip: "estimated",
          knee: "estimated",
          ankle: "observed",
          heel: "observed",
          footIndex: "observed",
          ear: "estimated",
          nose: "estimated",
        },
        barTrackStatus: "observed",
        uncertainties: [
          "Shoulder landmark at bottom was estimated (occluded_by_plate) — back and hip angles are approximate.",
          "Shoulder landmark was estimated at rep start or early ascent — back-angle ascent delta is approximate.",
          "Anatomical scale collapse detected at bottom (>20% torso/thigh length deviation from standing baseline) — depth and bottom angles cannot be reliably assessed.",
          "Depth is near parallel; MediaPipe hip/knee joint centers differ slightly from Figure 2-1 shorts-crease and top-of-patella landmarks (borderline).",
          "Lower-body scale collapse (>20% foot/thigh deviation) at bottom — heel lift omitted.",
          "Ear or nose landmark was not observed at bottom (occluded/estimated) — head tilt omitted.",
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

  it("filters uncertainties strictly per rule with zero cross-rule bleed and plain-English metric wording", async () => {
    const { skill } = await loadSkillFromDisk();
    const metrics = buildCommonSampleMetrics();
    const result = evaluateRules(metrics, skill);

    const get = (rep: number, id: string) =>
      result.findings.find((f) => f.repNumber === rep && f.ruleId === id)!;

    // 1. Bar-path rules MUST NOT get shoulder occlusion or depth/heel uncertainties
    const rep1BarPath = get(1, "bar-path-verticality");
    expect(rep1BarPath.uncertaintyNote).toBeNull();
    const rep1Midfoot = get(1, "bar-over-midfoot");
    expect(rep1Midfoot.uncertaintyNote).toContain("Barbell weight is unknown");
    expect(rep1Midfoot.uncertaintyNote).not.toContain("Shoulder landmark");
    expect(rep1Midfoot.uncertaintyNote).not.toContain("scale collapse");

    // 2. Squat depth MUST NOT get shoulder occlusion or heel-lift-omitted notes
    const rep2Depth = get(2, "squat-depth");
    expect(rep2Depth.uncertaintyNote).toContain("Anatomical scale collapse");
    expect(rep2Depth.uncertaintyNote).toContain("Depth is near parallel");
    expect(rep2Depth.uncertaintyNote).not.toContain("Shoulder landmark");
    expect(rep2Depth.uncertaintyNote).not.toContain("heel lift omitted");

    // 3. Back angle & hip drive MUST include anatomical scale collapse (explaining hip estimated), NOT depth borderline
    for (const ruleId of ["back-angle", "hip-drive"]) {
      const f2 = get(2, ruleId);
      expect(f2.uncertaintyNote).toContain("Anatomical scale collapse");
      expect(f2.uncertaintyNote).toContain("occluded_by_plate");
      expect(f2.uncertaintyNote).not.toContain("Depth is near parallel");
      expect(f2.uncertaintyNote).not.toContain("heel lift omitted");
    }

    // 4. Eye gaze MUST NOT match "early ascent" or "near parallel" via "ear" substring bug
    const rep2Eye = get(2, "eye-gaze-neck");
    expect(rep2Eye.uncertaintyNote).toContain("Ear or nose landmark");
    expect(rep2Eye.uncertaintyNote).not.toContain("early ascent");
    expect(rep2Eye.uncertaintyNote).not.toContain("Depth is near parallel");

    // 5. Foot balance uses plain-English "heel-lift measurement" (never raw "heelLiftNorm") and excludes torso/depth collapse
    const rep1Foot = get(1, "foot-balance-heels-flat");
    expect(rep1Foot.uncertaintyNote).toContain("heel-lift measurement");
    expect(rep1Foot.uncertaintyNote).not.toContain("heelLiftNorm");
    expect(rep1Foot.uncertaintyNote).toContain("Lower-body scale collapse");
    expect(rep1Foot.uncertaintyNote).not.toContain("depth and bottom angles");
  });

  it("evaluates cleanly observed bar-path metrics deterministically and flips status immediately when a skill heuristic is edited", async () => {
    const { skill } = await loadSkillFromDisk();
    const metrics = buildCommonSampleMetrics();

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
    expect(rep1Before?.heuristicApplied).toBe("Heuristic limit: ≤ 0.45 × foot length");
    expect(rep1Before?.heuristicKey).toBe("max_bar_horizontal_drift_foot_ratio");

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

    expect(rep1After?.status).toBe("meets_standard");
    expect(rep2After?.status).toBe("does_not_meet_standard");
  });

  it("evaluates squat-depth cleanly when hip and knee are observed and depth is not borderline", async () => {
    const { skill } = await loadSkillFromDisk();
    const metrics = buildCommonSampleMetrics();
    metrics.reps[0].bottomLandmarkStatuses.hip = "observed";
    metrics.reps[0].bottomLandmarkStatuses.knee = "observed";
    metrics.reps[0].depthBorderline = false;
    metrics.reps[0].depthDeltaNorm = 0.14;

    metrics.reps[1].bottomLandmarkStatuses.hip = "observed";
    metrics.reps[1].bottomLandmarkStatuses.knee = "observed";
    metrics.reps[1].depthBorderline = false;
    metrics.reps[1].depthDeltaNorm = -0.22;

    const res = evaluateRules(metrics, skill);
    expect(
      res.findings.find((f) => f.repNumber === 1 && f.ruleId === "squat-depth")?.status
    ).toBe("meets_standard");
    expect(
      res.findings.find((f) => f.repNumber === 2 && f.ruleId === "squat-depth")?.status
    ).toBe("does_not_meet_standard");
  });
});
