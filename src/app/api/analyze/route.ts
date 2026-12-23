import { performance } from "node:perf_hooks";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { AnalyzeApiResponse } from "@/lib/types";
import { evaluateRules } from "@/lib/eval/evaluateRules";
import { loadSkillFromDisk, validateSkillOverride, type LoadedSkill } from "@/lib/eval/loadSkill";
import { SynthesisError, synthesizeFeedback } from "@/lib/eval/synthesizeFeedback";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const PointStatusSchema = z.enum(["observed", "estimated", "missing"]);

const VideoQualityDiagnosticsSchema = z.object({
  personCountMode: z.number().int().nonnegative(),
  sideViewRatio: z.number().min(0).max(1),
  observedCoverage: z.record(z.string(), z.number()),
  plateOccludedShoulderFraction: z.number().min(0).max(1),
  feetVisibleFraction: z.number().min(0).max(1),
  framingIssues: z.array(z.string()),
  passesQualityGate: z.boolean(),
});

const RepMetricsSchema = z.object({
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

const VideoMetricsSchema = z.object({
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

const AnalyzeRequestSchema = z.object({
  metrics: VideoMetricsSchema,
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
        : await loadSkillFromDisk();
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
