import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatSkillCitation,
  loadSkillFromDisk,
  resolveSkillFilePath,
  validateSkillOverride,
} from "@/lib/eval/loadSkill";

describe("loadSkill", () => {
  it("loads and validates skills/barbell-squat.json fresh from disk with valid Ref pp. 1–35 citations", async () => {
    const loaded = await loadSkillFromDisk();

    expect(loaded.source).toBe("disk");
    expect(loaded.skill.skillId).toBe("barbell-squat");
    expect(loaded.skillVersionHash).toMatch(/^[a-f0-9]{12}$/);
    expect(loaded.skill.rules.length).toBe(14);
    expect(loaded.skill.excludedNonFormItems.length).toBeGreaterThanOrEqual(4);

    // Every rule must have valid Ref p. 1–35 citations and explicitly labeled engineering heuristics
    for (const rule of loaded.skill.rules) {
      expect(rule.citations.length).toBeGreaterThan(0);
      for (const cite of rule.citations) {
        expect(cite.refPage).toBeGreaterThanOrEqual(1);
        expect(cite.refPage).toBeLessThanOrEqual(35);
        expect(formatSkillCitation(cite)).toContain(`Ref p. ${cite.refPage}`);
      }
      for (const h of rule.evaluationSpec.engineeringHeuristics) {
        expect(h.label).toBe("engineering_heuristic");
      }
    }

    // Verify all 5 required side-view not_assessable rules exist
    const nonAssessableIds = loaded.skill.rules
      .filter((r) => r.sideView === "not_assessable")
      .map((r) => r.id);
    expect(nonAssessableIds).toEqual(
      expect.arrayContaining([
        "stance-width-toe-angle",
        "knees-out-tracking",
        "grip-and-wrists",
        "back-rigidity-flatness",
        "rack-height-and-walkout",
      ])
    );
  });

  it("changes skillVersionHash immediately when the skill JSON is edited on disk (no stale cache)", async () => {
    const original = await loadSkillFromDisk();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "replens-skill-test-"));
    const tmpFile = path.join(tmpDir, "barbell-squat.json");

    try {
      await writeFile(tmpFile, original.rawJson, "utf8");
      const firstRead = await loadSkillFromDisk(tmpFile);
      expect(firstRead.skillVersionHash).toBe(original.skillVersionHash);

      const edited = structuredClone(firstRead.skill);
      const barRule = edited.rules.find((r) => r.id === "bar-path-verticality");
      expect(barRule).toBeDefined();
      barRule!.evaluationSpec.engineeringHeuristics[0].value = 0.25;
      await writeFile(tmpFile, JSON.stringify(edited, null, 2), "utf8");

      const secondRead = await loadSkillFromDisk(tmpFile);
      expect(secondRead.skillVersionHash).not.toBe(firstRead.skillVersionHash);
      expect(
        secondRead.skill.rules.find((r) => r.id === "bar-path-verticality")?.evaluationSpec
          .engineeringHeuristics[0].value
      ).toBe(0.25);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects out-of-range Ref page citations (>35) in skill overrides", async () => {
    const loaded = await loadSkillFromDisk();
    const invalid = structuredClone(loaded.skill);
    invalid.rules[0].citations[0].refPage = 38; // Combined PDF page instead of Ref page

    expect(() => validateSkillOverride(invalid)).toThrow();
  });

  it("blocks path traversal and malformed skillId values in resolveSkillFilePath", () => {
    expect(resolveSkillFilePath("barbell-squat")).toMatch(/skills\/barbell-squat\.json$/);
    expect(resolveSkillFilePath("deadlift")).toMatch(/skills\/deadlift\.json$/);
    expect(() => resolveSkillFilePath("../package")).toThrow(/Invalid skillId/);
    expect(() => resolveSkillFilePath("nested/squat")).toThrow(/Invalid skillId/);
    expect(() => resolveSkillFilePath("Barbell_Squat")).toThrow(/Invalid skillId/);
  });
});
