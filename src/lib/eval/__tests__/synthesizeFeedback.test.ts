import { describe, expect, it } from "vitest";
import { evaluateRules } from "@/lib/eval/evaluateRules";
import { loadSkillFromDisk } from "@/lib/eval/loadSkill";
import {
  buildCompactPrompt,
  buildDeterministicFallbackSynthesis,
  buildDeterministicVideoExplanation,
} from "@/lib/eval/synthesizeFeedback";
import { buildCommonSampleMetrics } from "@/lib/eval/__tests__/fixtures";

describe("synthesizeFeedback helpers (offline)", () => {
  it("deduplicates ruleReference, excludes non-side-view rules, and groups repeated per-rep cannot_assess caveats", async () => {
    const loaded = await loadSkillFromDisk();
    const evaluation = evaluateRules(buildCommonSampleMetrics(), loaded.skill);

    const perRep = evaluation.findings.filter((f) => f.repNumber > 0);
    const videoOnly = evaluation.findings.filter((f) => f.repNumber === 0);
    expect(videoOnly.length).toBe(6);

    const { payload, findingToPromptKey, llmItemCount } = buildCompactPrompt(
      evaluation,
      loaded,
      perRep,
      videoOnly.length
    );

    // 4 graded per-rep items + 6 grouped cannot_assess rules = 10 compact LLM items (vs 22 total findings)
    expect(llmItemCount).toBe(10);
    expect(Object.keys(payload.ruleReference).length).toBe(8);
    expect(payload.ruleReference["stance-width-toe-angle"]).toBeUndefined();

    // Every graded finding keeps its own per-rep key
    expect(findingToPromptKey.get("1:bar-path-verticality")).toBe("1:bar-path-verticality");
    expect(findingToPromptKey.get("2:bar-path-verticality")).toBe("2:bar-path-verticality");

    // Repeated per-rep cannot_assess findings share one synthesis key across reps
    expect(findingToPromptKey.get("1:back-angle")).toBe("cannot_assess:back-angle");
    expect(findingToPromptKey.get("2:back-angle")).toBe("cannot_assess:back-angle");
  });

  it("builds deterministic PDF-cited explanations for non-side-view rules at zero LLM tokens", async () => {
    const loaded = await loadSkillFromDisk();
    const evaluation = evaluateRules(buildCommonSampleMetrics(), loaded.skill);
    const stance = evaluation.findings.find(
      (f) => f.repNumber === 0 && f.ruleId === "stance-width-toe-angle"
    );
    expect(stance).toBeDefined();
    const text = buildDeterministicVideoExplanation(stance!);
    expect(text).toContain("Ref p. 14");
    expect(text).toContain("side-view camera");
  });

  it("builds a transparent deterministic fallback summary when all upstream LLM models fail", async () => {
    const loaded = await loadSkillFromDisk();
    const evaluation = evaluateRules(buildCommonSampleMetrics(), loaded.skill);

    const fb = buildDeterministicFallbackSynthesis(evaluation, loaded, "503 UNAVAILABLE");
    expect(fb.overallSummary).toContain("4 meets standard");
    expect(fb.overallSummary).toContain("18 cannot assess");
    expect(fb.keyTakeaways.length).toBeGreaterThanOrEqual(2);
    expect(fb.fallbackDisclosure).toContain("Deterministic fallback active");
    expect(fb.fallbackDisclosure).toContain("503 UNAVAILABLE");
  });
});
