import type {
  EngineeringHeuristic,
  FindingStatus,
  RepMetrics,
  SkillDocument,
  SkillRule,
  VideoMetrics,
} from "@/lib/types";
import { formatSkillCitation } from "@/lib/eval/loadSkill";

export interface DeterministicFinding {
  key: string; // `${repNumber}:${ruleId}`
  repNumber: number; // 0 for video-level / non-assessable rules, 1..N for per-rep rules
  ruleId: string;
  ruleName: string;
  category: string;
  sideView: SkillRule["sideView"];
  citations: string[];
  pdfStandard: string;
  coachingGuidance: string;
  status: FindingStatus;
  timestampSec: number | null;
  frameIndex: number | null;
  observedMeasurement: string | null;
  basis: "pdf_rule" | "engineering_heuristic" | "insufficient_evidence";
  heuristicApplied?: string;
  deterministicReason: string;
  uncertaintyNote: string | null;
}

export interface DeterministicEvaluation {
  exerciseId: string;
  repCount: number;
  disclosures: string[];
  findings: DeterministicFinding[];
}

// Minimum fraction of frames with visible feet before normalizing bar drift / midfoot offset
const MIN_FEET_VISIBLE_FRACTION = 0.5; // engineering heuristic

function formatNumber(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 10) return n.toFixed(1);
  return Number(n.toFixed(2)).toString();
}

function formatHeuristicThreshold(h: EngineeringHeuristic): string {
  if (h.operator === "between" && Array.isArray(h.value)) {
    return `${h.value[0]}–${h.value[1]} ${h.unit}`;
  }
  const v = Array.isArray(h.value) ? h.value[0] : h.value;
  switch (h.operator) {
    case "gt":
      return `> ${v} ${h.unit}`;
    case "gte":
      return `>= ${v} ${h.unit}`;
    case "lt":
      return `< ${v} ${h.unit}`;
    case "lte":
      return `<= ${v} ${h.unit}`;
    case "abs_lte":
      return `|value| <= ${v} ${h.unit}`;
    default:
      return `${v} ${h.unit}`;
  }
}

type HeuristicCheckOutcome = "pass" | "fail" | "borderline";

function evaluateSingleHeuristic(
  rawValue: number,
  h: EngineeringHeuristic
): HeuristicCheckOutcome {
  const margin = h.borderlineMargin ?? 0;

  if (h.operator === "between" && Array.isArray(h.value)) {
    const [low, high] = h.value;
    if (margin > 0 && (Math.abs(rawValue - low) <= margin || Math.abs(rawValue - high) <= margin)) {
      return "borderline";
    }
    return rawValue >= low && rawValue <= high ? "pass" : "fail";
  }

  const threshold = Array.isArray(h.value) ? h.value[0] : h.value;
  const compareValue = h.operator === "abs_lte" ? Math.abs(rawValue) : rawValue;

  if (margin > 0 && Math.abs(compareValue - threshold) <= margin) {
    return "borderline";
  }

  switch (h.operator) {
    case "gt":
      return rawValue > threshold ? "pass" : "fail";
    case "gte":
      return rawValue >= threshold ? "pass" : "fail";
    case "lt":
      return rawValue < threshold ? "pass" : "fail";
    case "lte":
      return rawValue <= threshold ? "pass" : "fail";
    case "abs_lte":
      return Math.abs(rawValue) <= threshold ? "pass" : "fail";
    default:
      return "fail";
  }
}

function uniqueStrings(items: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item?.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function collectRelevantUncertainties(rep: RepMetrics, rule: SkillRule): string[] {
  const keywords = new Set<string>();
  for (const lm of rule.evaluationSpec.requiredLandmarks) {
    keywords.add(lm.toLowerCase());
  }
  if (rule.evaluationSpec.requiresBarTrack) {
    keywords.add("bar");
    keywords.add("plate");
    keywords.add("midfoot");
  }
  if (rule.evaluationSpec.rejectBorderlineDepth) {
    keywords.add("depth");
    keywords.add("parallel");
    keywords.add("collapse");
  }
  if (rule.id === "foot-balance-heels-flat") {
    keywords.add("heel");
    keywords.add("foot");
    keywords.add("collapse");
  }
  if (rule.id === "eye-gaze-neck") {
    keywords.add("head");
    keywords.add("ear");
    keywords.add("nose");
  }

  return rep.uncertainties.filter((note) => {
    const lower = note.toLowerCase();
    for (const kw of keywords) {
      if (lower.includes(kw)) return true;
    }
    return false;
  });
}

function makeVideoLevelCannotAssess(
  rule: SkillRule,
  reason: string,
  uncertaintyNote: string
): DeterministicFinding {
  return {
    key: `0:${rule.id}`,
    repNumber: 0,
    ruleId: rule.id,
    ruleName: rule.name,
    category: rule.category,
    sideView: rule.sideView,
    citations: rule.citations.map(formatSkillCitation),
    pdfStandard: rule.pdfStandard,
    coachingGuidance: rule.coachingGuidance,
    status: "cannot_assess",
    timestampSec: null,
    frameIndex: null,
    observedMeasurement: null,
    basis: "insufficient_evidence",
    deterministicReason: reason,
    uncertaintyNote,
  };
}

function evaluateRuleForRep(
  rule: SkillRule,
  rep: RepMetrics,
  metrics: VideoMetrics
): DeterministicFinding {
  const citations = rule.citations.map(formatSkillCitation);
  const spec = rule.evaluationSpec;
  const relevantUncertainties = collectRelevantUncertainties(rep, rule);
  const baseKey = `${rep.repNumber}:${rule.id}`;

  const buildCannotAssess = (
    reason: string,
    observedMeasurement: string | null = null,
    extraNotes: string[] = []
  ): DeterministicFinding => {
    const notes = uniqueStrings([
      reason,
      ...extraNotes,
      ...relevantUncertainties,
      spec.alwaysIncludeCaveat,
    ]);
    return {
      key: baseKey,
      repNumber: rep.repNumber,
      ruleId: rule.id,
      ruleName: rule.name,
      category: rule.category,
      sideView: rule.sideView,
      citations,
      pdfStandard: rule.pdfStandard,
      coachingGuidance: rule.coachingGuidance,
      status: "cannot_assess",
      timestampSec: rep.bottomTimeSec,
      frameIndex: rep.bottomFrame,
      observedMeasurement,
      basis: "insufficient_evidence",
      deterministicReason: reason,
      uncertaintyNote: notes.join(" "),
    };
  };

  // 1. No measurable heuristics in the skill rule
  if (spec.engineeringHeuristics.length === 0) {
    return buildCannotAssess(
      "The reference document and loaded skill define no measurable side-view threshold for this criterion."
    );
  }

  // 2. Bar tracking precondition (strictly observed; never shoulder proxy)
  if (spec.requiresBarTrack && rep.barTrackStatus !== "observed") {
    return buildCannotAssess(
      `Barbell/plate tracking was not reliably observed during Rep ${rep.repNumber} (bar track status: ${rep.barTrackStatus}).`
    );
  }

  // 3. Feet visibility precondition for foot-length normalized metrics
  if (spec.requiresFeetVisible && metrics.quality.feetVisibleFraction < MIN_FEET_VISIBLE_FRACTION) {
    return buildCannotAssess(
      `Shoes/feet were visible in only ${Math.round(metrics.quality.feetVisibleFraction * 100)}% of frames, preventing reliable foot-scale normalization.`
    );
  }

  // 4. Required landmarks must ALL be strictly `observed` at the bottom frame
  const nonObservedLandmarks = spec.requiredLandmarks
    .map((lm) => ({ lm, status: rep.bottomLandmarkStatuses[lm] ?? "missing" }))
    .filter((entry) => entry.status !== "observed");

  if (nonObservedLandmarks.length > 0) {
    const lmSummary = nonObservedLandmarks
      .map((entry) => `${entry.lm} (${entry.status})`)
      .join(", ");
    const plateNote =
      nonObservedLandmarks.some((e) => e.lm === "shoulder") &&
      metrics.quality.plateOccludedShoulderFraction >= 0.5
        ? " The near-side weight plate occluded the shoulder landmark in side view."
        : "";
    return buildCannotAssess(
      `Required bottom-frame landmark(s) were not cleanly observed: ${lmSummary}.${plateNote}`
    );
  }

  // 5. Borderline depth honesty guard (MediaPipe joint centers vs. Figure 2-1 shorts crease/patella)
  if (spec.rejectBorderlineDepth && rep.depthBorderline) {
    const rawDepthText =
      rep.depthDeltaNorm !== null
        ? `${rep.depthDeltaNorm >= 0 ? "+" : ""}${formatNumber(rep.depthDeltaNorm)} × thigh length (uncertain — borderline / pose collapse)`
        : null;
    return buildCannotAssess(
      `Rep ${rep.repNumber} depth falls inside the borderline uncertainty band (or experienced bottom-frame pose scale collapse), so 2D pose landmarks cannot reliably verify the Figure 2-1 shorts-crease vs. patella-top plane.`,
      rawDepthText
    );
  }

  // 6. Evaluate every configured engineering heuristic deterministically
  const measurementParts: string[] = [];
  const heuristicLabels: string[] = [];
  const failedChecks: string[] = [];
  const borderlineChecks: string[] = [];

  for (const h of spec.engineeringHeuristics) {
    const rawVal = rep[h.metricField];
    if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) {
      return buildCannotAssess(
        `Required metric "${h.metricField}" was unavailable for Rep ${rep.repNumber}.`
      );
    }

    const formattedThreshold = formatHeuristicThreshold(h);
    const signedPrefix =
      (h.metricField === "depthDeltaNorm" ||
        h.metricField === "barMidfootOffsetFootRatio" ||
        h.metricField === "kneeForwardOfToeFootRatio" ||
        h.metricField === "backAngleAscentDeltaDeg" ||
        h.metricField === "headTiltDeg") &&
      rawVal > 0
        ? "+"
        : "";
    const formattedVal = `${signedPrefix}${formatNumber(rawVal)} ${h.unit}`;
    measurementParts.push(formattedVal);
    heuristicLabels.push(`${h.key} (${formattedThreshold})`);

    const outcome = evaluateSingleHeuristic(rawVal, h);
    if (outcome === "borderline") {
      borderlineChecks.push(
        `${h.metricField} = ${formattedVal} is within the borderline margin of ${formattedThreshold}`
      );
    } else if (outcome === "fail") {
      failedChecks.push(
        `${h.metricField} = ${formattedVal} did not satisfy engineering heuristic ${formattedThreshold}`
      );
    }
  }

  const observedMeasurement = measurementParts.join("; ");
  const heuristicApplied = `Engineering heuristic: ${heuristicLabels.join(" AND ")}`;

  if (borderlineChecks.length > 0) {
    return buildCannotAssess(
      `Measurement fell within the borderline uncertainty margin: ${borderlineChecks.join("; ")}.`,
      observedMeasurement
    );
  }

  const notes = uniqueStrings([...relevantUncertainties, spec.alwaysIncludeCaveat]);
  const uncertaintyNote = notes.length > 0 ? notes.join(" ") : null;

  if (failedChecks.length > 0) {
    return {
      key: baseKey,
      repNumber: rep.repNumber,
      ruleId: rule.id,
      ruleName: rule.name,
      category: rule.category,
      sideView: rule.sideView,
      citations,
      pdfStandard: rule.pdfStandard,
      coachingGuidance: rule.coachingGuidance,
      status: "does_not_meet_standard",
      timestampSec: rep.bottomTimeSec,
      frameIndex: rep.bottomFrame,
      observedMeasurement,
      basis: "engineering_heuristic",
      heuristicApplied,
      deterministicReason: `Failed engineering heuristic check on Rep ${rep.repNumber}: ${failedChecks.join("; ")}.`,
      uncertaintyNote,
    };
  }

  return {
    key: baseKey,
    repNumber: rep.repNumber,
    ruleId: rule.id,
    ruleName: rule.name,
    category: rule.category,
    sideView: rule.sideView,
    citations,
    pdfStandard: rule.pdfStandard,
    coachingGuidance: rule.coachingGuidance,
    status: "meets_standard",
    timestampSec: rep.bottomTimeSec,
    frameIndex: rep.bottomFrame,
    observedMeasurement,
    basis: "engineering_heuristic",
    heuristicApplied,
    deterministicReason: `Met all configured engineering heuristic checks on Rep ${rep.repNumber} (${observedMeasurement} vs. ${heuristicLabels.join(" AND ")}).`,
    uncertaintyNote,
  };
}

/**
 * Pure deterministic rule grader: computes every finding status strictly from the loaded
 * skill JSON (`evaluationSpec` + `engineeringHeuristics`) and `VideoMetrics`.
 * Zero hardcoded squat thresholds live in this file.
 */
export function evaluateRules(
  metrics: VideoMetrics,
  skill: SkillDocument
): DeterministicEvaluation {
  const findings: DeterministicFinding[] = [];

  for (const rule of skill.rules) {
    if (rule.sideView === "not_assessable") {
      findings.push(
        makeVideoLevelCannotAssess(
          rule,
          `Not assessable from a side-view camera: ${rule.sideViewReason}`,
          rule.sideViewReason
        )
      );
      continue;
    }

    if (rule.evaluationSpec.scope === "video") {
      if (rule.evaluationSpec.engineeringHeuristics.length === 0) {
        findings.push(
          makeVideoLevelCannotAssess(
            rule,
            `Cannot assess automatically from side-view pose metrics: ${rule.sideViewReason}`,
            rule.sideViewReason
          )
        );
      } else if (metrics.reps.length === 0) {
        findings.push(
          makeVideoLevelCannotAssess(
            rule,
            "No completed squat repetitions were detected in this clip.",
            "No completed squat repetitions were detected."
          )
        );
      } else {
        findings.push(evaluateRuleForRep(rule, metrics.reps[0], metrics));
      }
      continue;
    }

    // Per-rep rules
    if (metrics.reps.length === 0) {
      findings.push(
        makeVideoLevelCannotAssess(
          rule,
          "No completed squat repetitions were detected in this clip.",
          "Ensure a full descent and ascent is captured clearly in frame."
        )
      );
      continue;
    }

    for (const rep of metrics.reps) {
      findings.push(evaluateRuleForRep(rule, rep, metrics));
    }
  }

  const disclosures: string[] = [
    "Video decoding, pose tracking, and barbell tracking ran locally in your browser; only compact numeric rep metrics were sent to /api/analyze.",
    "Standards are strictly grounded in the Low-Bar Back Squat reference manual (Ref pp. 1–35). Where the document states qualitative criteria without numeric cutoffs, Replens applies explicitly labeled engineering heuristics from skills/barbell-squat.json.",
  ];

  if (metrics.manualStepsUsed.includes("manual_seed_plate")) {
    disclosures.push(
      "Manual step disclosed: barbell/plate tracking used a 1-click user plate seed before template tracking across frames."
    );
  }

  return {
    exerciseId: skill.skillId,
    repCount: metrics.reps.length,
    disclosures,
    findings,
  };
}
