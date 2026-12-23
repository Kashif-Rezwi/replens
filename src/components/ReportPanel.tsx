"use client";

import { useMemo, useState } from "react";
import type {
  AnalyzeTelemetry,
  AssessmentReport,
  Finding,
  FindingStatus,
  RuleEditDiff,
} from "@/lib/types";

interface ReportPanelProps {
  report: AssessmentReport | null;
  telemetry: AnalyzeTelemetry | null;
  isAnalyzing: boolean;
  error: string | null;
  lastDiff: RuleEditDiff | null;
  rerunNotice: string | null;
  skillOverrideActive: boolean;
  onSeekToTimestamp: (timeSec: number) => void;
  onRerunFromDisk: () => void;
  onApplySkillOverride: (overrideJson: string) => void;
  onClearSkillOverride: () => void;
}

function statusMeta(status: FindingStatus): {
  label: string;
  pillClass: string;
  borderClass: string;
} {
  switch (status) {
    case "meets_standard":
      return {
        label: "Meets standard",
        pillClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
        borderClass: "border-emerald-500/20",
      };
    case "does_not_meet_standard":
      return {
        label: "Does not meet standard",
        pillClass: "border-rose-500/40 bg-rose-500/15 text-rose-300",
        borderClass: "border-rose-500/30",
      };
    case "cannot_assess":
      return {
        label: "Cannot assess",
        pillClass: "border-amber-500/35 bg-amber-500/10 text-amber-300",
        borderClass: "border-zinc-800",
      };
  }
}

function statusSortRank(status: FindingStatus): number {
  if (status === "does_not_meet_standard") return 0;
  if (status === "meets_standard") return 1;
  return 2;
}

function FindingCard({
  finding,
  onSeekToTimestamp,
}: {
  finding: Finding;
  onSeekToTimestamp: (timeSec: number) => void;
}) {
  const [quoteOpen, setQuoteOpen] = useState(false);
  const meta = statusMeta(finding.status);

  return (
    <article className={`rounded-xl border bg-zinc-900/60 p-4 space-y-3 ${meta.borderClass}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            {finding.repNumber > 0 && (
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                Rep {finding.repNumber}
              </span>
            )}
            <h4 className="text-sm font-semibold text-zinc-100">{finding.ruleName}</h4>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {finding.citations.slice(0, 3).map((cite) => (
              <span
                key={cite}
                className="rounded border border-zinc-800 bg-zinc-950/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
              >
                {cite}
              </span>
            ))}
            {finding.citations.length > 3 && (
              <span className="font-mono text-[10px] text-zinc-500">
                +{finding.citations.length - 3} more
              </span>
            )}
            <button
              type="button"
              onClick={() => setQuoteOpen((v) => !v)}
              className="text-[11px] text-sky-400 underline-offset-2 hover:underline"
            >
              {quoteOpen ? "Hide standard quote" : "View standard quote"}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {finding.timestampSec !== null && (
            <button
              type="button"
              onClick={() => onSeekToTimestamp(finding.timestampSec!)}
              className="rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 font-mono text-[11px] text-sky-300 transition hover:bg-sky-500/20"
            >
              Jump to {finding.timestampSec.toFixed(2)}s
              {finding.frameIndex !== null ? ` · #${finding.frameIndex}` : ""}
            </button>
          )}
          <span
            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${meta.pillClass}`}
          >
            {meta.label}
          </span>
        </div>
      </div>

      {quoteOpen && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-3 text-xs leading-relaxed text-zinc-300 space-y-1.5">
          <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
            Reference Standard ({finding.citations.join(" · ")})
          </div>
          <p className="italic text-zinc-200">{finding.pdfStandard}</p>
        </div>
      )}

      {finding.observedMeasurement && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-3 py-2 text-xs">
          <span className="text-zinc-400">Observed:</span>
          <span className="font-mono text-zinc-100">{finding.observedMeasurement}</span>
          {finding.basis === "engineering_heuristic" && (
            <span
              title={finding.heuristicApplied}
              className="rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300"
            >
              Engineering heuristic
            </span>
          )}
          {finding.heuristicApplied && (
            <span className="w-full font-mono text-[11px] text-zinc-500">
              {finding.heuristicApplied}
            </span>
          )}
        </div>
      )}

      <p className="text-sm leading-relaxed text-zinc-200">{finding.explanation}</p>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2.5 text-xs leading-relaxed text-zinc-300">
        <span className="font-medium text-zinc-100">Coaching cue: </span>
        {finding.actionableFeedback}
      </div>

      {finding.uncertaintyNote && (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs leading-relaxed text-amber-200/90">
          <span className="font-medium text-amber-200">Uncertainty: </span>
          {finding.uncertaintyNote}
        </div>
      )}
    </article>
  );
}

export function ReportPanel({
  report,
  telemetry,
  isAnalyzing,
  error,
  lastDiff,
  rerunNotice,
  skillOverrideActive,
  onSeekToTimestamp,
  onRerunFromDisk,
  onApplySkillOverride,
  onClearSkillOverride,
}: ReportPanelProps) {
  const [selectedRep, setSelectedRep] = useState<number | "all">(1);
  const [blindSpotsOpen, setBlindSpotsOpen] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideText, setOverrideText] = useState("");
  const [overrideLoading, setOverrideLoading] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);

  const perRepFindings = useMemo(
    () => (report ? report.findings.filter((f) => f.repNumber > 0) : []),
    [report]
  );

  const nonAssessableVideoFindings = useMemo(
    () => (report ? report.findings.filter((f) => f.repNumber === 0) : []),
    [report]
  );

  const repNumbers = useMemo(() => {
    const nums = Array.from(new Set(perRepFindings.map((f) => f.repNumber))).sort((a, b) => a - b);
    return nums;
  }, [perRepFindings]);

  const activeRepFilter: number | "all" =
    selectedRep === "all" || repNumbers.includes(selectedRep)
      ? selectedRep
      : (repNumbers[0] ?? "all");

  const visiblePerRepFindings = useMemo(() => {
    const filtered =
      activeRepFilter === "all"
        ? perRepFindings
        : perRepFindings.filter((f) => f.repNumber === activeRepFilter);
    return [...filtered].sort((a, b) => {
      if (a.repNumber !== b.repNumber) return a.repNumber - b.repNumber;
      return statusSortRank(a.status) - statusSortRank(b.status);
    });
  }, [perRepFindings, activeRepFilter]);

  const counts = useMemo(() => {
    const all = report?.findings ?? [];
    return {
      meets: all.filter((f) => f.status === "meets_standard").length,
      doesNotMeet: all.filter((f) => f.status === "does_not_meet_standard").length,
      cannotAssess: all.filter((f) => f.status === "cannot_assess").length,
    };
  }, [report]);

  const handleOpenOverride = async () => {
    const nextOpen = !overrideOpen;
    setOverrideOpen(nextOpen);
    setOverrideError(null);
    if (nextOpen && !overrideText) {
      setOverrideLoading(true);
      try {
        const res = await fetch("/api/skill", { cache: "no-store" });
        const data = (await res.json()) as { skill?: unknown; message?: string };
        if (!res.ok || !data.skill) {
          throw new Error(data.message ?? "Could not load skills/barbell-squat.json");
        }
        setOverrideText(JSON.stringify(data.skill, null, 2));
      } catch (err) {
        setOverrideError(err instanceof Error ? err.message : "Failed to fetch live skill JSON.");
      } finally {
        setOverrideLoading(false);
      }
    }
  };

  const handleSubmitOverride = () => {
    setOverrideError(null);
    try {
      JSON.parse(overrideText);
    } catch (err) {
      setOverrideError(
        `Invalid JSON syntax: ${err instanceof Error ? err.message : "check commas/brackets"}`
      );
      return;
    }
    onApplySkillOverride(overrideText);
  };

  return (
    <section className="space-y-4">
      {/* Header & live rule-edit controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">Document-Grounded Form Assessment</h2>
          <p className="text-xs text-zinc-400">
            Driven live by{" "}
            <code className="rounded bg-zinc-900 px-1 py-0.5 text-zinc-300">
              skills/barbell-squat.json
            </code>
            {telemetry && (
              <>
                {" "}
                · hash{" "}
                <span className="font-mono text-zinc-200">{telemetry.skillVersionHash}</span>
                {telemetry.skillSource === "session_override" ? " (session override)" : " (disk)"}
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isAnalyzing}
            onClick={onRerunFromDisk}
            className="rounded-md border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isAnalyzing ? "Re-running…" : "Re-run Assessment (Cached Metrics)"}
          </button>
          <button
            type="button"
            onClick={handleOpenOverride}
            className={`rounded-md border px-2.5 py-1.5 text-xs transition ${
              skillOverrideActive || overrideOpen
                ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-500"
            }`}
          >
            {overrideOpen ? "Close Rule Editor" : "Session Rule Override"}
          </button>
        </div>
      </div>

      {/* Optional in-browser Session Rule Override drawer (handy for read-only hosts) */}
      {overrideOpen && (
        <div className="rounded-xl border border-sky-500/30 bg-zinc-900/80 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-sky-200">
                Session Rule Override (skills/barbell-squat.json)
              </h3>
              <p className="text-[11px] text-zinc-400">
                Edit a heuristic threshold or{" "}
                <code className="text-zinc-300">sideView</code> flag here for read-only hosts, or
                edit <code className="text-zinc-300">skills/barbell-squat.json</code> directly on
                disk and click <strong className="text-zinc-200">Re-run Assessment</strong>.
              </p>
            </div>
            {skillOverrideActive && (
              <button
                type="button"
                onClick={onClearSkillOverride}
                className="rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:border-zinc-500"
              >
                Reset to disk file
              </button>
            )}
          </div>

          {overrideLoading ? (
            <p className="text-xs text-zinc-400">Loading current skill JSON…</p>
          ) : (
            <textarea
              value={overrideText}
              onChange={(e) => setOverrideText(e.target.value)}
              rows={12}
              spellCheck={false}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-200 focus:border-sky-500 focus:outline-none"
            />
          )}

          {overrideError && (
            <p className="text-xs text-rose-300">{overrideError}</p>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={isAnalyzing || overrideLoading || !overrideText}
              onClick={handleSubmitOverride}
              className="rounded-md border border-sky-500/50 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
            >
              Apply Override &amp; Re-run
            </button>
          </div>
        </div>
      )}

      {/* Before / After Live Rule-Edit Diff Banner */}
      {lastDiff && lastDiff.changedFindings.length > 0 && (
        <div className="rounded-xl border border-sky-500/40 bg-sky-500/10 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-sky-200">
              Live Rule-Edit Diff ({lastDiff.changedFindings.length}{" "}
              {lastDiff.changedFindings.length === 1 ? "status change" : "status changes"})
            </h3>
            <span className="font-mono text-[11px] text-sky-300">
              {lastDiff.previousSkillHash} → {lastDiff.currentSkillHash}
            </span>
          </div>
          <div className="space-y-1.5">
            {lastDiff.changedFindings.map((ch) => (
              <div
                key={`${ch.repNumber}:${ch.ruleId}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/25 bg-zinc-950/60 px-3 py-2 text-xs"
              >
                <span className="font-medium text-zinc-100">
                  {ch.repNumber > 0 ? `Rep ${ch.repNumber} · ` : ""}
                  {ch.ruleName}
                </span>
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <span
                    className={`rounded-full border px-2 py-0.5 ${statusMeta(ch.beforeStatus).pillClass}`}
                  >
                    {statusMeta(ch.beforeStatus).label}
                  </span>
                  <span className="text-zinc-400">→</span>
                  <span
                    className={`rounded-full border px-2 py-0.5 ${statusMeta(ch.afterStatus).pillClass}`}
                  >
                    {statusMeta(ch.afterStatus).label}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {rerunNotice && (!lastDiff || lastDiff.changedFindings.length === 0) && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-300">
          {rerunNotice}
        </div>
      )}

      {/* Loading state */}
      {isAnalyzing && !report && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 text-center space-y-2">
          <div className="text-sm font-medium text-zinc-100">
            Evaluating reps against skills/barbell-squat.json…
          </div>
          <p className="text-xs text-zinc-400">
            Computing deterministic rule statuses first, then synthesizing PDF-cited coaching notes.
          </p>
        </div>
      )}

      {/* Error state */}
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-rose-200">Assessment unavailable</h3>
            <button
              type="button"
              onClick={onRerunFromDisk}
              className="rounded border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 text-xs text-rose-100 hover:bg-rose-500/30"
            >
              Retry Analysis
            </button>
          </div>
          <p className="text-xs leading-relaxed text-rose-200/90">{error}</p>
          <p className="text-[11px] text-zinc-400">
            Local pose tracking, barbell overlays, and raw VideoMetrics above remain fully
            inspectable.
          </p>
        </div>
      )}

      {/* Report content */}
      {report && (
        <div className="space-y-6">
          {/* Overall Summary */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-zinc-100">Overall Summary</h3>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 font-medium text-emerald-300">
                  {counts.meets} Meets standard
                </span>
                <span className="rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 font-medium text-rose-300">
                  {counts.doesNotMeet} Does not meet
                </span>
                <span className="rounded-full border border-amber-500/35 bg-amber-500/10 px-2.5 py-0.5 font-medium text-amber-300">
                  {counts.cannotAssess} Cannot assess
                </span>
              </div>
            </div>

            <p className="text-sm leading-relaxed text-zinc-200">{report.overallSummary}</p>

            {report.keyTakeaways.length > 0 && (
              <ul className="space-y-1.5 text-xs text-zinc-300 list-disc pl-5">
                {report.keyTakeaways.map((takeaway, idx) => (
                  <li key={idx} className="leading-relaxed">
                    {takeaway}
                  </li>
                ))}
              </ul>
            )}

            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 text-xs leading-relaxed text-zinc-400 space-y-1.5">
              <p>
                <strong className="text-zinc-200">When information is insufficient:</strong>{" "}
                Replens marks a check <span className="text-amber-300">Cannot assess</span> rather
                than guessing whenever the side camera angle hides frontal-plane alignment, a weight
                plate blocks a joint, bottom-frame landmarks become uncertain, or the reference
                manual states a qualitative standard without a measurable video cutoff.
              </p>
              {report.disclosures.map((d, i) => (
                <p key={i} className="text-[11px] text-zinc-500">
                  • {d}
                </p>
              ))}
            </div>
          </div>

          {/* Per-Rep Findings */}
          {repNumbers.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-semibold text-zinc-100">Per-Rep Findings</h3>
                <div className="flex flex-wrap items-center gap-1.5">
                  {repNumbers.map((num) => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => setSelectedRep(num)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                        activeRepFilter === num
                          ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                          : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
                      }`}
                    >
                      Rep {num}
                    </button>
                  ))}
                  {repNumbers.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setSelectedRep("all")}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                        activeRepFilter === "all"
                          ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                          : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
                      }`}
                    >
                      All Reps ({repNumbers.length})
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-3">
                {visiblePerRepFindings.map((finding) => (
                  <FindingCard
                    key={`${finding.repNumber}:${finding.ruleId}`}
                    finding={finding}
                    onSeekToTimestamp={onSeekToTimestamp}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Collapsible Not Assessable From Side View section */}
          {nonAssessableVideoFindings.length > 0 && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 overflow-hidden">
              <button
                type="button"
                onClick={() => setBlindSpotsOpen((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-3 text-left transition hover:bg-zinc-900/80"
              >
                <div>
                  <span className="text-sm font-medium text-zinc-200">
                    Not Assessable From Side View ({nonAssessableVideoFindings.length} rules)
                  </span>
                  <p className="text-xs text-zinc-500">
                    Frontal-plane, plate-occluded, or non-tracked reference criteria transparently
                    marked Cannot assess.
                  </p>
                </div>
                <span className="font-mono text-xs text-zinc-400">
                  {blindSpotsOpen ? "▼ Hide" : "▶ Show"}
                </span>
              </button>

              {blindSpotsOpen && (
                <div className="space-y-3 border-t border-zinc-800 p-4">
                  {nonAssessableVideoFindings.map((finding) => (
                    <FindingCard
                      key={`0:${finding.ruleId}`}
                      finding={finding}
                      onSeekToTimestamp={onSeekToTimestamp}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
