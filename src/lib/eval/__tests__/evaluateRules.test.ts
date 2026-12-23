import { describe, expect, it } from "vitest";
import { evaluateRules } from "@/lib/eval/evaluateRules";
import { loadSkillFromDisk } from "@/lib/eval/loadSkill";
import { buildCommonSampleMetrics } from "@/lib/eval/__tests__/fixtures";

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

    // 3. Back angle & hip drive MUST include anatomical scale collapse, NOT depth borderline
    for (const ruleId of ["back-angle", "hip-drive"]) {
      const f2 = get(2, ruleId);
      expect(f2.uncertaintyNote).toContain("Anatomical scale collapse");
      expect(f2.uncertaintyNote).toContain("occluded_by_plate");
      expect(f2.uncertaintyNote).not.toContain("Depth is near parallel");
      expect(f2.uncertaintyNote).not.toContain("heel lift omitted");
    }

    // 4. Eye gaze MUST NOT match "early ascent" or "near parallel"
    const rep2Eye = get(2, "eye-gaze-neck");
    expect(rep2Eye.uncertaintyNote).toContain("Ear or nose landmark");
    expect(rep2Eye.uncertaintyNote).not.toContain("early ascent");
    expect(rep2Eye.uncertaintyNote).not.toContain("Depth is near parallel");

    // 5. Foot balance uses plain-English "heel-lift measurement" (never raw "heelLiftNorm")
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
