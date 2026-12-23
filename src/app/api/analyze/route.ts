import { performance } from "node:perf_hooks";
import { NextResponse } from "next/server";
import { z } from "zod";
import { evaluateRules } from "@/lib/eval/evaluateRules";
import {
  DEFAULT_SKILL_ID,
  loadSkillFromDisk,
  validateSkillOverride,
  type LoadedSkill,
} from "@/lib/eval/loadSkill";
import { SynthesisError, synthesizeFeedback } from "@/lib/eval/synthesizeFeedback";
import { VideoMetricsSchema } from "@/lib/schemas/videoMetrics";
import type { AnalyzeApiResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const AnalyzeRequestSchema = z.object({
  metrics: VideoMetricsSchema,
  skillId: z.string().min(1).optional(),
  skillOverride: z.unknown().optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsedReq = AnalyzeRequestSchema.safeParse(body);
  if (!parsedReq.success) {
    return NextResponse.json(
      {
        error: "invalid_request",
        message: "Invalid VideoMetrics payload.",
        details: parsedReq.error.flatten(),
      },
      { status: 400 }
    );
  }

  const tLoadStart = performance.now();
  let loadedSkill: LoadedSkill;
  try {
    loadedSkill =
      parsedReq.data.skillOverride !== undefined
        ? validateSkillOverride(parsedReq.data.skillOverride)
        : await loadSkillFromDisk(parsedReq.data.skillId ?? DEFAULT_SKILL_ID);
  } catch (err) {
    return NextResponse.json(
      {
        error: "invalid_skill",
        message:
          err instanceof Error
            ? `Skill validation failed: ${err.message}`
            : "Failed to load or validate skill JSON.",
      },
      { status: 400 }
    );
  }
  const loadSkillMs = Number((performance.now() - tLoadStart).toFixed(2));

  // 1. Deterministic TypeScript rule grading (statuses locked here)
  const tEvalStart = performance.now();
  const evaluation = evaluateRules(parsedReq.data.metrics, loadedSkill.skill);
  const evaluateRulesMs = Number((performance.now() - tEvalStart).toFixed(2));

  // 2. Grounded LLM synthesis at temperature=0 (per-rep prose & PDF-cited coaching only)
  try {
    const { report, telemetry } = await synthesizeFeedback(evaluation, loadedSkill, {
      loadSkillMs,
      evaluateRulesMs,
    });
    const responsePayload: AnalyzeApiResponse = {
      report,
      telemetry,
      skill: {
        skillId: loadedSkill.skill.skillId,
        exercise: loadedSkill.skill.exercise,
        version: loadedSkill.skill.version,
        skillVersionHash: loadedSkill.skillVersionHash,
        rulesCount: loadedSkill.skill.rules.length,
      },
    };
    return NextResponse.json(responsePayload);
  } catch (err) {
    if (err instanceof SynthesisError) {
      return NextResponse.json(
        {
          error: err.code,
          message: err.message,
          skillVersionHash: loadedSkill.skillVersionHash,
        },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      {
        error: "unexpected_error",
        message: err instanceof Error ? err.message : "Unexpected analysis error.",
      },
      { status: 500 }
    );
  }
}
