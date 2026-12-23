import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { SkillCitation, SkillDocument } from "@/lib/types";

const LANDMARK_KEYS = [
  "shoulder",
  "hip",
  "knee",
  "ankle",
  "heel",
  "footIndex",
  "ear",
  "nose",
] as const;

const METRIC_FIELDS = [
  "depthDeltaNorm",
  "backAngleStartDeg",
  "backAngleBottomDeg",
  "backAngleAscentDeg",
  "hipAngleBottomDeg",
  "kneeAngleBottomDeg",
  "backAngleAscentDeltaDeg",
  "bottomDwellSec",
  "barVerticalDisplacementNorm",
  "barHorizontalDriftFootRatio",
  "barMidfootOffsetFootRatio",
  "kneeForwardOfToeFootRatio",
  "heelLiftNorm",
  "headTiltDeg",
] as const;

export const SkillCitationSchema = z.object({
  refPage: z.number().int().min(1).max(35),
  section: z.string().min(1),
  figure: z.string().min(1).optional(),
});

export const EngineeringHeuristicSchema = z
  .object({
    key: z.string().min(1),
    metricField: z.enum(METRIC_FIELDS),
    operator: z.enum(["gt", "gte", "lt", "lte", "between", "abs_lte"]),
    value: z.union([z.number().finite(), z.tuple([z.number().finite(), z.number().finite()])]),
    unit: z.string().min(1),
    label: z.literal("engineering_heuristic"),
    rationale: z.string().min(1),
    borderlineMargin: z.number().nonnegative().optional(),
  })
  .superRefine((item, ctx) => {
    if (item.operator === "between") {
      if (!Array.isArray(item.value)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Heuristic "${item.key}" with operator "between" requires a [min, max] tuple.`,
          path: ["value"],
        });
      } else if (item.value[0] > item.value[1]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Heuristic "${item.key}" range min must be <= max.`,
          path: ["value"],
        });
      }
    } else if (Array.isArray(item.value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Heuristic "${item.key}" with operator "${item.operator}" requires a single number.`,
        path: ["value"],
      });
    }
  });

export const RuleEvaluationSpecSchema = z.object({
  scope: z.enum(["per_rep", "video"]),
  requiredLandmarks: z.array(z.enum(LANDMARK_KEYS)),
  requiresBarTrack: z.boolean().optional(),
  requiresFeetVisible: z.boolean().optional(),
  rejectBorderlineDepth: z.boolean().optional(),
  alwaysIncludeCaveat: z.string().min(1).optional(),
  engineeringHeuristics: z.array(EngineeringHeuristicSchema),
});

export const SkillRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.string().min(1),
  citations: z.array(SkillCitationSchema).min(1),
  pdfStandard: z.string().min(1),
  sideView: z.enum(["assessable", "conditional", "not_assessable"]),
  conditions: z.array(z.string()),
  sideViewReason: z.string().min(1),
  evaluationSpec: RuleEvaluationSpecSchema,
  coachingGuidance: z.string().min(1),
});

export const ExcludedNonFormItemSchema = z.object({
  item: z.string().min(1),
  refPages: z.array(z.number().int().min(1).max(35)).min(1),
  reason: z.string().min(1),
});

export const SkillDocumentSchema = z.object({
  skillId: z.string().min(1),
  exercise: z.string().min(1),
  version: z.string().min(1),
  sourceDocument: z.string().min(1),
  pageMappingNote: z.string().min(1),
  excludedNonFormItems: z.array(ExcludedNonFormItemSchema),
  rules: z.array(SkillRuleSchema).min(1),
});

export interface LoadedSkill {
  skill: SkillDocument;
  skillVersionHash: string;
  rawJson: string;
  source: "disk" | "session_override";
}

export const DEFAULT_SKILL_PATH = path.join(process.cwd(), "skills", "barbell-squat.json");

export function computeSkillHash(rawJson: string): string {
  return createHash("sha256").update(rawJson, "utf8").digest("hex").slice(0, 12);
}

export function formatSkillCitation(citation: SkillCitation): string {
  const base = `Ref p. ${citation.refPage} · ${citation.section}`;
  return citation.figure ? `${base} · ${citation.figure}` : base;
}

/**
 * Reads skills/barbell-squat.json fresh from disk on every call (never static-imported or cached)
 * so live edits on disk immediately change deterministic evaluation with zero code changes.
 */
export async function loadSkillFromDisk(skillPath = DEFAULT_SKILL_PATH): Promise<LoadedSkill> {
  const rawJson = await readFile(skillPath, "utf8");
  const parsedJson: unknown = JSON.parse(rawJson);
  const skill = SkillDocumentSchema.parse(parsedJson);
  const skillVersionHash = computeSkillHash(rawJson);
  return {
    skill,
    skillVersionHash,
    rawJson,
    source: "disk",
  };
}

/**
 * Validates an optional in-session skill override payload (useful for read-only deployments like Vercel).
 */
export function validateSkillOverride(rawOverride: unknown): LoadedSkill {
  const parsedJson: unknown =
    typeof rawOverride === "string" ? JSON.parse(rawOverride) : rawOverride;
  const skill = SkillDocumentSchema.parse(parsedJson);
  const rawJson = JSON.stringify(skill, null, 2);
  const skillVersionHash = computeSkillHash(rawJson);
  return {
    skill,
    skillVersionHash,
    rawJson,
    source: "session_override",
  };
}
