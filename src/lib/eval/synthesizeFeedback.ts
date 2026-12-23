import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import type { AnalyzeTelemetry, AssessmentReport, Finding } from "@/lib/types";
import type { DeterministicEvaluation, DeterministicFinding } from "@/lib/eval/evaluateRules";
import type { LoadedSkill } from "@/lib/eval/loadSkill";

// Current non-deprecated fast JSON-capable Gemini Flash model (designated successor to gemini-2.5-flash)
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

// Published paid-tier USD rates per 1M tokens (used for transparent per-video cost estimation)
const MODEL_PRICING_PER_MILLION: Record<string, { input: number; output: number }> = {
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-3.8-flash": { input: 0.75, output: 3.75 },
};

export type SynthesisErrorCode =
  | "missing_api_key"
  | "api_request_failed"
  | "invalid_model_output";

export class SynthesisError extends Error {
  constructor(
    public readonly code: SynthesisErrorCode,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "SynthesisError";
  }
}

const LlmItemSchema = z.object({
  key: z.string().min(1),
  explanation: z.string().min(1),
  actionableFeedback: z.string().min(1),
});

const LlmSynthesisOutputSchema = z.object({
  overallSummary: z.string().min(1),
  keyTakeaways: z.array(z.string().min(1)).min(1).max(6),
  items: z.array(LlmItemSchema).min(1),
});

function estimateCostUsd(
  model: string,
  inputTokens: number | null,
  outputTokens: number | null
): number | null {
  if (inputTokens === null || outputTokens === null) return null;
  const pricing = MODEL_PRICING_PER_MILLION[model] ?? MODEL_PRICING_PER_MILLION[DEFAULT_GEMINI_MODEL];
  const cost =
    (inputTokens / 1_000_000) * pricing.input + (outputTokens / 1_000_000) * pricing.output;
  return Number(cost.toFixed(6));
}

function buildSystemInstruction(): string {
  return [
    "You are Replens, a strict, honest barbell-squat form coaching assistant.",
    "You receive pre-computed DETERMINISTIC evaluation findings plus verbatim standards and coaching guidance from an authoritative reference manual (Ref pp. 1–35).",
    "HARD RULES — NEVER VIOLATE:",
    "1. NEVER contradict, soften, or change any finding's pre-computed status (meets_standard | does_not_meet_standard | cannot_assess).",
    "2. Ground EVERY explanation and actionableFeedback strictly in the supplied pdfStandard, coachingGuidance, citations, and deterministicReason for that exact item.",
    "3. NEVER invent numeric thresholds or claim an engineering heuristic came from the PDF. If a heuristic was applied, clearly refer to it as an engineering heuristic, not a PDF cutoff.",
    "4. NEVER give generic gym/squat advice that is not present in the supplied pdfStandard or coachingGuidance (e.g., do not invent mobility routines, footwear brands, or unrelated cues).",
    "5. For cannot_assess findings, state plainly why this side-view video or tracking uncertainty prevented assessment, and give one concise, PDF-grounded check or camera-angle suggestion.",
    "6. Write clear, encouraging, plain-English sentences understandable by a non-technical lifter. Keep each explanation to 1–2 crisp sentences and each actionableFeedback to 1–2 concrete sentences.",
    "7. Cite exact Ref page numbers from the supplied citations naturally where helpful.",
  ].join("\n");
}

function buildPromptPayload(evaluation: DeterministicEvaluation, loadedSkill: LoadedSkill) {
  const counts = {
    meets_standard: evaluation.findings.filter((f) => f.status === "meets_standard").length,
    does_not_meet_standard: evaluation.findings.filter((f) => f.status === "does_not_meet_standard")
      .length,
    cannot_assess: evaluation.findings.filter((f) => f.status === "cannot_assess").length,
  };

  // Deduplicate verbatim rule standards/guidance once per ruleId so multi-rep sets stay compact
  const ruleReference: Record<
    string,
    { ruleName: string; citations: string[]; pdfStandard: string; coachingGuidance: string }
  > = {};
  for (const f of evaluation.findings) {
    if (!ruleReference[f.ruleId]) {
      ruleReference[f.ruleId] = {
        ruleName: f.ruleName,
        citations: f.citations,
        pdfStandard: f.pdfStandard,
        coachingGuidance: f.coachingGuidance,
      };
    }
  }

  return {
    exercise: loadedSkill.skill.exercise,
    sourceDocument: loadedSkill.skill.sourceDocument,
    repCount: evaluation.repCount,
    statusCounts: counts,
    disclosures: evaluation.disclosures,
    ruleReference,
    findingsToExplain: evaluation.findings.map((f) => ({
      key: f.key,
      repNumber: f.repNumber,
      ruleId: f.ruleId,
      sideView: f.sideView,
      lockedStatus: f.status,
      observedMeasurement: f.observedMeasurement,
      basis: f.basis,
      heuristicApplied: f.heuristicApplied ?? null,
      deterministicReason: f.deterministicReason,
      uncertaintyNote: f.uncertaintyNote,
    })),
  };
}

function buildFallbackExplanation(f: DeterministicFinding): string {
  return f.deterministicReason;
}

function buildFallbackFeedback(f: DeterministicFinding): string {
  return f.coachingGuidance;
}

export async function synthesizeFeedback(
  evaluation: DeterministicEvaluation,
  loadedSkill: LoadedSkill
): Promise<{ report: AssessmentReport; telemetry: AnalyzeTelemetry }> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new SynthesisError(
      "missing_api_key",
      "GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY to your local .env file and restart the dev server.",
      503
    );
  }

  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const ai = new GoogleGenAI({ apiKey });

  const systemInstruction = buildSystemInstruction();
  const payload = buildPromptPayload(evaluation, loadedSkill);
  const userPrompt = [
    "Generate a grounded overallSummary, 2–4 concise keyTakeaways, and one item per entry in findingsToExplain (matching its exact `key`).",
    "Input JSON:",
    JSON.stringify(payload, null, 2),
  ].join("\n\n");

  const startMs = Date.now();
  let rawText = "";
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;

  try {
    const response = await ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction,
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            overallSummary: { type: Type.STRING },
            keyTakeaways: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            items: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  key: { type: Type.STRING },
                  explanation: { type: Type.STRING },
                  actionableFeedback: { type: Type.STRING },
                },
                required: ["key", "explanation", "actionableFeedback"],
              },
            },
          },
          required: ["overallSummary", "keyTakeaways", "items"],
        },
      },
    });

    rawText = response.text ?? "";
    inputTokens = response.usageMetadata?.promptTokenCount ?? null;
    outputTokens = response.usageMetadata?.candidatesTokenCount ?? null;
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Unknown Gemini API error";
    throw new SynthesisError(
      "api_request_failed",
      `Gemini synthesis request failed (${model}): ${detail}`,
      502
    );
  }

  const latencyMs = Date.now() - startMs;

  let parsedOutput: z.infer<typeof LlmSynthesisOutputSchema>;
  try {
    const json: unknown = JSON.parse(rawText);
    parsedOutput = LlmSynthesisOutputSchema.parse(json);
  } catch (err) {
    throw new SynthesisError(
      "invalid_model_output",
      `Model returned invalid structured JSON: ${err instanceof Error ? err.message : "parse error"}`,
      502
    );
  }

  const itemByKey = new Map(parsedOutput.items.map((item) => [item.key, item]));

  // Merge LLM prose strictly onto deterministic findings (LLM cannot alter statuses/metrics/citations)
  const findings: Finding[] = evaluation.findings.map((det) => {
    const llmItem = itemByKey.get(det.key);
    return {
      repNumber: det.repNumber,
      ruleId: det.ruleId,
      ruleName: det.ruleName,
      category: det.category,
      sideView: det.sideView,
      citations: det.citations,
      pdfStandard: det.pdfStandard,
      status: det.status,
      timestampSec: det.timestampSec,
      frameIndex: det.frameIndex,
      observedMeasurement: det.observedMeasurement,
      basis: det.basis,
      heuristicApplied: det.heuristicApplied,
      explanation: llmItem?.explanation ?? buildFallbackExplanation(det),
      actionableFeedback: llmItem?.actionableFeedback ?? buildFallbackFeedback(det),
      uncertaintyNote: det.uncertaintyNote,
    };
  });

  const report: AssessmentReport = {
    exerciseId: evaluation.exerciseId,
    skillHash: loadedSkill.skillVersionHash,
    overallSummary: parsedOutput.overallSummary,
    keyTakeaways: parsedOutput.keyTakeaways,
    repCount: evaluation.repCount,
    disclosures:
      loadedSkill.source === "session_override"
        ? [
            ...evaluation.disclosures,
            "Session rule override active: evaluation used an in-browser edited copy of skills/barbell-squat.json.",
          ]
        : evaluation.disclosures,
    findings,
  };

  const telemetry: AnalyzeTelemetry = {
    skillVersionHash: loadedSkill.skillVersionHash,
    skillSource: loadedSkill.source,
    modelUsed: model,
    inputTokens,
    outputTokens,
    estimatedCostUsd: estimateCostUsd(model, inputTokens, outputTokens),
    latencyMs,
    rawPromptPreview: userPrompt.slice(0, 4000),
    rawModelOutput: rawText,
  };

  return { report, telemetry };
}
