/**
 * Canonical data contracts for Replens.
 * Field names match docs/architecture.md#data-contracts verbatim.
 */

export type PointStatus = "observed" | "estimated" | "missing";

export interface LandmarkPoint {
  x: number; // normalized [0, 1] in displayed frame space
  y: number; // normalized [0, 1] in displayed frame space
  visibility: number; // raw MediaPipe visibility [0, 1]
  status: PointStatus; // downgraded to "estimated" if inside tracked plate disc or below threshold
  reason?: string; // e.g. "occluded_by_plate", "low_visibility", "out_of_frame", "anatomical_scale_collapse"
}

export interface BarTrackPoint {
  x: number;
  y: number;
  radiusNorm?: number; // estimated outer plate disc radius (normalized to frame width) for occlusion masking
  confidence: number; // [0, 1]
  status: PointStatus; // never "observed" from a shoulder proxy
  source: "auto_plate" | "manual_seed_plate" | "unavailable";
}

export interface FrameData {
  frameIndex: number;
  mediaTimeSec: number; // actual decoded timestamp from stepped-seek / requestVideoFrameCallback
  facing: "left" | "right" | "unknown";
  landmarks: {
    shoulder: LandmarkPoint;
    hip: LandmarkPoint;
    knee: LandmarkPoint;
    ankle: LandmarkPoint;
    heel: LandmarkPoint;
    footIndex: LandmarkPoint;
    ear: LandmarkPoint;
    nose: LandmarkPoint;
  };
  bar: BarTrackPoint;
}

export interface VideoQualityDiagnostics {
  personCountMode: number; // 0, 1, or >1
  sideViewRatio: number; // fraction of frames matching side-view geometry
  observedCoverage: Record<string, number>; // per-landmark fraction of frames with status === "observed"
  plateOccludedShoulderFraction: number;
  feetVisibleFraction: number;
  framingIssues: string[];
  passesQualityGate: boolean;
}

export interface RepMetrics {
  repNumber: number;
  startFrame: number;
  bottomFrame: number;
  endFrame: number;
  startTimeSec: number;
  bottomTimeSec: number;
  endTimeSec: number;
  // Deterministic measurements (null if required landmarks were missing/occluded)
  depthDeltaNorm: number | null; // unit: × median thigh length; sign: + = hip below knee (below parallel), - = hip above knee, 0 = level
  depthBorderline: boolean; // true when |depthDeltaNorm| <= engineering heuristic band near parallel or bottom scale-collapsed
  backAngleStartDeg: number | null; // unit: degrees [0, 90] vs horizontal floor at rep start (90 = vertical, 0 = horizontal; Ref p. 9 Fig 2-5)
  backAngleBottomDeg: number | null; // unit: degrees [0, 90] vs horizontal floor at bottom (Ref p. 9 Fig 2-5)
  backAngleAscentDeg: number | null; // unit: degrees [0, 90] vs horizontal floor at ~30% ascent recovery
  hipAngleBottomDeg: number | null; // unit: degrees [0, 180] interior angle torso-hip-femur at bottom (Ref p. 9 Fig 2-5)
  kneeAngleBottomDeg: number | null; // unit: degrees [0, 180] interior angle femur-knee-tibia at bottom (Ref p. 9 Fig 2-5)
  backAngleAscentDeltaDeg: number | null; // unit: degrees (ascent - bottom); sign: + = torso rose more vertical, - = torso pitched more horizontal
  bottomDwellSec: number | null; // unit: seconds spent within engineering heuristic bottom depth band
  barVerticalDisplacementNorm: number | null; // unit: fraction of frame height [0, 1]; sign: always >= 0
  barHorizontalDriftFootRatio: number | null; // unit: × median foot length (outlier-filtered max - min X); sign: always >= 0
  barMidfootOffsetFootRatio: number | null; // unit: × median foot length; sign: + = forward of midfoot (toward toes), - = behind midfoot
  kneeForwardOfToeFootRatio: number | null; // unit: × median foot length at bottom; sign: + = knee past toes, - = knee behind toes
  heelLiftNorm: number | null; // unit: × median foot length vs rep start heel Y; sign: + = heel lifted upward, - = heel lower than start
  headTiltDeg: number | null; // unit: degrees ear->nose vs horizontal (null unless ear & nose observed and forwardDx > 0); sign: + = looking up, - = chin down
  bottomLandmarkStatuses: Record<string, PointStatus>;
  barTrackStatus: PointStatus;
  uncertainties: string[];
}

export interface VideoMetrics {
  videoId: string;
  durationSec: number;
  width: number;
  height: number;
  fpsEstimate: number;
  frameCount: number;
  manualStepsUsed: string[]; // e.g. ["manual_seed_plate"] — always disclosed
  quality: VideoQualityDiagnostics;
  reps: RepMetrics[];
}

export interface DetectMotionSignals {
  frontalViewRatio: number; // [0, 1] fraction of frames whose shoulder/hip spread indicates front/rear camera view
  hipVerticalRomThighRatio: number; // max vertical hip displacement normalized to standing thigh length
  headCroppedFraction: number; // [0, 1] fraction of frames where nose/ear are out of frame or near top edge
  feetCroppedFraction: number; // [0, 1] fraction of frames where heel/footIndex are missing or out of frame
}

export interface GatekeeperResult {
  exercise: string; // e.g. "barbell-squat" | "deadlift" | "other" | "none"
  supported: boolean;
  cameraView: "side" | "front" | "rear" | "oblique" | "unclear";
  suitability: "suitable" | "suitable_with_warnings" | "unsuitable";
  reasons: string[];
  warnings: string[];
  guidance: string[];
  signals: {
    personCountMode: number;
    sideViewRatio: number;
    frontalViewRatio: number;
    feetVisibleFraction: number;
    repCount: number;
    hipVerticalRomThighRatio: number;
    plateOccludedShoulderFraction: number;
    fpsEstimate: number;
  };
}

export type NumericRepMetricField =
  | "depthDeltaNorm"
  | "backAngleStartDeg"
  | "backAngleBottomDeg"
  | "backAngleAscentDeg"
  | "hipAngleBottomDeg"
  | "kneeAngleBottomDeg"
  | "backAngleAscentDeltaDeg"
  | "bottomDwellSec"
  | "barVerticalDisplacementNorm"
  | "barHorizontalDriftFootRatio"
  | "barMidfootOffsetFootRatio"
  | "kneeForwardOfToeFootRatio"
  | "heelLiftNorm"
  | "headTiltDeg";

export interface SkillCitation {
  refPage: number; // 1..35 (Combined PDF page - 3)
  section: string; // exact named heading from Ref pp. 1-35
  figure?: string; // e.g. "Figure 2-1"
}

export interface EngineeringHeuristic {
  key: string;
  metricField: NumericRepMetricField;
  operator: "gt" | "gte" | "lt" | "lte" | "between" | "abs_lte";
  value: number | [number, number];
  unit: string;
  label: "engineering_heuristic"; // mandatory explicit label; never presented as a PDF rule
  rationale: string;
  borderlineMargin?: number; // optional extra margin -> cannot_assess
}

export type UncertaintyTopic =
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

export interface RuleEvaluationSpec {
  scope: "per_rep" | "video";
  requiredLandmarks: Array<keyof FrameData["landmarks"]>;
  requiresBarTrack?: boolean;
  requiresFeetVisible?: boolean;
  rejectBorderlineDepth?: boolean;
  alwaysIncludeCaveat?: string;
  uncertaintyTopics?: UncertaintyTopic[]; // optional declarative override for future exercise skills
  engineeringHeuristics: EngineeringHeuristic[]; // empty => cannot_assess
}

export interface SkillRule {
  id: string;
  name: string;
  category: string;
  citations: SkillCitation[];
  pdfStandard: string; // verbatim or tightly faithful statement from Ref PDF
  sideView: "assessable" | "conditional" | "not_assessable";
  conditions: string[]; // required when sideView === "conditional"
  sideViewReason: string;
  evaluationSpec: RuleEvaluationSpec;
  coachingGuidance: string; // strictly grounded in PDF text
}

export interface ExcludedNonFormItem {
  item: string;
  refPages: number[];
  reason: string;
}

export interface SkillDocument {
  skillId: string;
  exercise: string;
  version: string;
  sourceDocument: string;
  pageMappingNote: string;
  excludedNonFormItems: ExcludedNonFormItem[];
  rules: SkillRule[];
}

export type FindingStatus = "meets_standard" | "does_not_meet_standard" | "cannot_assess";

export interface Finding {
  repNumber: number; // 0 for video-level / non-assessable rules, 1..N for per-rep rules
  ruleId: string;
  ruleName: string;
  category: string;
  sideView: SkillRule["sideView"];
  citations: string[]; // formatted "Ref p. X · Section[ · Figure 2-Y]"
  pdfStandard: string;
  status: FindingStatus; // computed deterministically by evaluateRules.ts
  timestampSec: number | null;
  frameIndex: number | null;
  observedMeasurement: string | null; // human-readable observed value + units, or null
  basis: "pdf_rule" | "engineering_heuristic" | "insufficient_evidence";
  heuristicApplied?: string; // clean plain-English heuristic limit whenever basis === "engineering_heuristic"
  heuristicKey?: string; // raw snake_case skill heuristic key (for Technical Details / auditability)
  explanation: string; // LLM-synthesized at temp=0 from deterministic verdict + citation
  actionableFeedback: string; // PDF-grounded coaching cue
  uncertaintyNote: string | null; // explicit caveat (e.g., plate occlusion, borderline parallel)
}

export interface AssessmentReport {
  exerciseId: string;
  skillHash: string; // SHA-256 prefix of loaded skill JSON for auditability & live-edit diffs
  overallSummary: string;
  keyTakeaways: string[];
  repCount: number;
  disclosures: string[]; // e.g., local processing, manual bar seed, engineering heuristics used
  findings: Finding[];
}

export interface AnalyzeTelemetry {
  skillVersionHash: string;
  skillSource: "disk" | "session_override";
  modelUsed: string;
  thinkingConfigUsed: string;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
  loadSkillMs?: number;
  evaluateRulesMs?: number;
  latencyMs: number;
  llmSynthesizedCount: number;
  deterministicOnlyCount: number;
  rawPromptPreview: string;
  rawModelOutput: string;
}

export interface AnalyzeApiResponse {
  report: AssessmentReport;
  telemetry: AnalyzeTelemetry;
  skill: {
    skillId: string;
    exercise: string;
    version: string;
    skillVersionHash: string;
    rulesCount: number;
  };
}

export interface RuleEditDiff {
  previousSkillHash: string;
  currentSkillHash: string;
  changedFindings: Array<{
    repNumber: number;
    ruleId: string;
    ruleName: string;
    beforeStatus: FindingStatus;
    afterStatus: FindingStatus;
    beforeExplanation: string;
    afterExplanation: string;
  }>;
}
