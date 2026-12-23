import type {
  EngineeringHeuristic,
  FindingStatus,
  NumericRepMetricField,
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
  heuristicKey?: string;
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

const HUMAN_METRIC_LABELS: Record<NumericRepMetricField, string> = {
  depthDeltaNorm: "squat depth measurement",
  backAngleStartDeg: "starting back-angle measurement",
  backAngleBottomDeg: "bottom back-angle measurement",
  backAngleAscentDeg: "early-ascent back-angle measurement",
  hipAngleBottomDeg: "bottom hip-angle measurement",
  kneeAngleBottomDeg: "bottom knee-angle measurement",
  backAngleAscentDeltaDeg: "early-ascent back-angle change",
  bottomDwellSec: "bottom pause duration",
  barVerticalDisplacementNorm: "vertical bar travel measurement",
  barHorizontalDriftFootRatio: "horizontal bar drift measurement",
  barMidfootOffsetFootRatio: "bar-to-midfoot alignment measurement",
  kneeForwardOfToeFootRatio: "knee-over-toe travel measurement",
  heelLiftNorm: "heel-lift measurement",
  headTiltDeg: "head-tilt measurement",
};

type UncertaintyTopic =
  | "shoulder_bottom"
  | "shoulder_ascent"
  | "upper_scale_collapse"
  | "hip_or_knee_estimated"
  | "bottom_dropout"
  | "ankle_estimated"
  | "depth_borderline"
  | "depth_missing"
  | "foot_anchor"
  | "foot_estimated"
  | "feet_unavailable"
  | "bar_tracking"
  | "heel_collapse"
  | "heel_start"
  | "head_tilt"
  | "other";

function classifyUncertaintyTopic(note: string): UncertaintyTopic {
  const lower = note.toLowerCase();
  if (lower.includes("shoulder landmark at bottom")) return "shoulder_bottom";
  if (lower.includes("shoulder landmark was estimated at rep start") || lower.includes("early ascent")) {
    return "shoulder_ascent";
  }
  if (lower.includes("lower-body scale collapse") || lower.includes("heel lift omitted")) {
    return "heel_collapse";
  }
  if (lower.includes("rep-start heel")) return "heel_start";
  if (lower.includes("anatomical scale collapse")) return "upper_scale_collapse";
  if (lower.includes("depth is near parallel") || lower.includes("(borderline)")) {
    return "depth_borderline";
  }
  if (lower.includes("hip or knee landmark missing")) return "depth_missing";
  if (lower.includes("hip or knee landmark at bottom")) return "hip_or_knee_estimated";
  if (lower.includes("pose dropped out during deeper bar travel")) return "bottom_dropout";
  if (lower.includes("ankle landmark at bottom")) return "ankle_estimated";
  if (lower.includes("bottom foot landmarks collapsed") || lower.includes("anchored midfoot")) {
    return "foot_anchor";
  }
  if (lower.includes("heel or toe landmark at bottom")) return "foot_estimated";
  if (lower.includes("feet/shoe landmarks unavailable")) return "feet_unavailable";
  if (lower.includes("barbell tracking") || lower.includes("barbell plate tracking")) {
    return "bar_tracking";
  }
  if (
    lower.includes("ear or nose") ||
    lower.includes("ear-to-nose") ||
    lower.includes("head tilt omitted")
  ) {
    return "head_tilt";
  }
  return "other";
}

function getAllowedTopicsForRule(rule: SkillRule, rep: RepMetrics): Set<UncertaintyTopic> {
  const topics = new Set<UncertaintyTopic>();
  const req = new Set(rule.evaluationSpec.requiredLandmarks);

  // Explicit topic scoping per landmark/metric so unrelated uncertainties never bleed across cards
  if (rule.evaluationSpec.requiresBarTrack) {
    topics.add("bar_tracking");
    topics.add("feet_unavailable");
  }
  if (rule.id === "bar-over-midfoot") {
    topics.add("foot_anchor");
    topics.add("foot_estimated");
  }
  if (req.has("shoulder")) {
    topics.add("shoulder_bottom");
    topics.add("shoulder_ascent");
  }
  if (req.has("hip") || req.has("knee")) {
    topics.add("hip_or_knee_estimated");
    const hipOrKneeEstimated =
      (req.has("hip") && rep.bottomLandmarkStatuses.hip !== "observed") ||
      (req.has("knee") && rep.bottomLandmarkStatuses.knee !== "observed");
    if (hipOrKneeEstimated) {
      topics.add("upper_scale_collapse");
      topics.add("bottom_dropout");
    }
  }
  if (rule.evaluationSpec.rejectBorderlineDepth) {
    topics.add("depth_borderline");
    topics.add("depth_missing");
    topics.add("upper_scale_collapse");
    topics.add("bottom_dropout");
  }
  if (rule.id === "foot-balance-heels-flat") {
    topics.add("heel_collapse");
    topics.add("heel_start");
    topics.add("foot_anchor");
    topics.add("foot_estimated");
  }
  if (rule.id === "knee-forward-travel") {
    topics.add("foot_anchor");
    topics.add("foot_estimated");
  }
  if (req.has("ear") || req.has("nose")) {
    topics.add("head_tilt");
  }
  if (req.has("ankle")) {
    topics.add("ankle_estimated");
  }

  return topics;
}

function collectRelevantUncertainties(rep: RepMetrics, rule: SkillRule): string[] {
  const allowed = getAllowedTopicsForRule(rule, rep);
  return rep.uncertainties.filter((note) => {
    const topic = classifyUncertaintyTopic(note);
    return allowed.has(topic);
  });
}

function formatNumber(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 10) return n.toFixed(1);
  return Number(n.toFixed(2)).toString();
}

function compactUnit(unit: string): string {
  return unit
    .replace(" total horizontal range", "")
    .replace(" from midfoot (+ forward, - behind)", " from midfoot")
    .replace(" (+ = hip below knee)", "")
    .replace(" upward heel rise", "")
    .trim();
}

function formatHeuristicThreshold(h: EngineeringHeuristic): string {
  const u = compactUnit(h.unit);
  if (h.operator === "between" && Array.isArray(h.value)) {
    return `${h.value[0]}–${h.value[1]} ${u}`;
  }
  const v = Array.isArray(h.value) ? h.value[0] : h.value;
  switch (h.operator) {
    case "gt":
      return `> ${v} ${u}`;
    case "gte":
      return `≥ ${v} ${u}`;
    case "lt":
      return `< ${v} ${u}`;
    case "lte":
      return `≤ ${v} ${u}`;
    case "abs_lte":
      return `|offset| ≤ ${v} ${u}`;
    default:
      return `${v} ${u}`;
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
  const heuristicPlainLabels: string[] = [];
  const heuristicKeys: string[] = [];
  const failedChecks: string[] = [];
  const borderlineChecks: string[] = [];

  for (const h of spec.engineeringHeuristics) {
    const rawVal = rep[h.metricField];
    const humanLabel = HUMAN_METRIC_LABELS[h.metricField] ?? h.metricField;
    if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) {
      return buildCannotAssess(
        `Required ${humanLabel} was unavailable for Rep ${rep.repNumber}.`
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
    const formattedVal = `${signedPrefix}${formatNumber(rawVal)} ${compactUnit(h.unit)}`;
    measurementParts.push(formattedVal);
    heuristicPlainLabels.push(formattedThreshold);
    heuristicKeys.push(h.key);

    const outcome = evaluateSingleHeuristic(rawVal, h);
    if (outcome === "borderline") {
      borderlineChecks.push(
        `${humanLabel} (${formattedVal}) is within the borderline margin of ${formattedThreshold}`
      );
    } else if (outcome === "fail") {
      failedChecks.push(
        `${humanLabel} (${formattedVal}) exceeded heuristic limit ${formattedThreshold}`
      );
    }
  }

  const observedMeasurement = measurementParts.join("; ");
  const heuristicApplied = `Heuristic limit: ${heuristicPlainLabels.join(" and ")}`;
  const heuristicKey = heuristicKeys.join(", ");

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
      heuristicKey,
      deterministicReason: `Did not meet configured heuristic on Rep ${rep.repNumber}: ${failedChecks.join("; ")}.`,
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
    heuristicKey,
    deterministicReason: `Met configured heuristic on Rep ${rep.repNumber} (${observedMeasurement}; ${heuristicApplied}).`,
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
