import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import type { AnalyzeTelemetry, AssessmentReport, Finding } from "@/lib/types";
import type { DeterministicEvaluation, DeterministicFinding } from "@/lib/eval/evaluateRules";
import type { LoadedSkill } from "@/lib/eval/loadSkill";

// Active non-deprecated Flash model chain: fast thinkingBudget:0 primary + instant failover on 400/404/503/timeout
const DEFAULT_PRIMARY_MODEL = "gemini-3.1-flash-lite";
const FALLBACK_MODEL_CHAIN = [
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
] as const;

// Hard per-attempt timeout (<= 15s guardrail so hanging models fail over fast)
const PER_ATTEMPT_TIMEOUT_MS = 10_000;
// In-memory cooldown for models that timed out or returned 503/404 (prevents repeated timeout penalties on re-runs)
const MODEL_COOLDOWN_MS = 5 * 60 * 1000;
const unhealthyModelUntil = new Map<string, number>();
// Tight output budget keeps JSON responses crisp and low-latency
const MAX_OUTPUT_TOKENS = 1800;

// Models known to support explicit thinkingBudget: 0 (others still fall back cleanly on 400)
const MODELS_SUPPORTING_THINKING_BUDGET_ZERO = new Set([
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
]);

// Published paid-tier USD rates per 1M tokens (used for transparent per-video cost estimation)
const MODEL_PRICING_PER_MILLION: Record<string, { input: number; output: number }> = {
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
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
  keyTakeaways: z.array(z.string().min(1)).min(1).max(5),
  items: z.array(LlmItemSchema),
});

function estimateCostUsd(
  model: string,
  inputTokens: number | null,
  outputTokens: number | null
): number | null {
  if (inputTokens === null || outputTokens === null) return null;
  const pricing =
    MODEL_PRICING_PER_MILLION[model] ?? MODEL_PRICING_PER_MILLION[DEFAULT_PRIMARY_MODEL];
  const cost =
    (inputTokens / 1_000_000) * pricing.input + (outputTokens / 1_000_000) * pricing.output;
  return Number(cost.toFixed(6));
}

function buildSystemInstruction(loadedSkill: LoadedSkill): string {
  return [
    `You are Replens, a concise, honest form coach for ${loadedSkill.skill.exercise}.`,
    `You receive pre-computed DETERMINISTIC findings plus a deduplicated ruleReference map from ${loadedSkill.skill.sourceDocument}.`,
    "HARD RULES:",
    "1. NEVER contradict or alter any finding's lockedStatus (meets_standard | does_not_meet_standard | cannot_assess).",
    "2. Ground EVERY explanation and actionableFeedback strictly in that ruleId's ruleReference (std, cue, cites) and the item's reason/obs/lim.",
    "3. NEVER invent numeric cutoffs or claim a heuristic limit came from the PDF. Refer to heuristic limits explicitly as engineering heuristics.",
    "4. NEVER add generic exercise advice absent from ruleReference.",
    "5. CRITICAL HONESTY RULE FOR cannot_assess: NEVER tell the user to 'fix', 'improve', 'hit', or 'commit to' a movement standard (such as depth, back angle, or hip drive) as if they failed it when its lockedStatus is cannot_assess. In overallSummary, keyTakeaways, and cannot_assess items, frame unassessed checks strictly as camera-angle, framing, or manual visual-verification guidance—never as form faults.",
    "6. Be terse and high-signal: overallSummary = 2 crisp sentences; keyTakeaways = 2–3 short bullets; graded items = 1–2 concise sentences each; cannot_assess items = 1 crisp sentence for explanation and 1 crisp sentence for actionableFeedback (do not name a specific rep number for shared cannot_assess keys).",
    "7. Cite Ref pages naturally from ruleReference.cites.",
  ].join("\n");
}

interface PromptFindingItem {
  key: string;
  reps: number[];
  ruleId: string;
  lockedStatus: DeterministicFinding["status"];
  obs: string | null;
  lim: string | null;
  reason: string;
}

/**
 * Builds a deduplicated prompt:
 * - Every graded per-rep finding (`meets_standard` / `does_not_meet_standard`) gets its own per-rep synthesis key.
 * - Repeated per-rep `cannot_assess` findings for the same ruleId are grouped into one synthesis key
 *   so multi-rep sets don't waste output tokens generating identical caveats N times.
 * - Video-level non-side-view rules (`repNumber === 0`) are excluded entirely (rendered deterministically at 0 tokens).
 */
export function buildCompactPrompt(
  evaluation: DeterministicEvaluation,
  loadedSkill: LoadedSkill,
  perRepFindings: DeterministicFinding[],
  nonSideViewCount: number
) {
  const counts = {
    meets_standard: evaluation.findings.filter((f) => f.status === "meets_standard").length,
    does_not_meet_standard: evaluation.findings.filter((f) => f.status === "does_not_meet_standard")
      .length,
    cannot_assess_per_rep: perRepFindings.filter((f) => f.status === "cannot_assess").length,
    cannot_assess_non_side_view: nonSideViewCount,
  };

  const ruleReference: Record<
    string,
    { name: string; cites: string[]; std: string; cue: string }
  > = {};
  for (const f of perRepFindings) {
    if (!ruleReference[f.ruleId]) {
      ruleReference[f.ruleId] = {
        name: f.ruleName,
        cites: f.citations.slice(0, 3),
        std: f.pdfStandard,
        cue: f.coachingGuidance,
      };
    }
  }

  const findingToPromptKey = new Map<string, string>();
  const groupedCannotAssess = new Map<string, PromptFindingItem>();
  const findingsToExplain: PromptFindingItem[] = [];

  for (const f of perRepFindings) {
    if (f.status !== "cannot_assess") {
      findingToPromptKey.set(f.key, f.key);
      findingsToExplain.push({
        key: f.key,
        reps: [f.repNumber],
        ruleId: f.ruleId,
        lockedStatus: f.status,
        obs: f.observedMeasurement,
        lim: f.heuristicApplied ?? null,
        reason: f.uncertaintyNote
          ? `${f.deterministicReason} Caveat: ${f.uncertaintyNote}`
          : f.deterministicReason,
      });
    } else {
      const sharedKey = `cannot_assess:${f.ruleId}`;
      findingToPromptKey.set(f.key, sharedKey);
      const existing = groupedCannotAssess.get(sharedKey);
      if (existing) {
        existing.reps.push(f.repNumber);
      } else {
        const entry: PromptFindingItem = {
          key: sharedKey,
          reps: [f.repNumber],
          ruleId: f.ruleId,
          lockedStatus: "cannot_assess",
          obs: f.observedMeasurement,
          lim: null,
          reason: f.uncertaintyNote ?? f.deterministicReason,
        };
        groupedCannotAssess.set(sharedKey, entry);
        findingsToExplain.push(entry);
      }
    }
  }

  const payload = {
    exercise: loadedSkill.skill.exercise,
    repCount: evaluation.repCount,
    counts,
    ruleReference,
    findingsToExplain,
  };

  return { payload, findingToPromptKey, llmItemCount: findingsToExplain.length };
}

/**
 * Purely deterministic explanation for non-side-view / video-level rules (0 LLM tokens wasted).
 * Grounded 100% in the loaded skill JSON's sideViewReason, citations, and coachingGuidance.
 */
export function buildDeterministicVideoExplanation(f: DeterministicFinding): string {
  const primaryCites = f.citations.slice(0, 2).join("; ");
  const reason = f.uncertaintyNote ?? f.deterministicReason;
  return `${reason} (${primaryCites}).`;
}

function isInvalidArgumentError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("INVALID_ARGUMENT") || msg.includes('"code":400') || msg.includes("status 400");
}

function parseModelList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function getCandidateModels(): string[] {
  const configured = parseModelList(process.env.GEMINI_MODEL);
  const envFallbacks = parseModelList(process.env.GEMINI_FALLBACK_MODEL);
  const all = Array.from(new Set([...configured, ...FALLBACK_MODEL_CHAIN, ...envFallbacks]));
  const now = Date.now();
  const healthy = all.filter((m) => (unhealthyModelUntil.get(m) ?? 0) <= now);
  return healthy.length > 0 ? healthy : all;
}

async function callGeminiOnce(params: {
  ai: GoogleGenAI;
  model: string;
  systemInstruction: string;
  userPrompt: string;
  useThinkingZero: boolean;
}) {
  const { ai, model, systemInstruction, userPrompt, useThinkingZero } = params;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Timed out after ${PER_ATTEMPT_TIMEOUT_MS}ms`));
    }, PER_ATTEMPT_TIMEOUT_MS);
  });

  try {
    const requestPromise = ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction,
        temperature: 0,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        abortSignal: controller.signal,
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
        ...(useThinkingZero ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
      },
    });
    return await Promise.race([requestPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Deterministic-only fallback report used strictly when GEMINI_API_KEY is configured
 * but all upstream Gemini models fail (e.g., transient 503 outage or timeout).
 * Preserves 100% of deterministic verdicts, measurements, and PDF citations honestly.
 */
export function buildDeterministicFallbackSynthesis(
  evaluation: DeterministicEvaluation,
  loadedSkill: LoadedSkill,
  errorDetail: string
): {
  overallSummary: string;
  keyTakeaways: string[];
  itemMap: Map<string, { explanation: string; actionableFeedback: string }>;
  fallbackDisclosure: string;
} {
  const meets = evaluation.findings.filter((f) => f.status === "meets_standard").length;
  const fails = evaluation.findings.filter((f) => f.status === "does_not_meet_standard").length;
  const cannotAssess = evaluation.findings.filter((f) => f.status === "cannot_assess").length;

  const overallSummary = `Deterministic evaluation completed across ${evaluation.repCount} ${
    evaluation.repCount === 1 ? "rep" : "reps"
  } (${meets} meets standard, ${fails} does not meet, ${cannotAssess} cannot assess) using ${
    loadedSkill.skill.sourceDocument
  }. Live AI narrative synthesis was temporarily unavailable, so each card displays its deterministic measurement and document-grounded guidance directly.`;

  const keyTakeaways: string[] = [
    `Graded findings: ${meets} met configured engineering heuristics and ${fails} exceeded configured limits.`,
    `${cannotAssess} checks were marked Cannot assess due to camera angle, occlusion, or tracking uncertainty—verify those visually or from an unobstructed angle.`,
  ];

  return {
    overallSummary,
    keyTakeaways,
    itemMap: new Map(),
    fallbackDisclosure: `Deterministic fallback active: upstream Gemini synthesis was temporarily unavailable (${errorDetail.slice(0, 140)}). Verdicts, measurements, and PDF citations remain fully deterministic.`,
  };
}

export interface SynthesisTimingContext {
  loadSkillMs?: number;
  evaluateRulesMs?: number;
}

export async function synthesizeFeedback(
  evaluation: DeterministicEvaluation,
  loadedSkill: LoadedSkill,
  timing?: SynthesisTimingContext
): Promise<{ report: AssessmentReport; telemetry: AnalyzeTelemetry }> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new SynthesisError(
      "missing_api_key",
      "GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY to your local .env file and restart the dev server.",
      503
    );
  }

  // Split: send ONLY deduplicated per-rep items to Gemini; keep non-side-view rules purely deterministic
  const perRepFindings = evaluation.findings.filter((f) => f.repNumber > 0);
  const deterministicOnlyFindings = evaluation.findings.filter((f) => f.repNumber === 0);

  const ai = new GoogleGenAI({ apiKey });
  const systemInstruction = buildSystemInstruction(loadedSkill);
  const { payload, findingToPromptKey, llmItemCount } = buildCompactPrompt(
    evaluation,
    loadedSkill,
    perRepFindings,
    deterministicOnlyFindings.length
  );

  // Compact JSON (no redundant whitespace) cuts input tokens while staying lossless
  const userPrompt =
    "Return JSON overallSummary, keyTakeaways, and items covering every key in findingsToExplain.\n" +
    JSON.stringify(payload);

  const candidates = getCandidateModels();
  const startMs = Date.now();

  let rawText = "";
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  let modelUsed = candidates[0];
  let thinkingConfigUsed = "default";
  const attemptErrors: string[] = [];

  for (const candidateModel of candidates) {
    const tryThinkingZero = MODELS_SUPPORTING_THINKING_BUDGET_ZERO.has(candidateModel);

    try {
      const response = await callGeminiOnce({
        ai,
        model: candidateModel,
        systemInstruction,
        userPrompt,
        useThinkingZero: tryThinkingZero,
      });
      const text = (response.text ?? "").trim();
      if (!text) {
        throw new Error(`Empty response text from ${candidateModel}`);
      }
      rawText = text;
      inputTokens = response.usageMetadata?.promptTokenCount ?? null;
      outputTokens = response.usageMetadata?.candidatesTokenCount ?? null;
      modelUsed = candidateModel;
      thinkingConfigUsed = tryThinkingZero ? "thinkingBudget: 0" : "model_default (no_thoughts)";
      break;
    } catch (err) {
      // Safe fallback if a model rejects thinkingConfig with HTTP 400
      if (tryThinkingZero && isInvalidArgumentError(err)) {
        try {
          const retryRes = await callGeminiOnce({
            ai,
            model: candidateModel,
            systemInstruction,
            userPrompt,
            useThinkingZero: false,
          });
          const retryText = (retryRes.text ?? "").trim();
          if (!retryText) {
            throw new Error(`Empty retry response text from ${candidateModel}`);
          }
          rawText = retryText;
          inputTokens = retryRes.usageMetadata?.promptTokenCount ?? null;
          outputTokens = retryRes.usageMetadata?.candidatesTokenCount ?? null;
          modelUsed = candidateModel;
          thinkingConfigUsed = "model_default (thinkingConfig unsupported)";
          break;
        } catch (retryErr) {
          unhealthyModelUntil.set(candidateModel, Date.now() + MODEL_COOLDOWN_MS);
          attemptErrors.push(
            `${candidateModel}: ${retryErr instanceof Error ? retryErr.message : "unknown error"}`
          );
          continue;
        }
      }
      unhealthyModelUntil.set(candidateModel, Date.now() + MODEL_COOLDOWN_MS);
      attemptErrors.push(
        `${candidateModel}: ${err instanceof Error ? err.message : "unknown error"}`
      );
    }
  }

  const latencyMs = Date.now() - startMs;

  let overallSummary: string;
  let keyTakeaways: string[];
  let itemByKey: Map<string, { explanation: string; actionableFeedback: string }>;
  let fallbackDisclosure: string | null = null;

  if (!rawText) {
    const fb = buildDeterministicFallbackSynthesis(
      evaluation,
      loadedSkill,
      attemptErrors.join(" | ") || "empty model output"
    );
    overallSummary = fb.overallSummary;
    keyTakeaways = fb.keyTakeaways;
    itemByKey = fb.itemMap;
    fallbackDisclosure = fb.fallbackDisclosure;
    modelUsed = "deterministic-fallback";
    thinkingConfigUsed = "n/a (upstream unavailable)";
    inputTokens = 0;
    outputTokens = 0;
  } else {
    try {
      const json: unknown = JSON.parse(rawText);
      const parsedOutput = LlmSynthesisOutputSchema.parse(json);
      overallSummary = parsedOutput.overallSummary;
      keyTakeaways = parsedOutput.keyTakeaways;
      itemByKey = new Map(parsedOutput.items.map((item) => [item.key, item]));
    } catch (err) {
      const fb = buildDeterministicFallbackSynthesis(
        evaluation,
        loadedSkill,
        `Invalid structured JSON from ${modelUsed}: ${err instanceof Error ? err.message : "parse error"}`
      );
      overallSummary = fb.overallSummary;
      keyTakeaways = fb.keyTakeaways;
      itemByKey = fb.itemMap;
      fallbackDisclosure = fb.fallbackDisclosure;
      modelUsed = "deterministic-fallback";
      thinkingConfigUsed = "n/a (schema fallback)";
    }
  }

  // Merge LLM prose strictly onto per-rep findings; render non-side-view rules deterministically (0 tokens)
  const findings: Finding[] = evaluation.findings.map((det) => {
    const isDeterministicOnly = det.repNumber === 0;
    const promptKey = findingToPromptKey.get(det.key);
    const llmItem = isDeterministicOnly || !promptKey ? undefined : itemByKey.get(promptKey);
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
      heuristicKey: det.heuristicKey,
      explanation: isDeterministicOnly
        ? buildDeterministicVideoExplanation(det)
        : (llmItem?.explanation ?? det.deterministicReason),
      actionableFeedback: isDeterministicOnly
        ? det.coachingGuidance
        : (llmItem?.actionableFeedback ?? det.coachingGuidance),
      uncertaintyNote: det.uncertaintyNote,
    };
  });

  const disclosures = [...evaluation.disclosures];
  if (loadedSkill.source === "session_override") {
    disclosures.push(
      `Session rule override active: evaluation used an in-browser edited copy of skills/${loadedSkill.skill.skillId}.json.`
    );
  }
  if (fallbackDisclosure) {
    disclosures.push(fallbackDisclosure);
  }

  const report: AssessmentReport = {
    exerciseId: evaluation.exerciseId,
    skillHash: loadedSkill.skillVersionHash,
    overallSummary,
    keyTakeaways,
    repCount: evaluation.repCount,
    disclosures,
    findings,
  };

  const telemetry: AnalyzeTelemetry = {
    skillVersionHash: loadedSkill.skillVersionHash,
    skillSource: loadedSkill.source,
    modelUsed,
    thinkingConfigUsed,
    inputTokens,
    outputTokens,
    estimatedCostUsd: fallbackDisclosure ? 0 : estimateCostUsd(modelUsed, inputTokens, outputTokens),
    loadSkillMs: timing?.loadSkillMs,
    evaluateRulesMs: timing?.evaluateRulesMs,
    latencyMs,
    llmSynthesizedCount: fallbackDisclosure ? 0 : llmItemCount,
    deterministicOnlyCount: fallbackDisclosure
      ? evaluation.findings.length
      : deterministicOnlyFindings.length,
    rawPromptPreview: userPrompt.slice(0, 4000),
    rawModelOutput: rawText || JSON.stringify({ fallback: true, errors: attemptErrors }),
  };

  return { report, telemetry };
}
