"use client";

import { useState } from "react";
import type { AnalyzeTelemetry, FrameData, PointStatus, VideoMetrics } from "@/lib/types";
import type { BarTrackingResult } from "@/lib/vision/barTracker";

const LABELED_JOINTS: Array<{ key: keyof FrameData["landmarks"]; label: string }> = [
  { key: "shoulder", label: "Shoulder" },
  { key: "hip", label: "Hip" },
  { key: "knee", label: "Knee" },
  { key: "ankle", label: "Ankle" },
];

function statusBadgeClass(status: PointStatus): string {
  switch (status) {
    case "observed":
      return "bg-emerald-500/20 text-emerald-300 border-emerald-500/40";
    case "estimated":
      return "bg-amber-500/20 text-amber-300 border-amber-500/40";
    case "missing":
      return "bg-zinc-800 text-zinc-400 border-zinc-700";
  }
}

export interface HeuristicKeySummary {
  ruleId: string;
  heuristicKey: string;
  heuristicApplied: string;
}

interface TechnicalDetailsDrawerProps {
  fileName: string;
  width: number;
  height: number;
  durationSec: number;
  fpsEstimate: number;
  timingMethod: "stepped_seek";
  activeFrame: FrameData | null;
  frames: FrameData[];
  barTracking: BarTrackingResult;
  metrics: VideoMetrics;
  metricsJson: string;
  analyzeTelemetry?: AnalyzeTelemetry | null;
  heuristicKeysSummary?: HeuristicKeySummary[];
}

export function TechnicalDetailsDrawer({
  fileName,
  width,
  height,
  durationSec,
  fpsEstimate,
  timingMethod,
  activeFrame,
  frames,
  barTracking,
  metrics,
  metricsJson,
  analyzeTelemetry,
  heuristicKeysSummary,
}: TechnicalDetailsDrawerProps) {
  const [techOpen, setTechOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const isPortrait = height > width;
  const repLabel = metrics.reps.length === 1 ? "1 rep" : `${metrics.reps.length} reps`;

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(metricsJson);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([metricsJson], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `replens-metrics-${fileName.replace(/\.[^.]+$/, "")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadPerFrameJson = () => {
    const payload = JSON.stringify(
      { fileName, width, height, durationSec, fpsEstimate, timingMethod, barTracking, metrics, frames },
      null,
      2
    );
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `replens-frames-${fileName.replace(/\.[^.]+$/, "")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/40">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
        <button
          type="button"
          onClick={() => setTechOpen((v) => !v)}
          className="text-xs font-medium text-zinc-200 hover:text-white"
        >
          {techOpen ? "▾" : "▸"} Technical Details &amp; Raw Metrics ({repLabel} · {frames.length}{" "}
          frames @ ~{fpsEstimate} fps)
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopyJson}
            className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:border-zinc-500"
          >
            {copied ? "Copied!" : "Copy JSON"}
          </button>
          <button
            type="button"
            onClick={handleDownloadJson}
            className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:border-zinc-500"
          >
            Download JSON
          </button>
          <button
            type="button"
            onClick={handleDownloadPerFrameJson}
            className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:border-zinc-500"
          >
            Export Per-Frame JSON
          </button>
        </div>
      </div>

      {techOpen && (
        <div className="space-y-3 border-t border-zinc-800 p-3 text-xs">
          {/* Live frame diagnostics */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-400">
            <span>
              Frame <span className="font-mono text-zinc-100">#{activeFrame?.frameIndex ?? "—"}</span>{" "}
              · Timestamp{" "}
              <span className="font-mono text-zinc-100">
                {activeFrame ? `${activeFrame.mediaTimeSec.toFixed(3)}s` : "—"}
              </span>{" "}
              · {width}×{height} ({isPortrait ? "Portrait" : "Landscape"})
            </span>
            <span className="font-mono text-[11px] text-zinc-500">
              Sync: {timingMethod} · Facing: {activeFrame?.facing ?? "unknown"}
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            {LABELED_JOINTS.map(({ key, label }) => {
              const pt = activeFrame?.landmarks[key];
              const status: PointStatus = pt?.status ?? "missing";
              const isPlateOccluded = pt?.reason === "occluded_by_plate";
              const isScaleCollapsed = pt?.reason === "anatomical_scale_collapse";
              return (
                <span
                  key={key}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] ${statusBadgeClass(
                    status
                  )}`}
                >
                  <span>{label}:</span>
                  <span>{status}</span>
                  {isPlateOccluded ? (
                    <span className="text-amber-300">(occluded by plate)</span>
                  ) : isScaleCollapsed ? (
                    <span className="text-amber-300">(scale collapse)</span>
                  ) : (
                    pt &&
                    status !== "missing" && (
                      <span className="opacity-70">({Math.round(pt.visibility * 100)}%)</span>
                    )
                  )}
                </span>
              );
            })}
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] ${statusBadgeClass(
                activeFrame?.bar.status ?? "missing"
              )}`}
            >
              <span>Bar:</span>
              <span>{activeFrame?.bar.status ?? "missing"}</span>
              {activeFrame && activeFrame.bar.status !== "missing" && (
                <span className="opacity-70">({Math.round(activeFrame.bar.confidence * 100)}%)</span>
              )}
            </span>
          </div>

          {/* Raw hipPx.y vs kneePx.y verification table at each rep bottom */}
          {metrics.reps.length > 0 && (
            <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2 font-mono text-[11px] text-zinc-400">
              <div className="mb-1 text-zinc-300">
                Bottom-frame pixel depth verification (image Y increases downward; hipY &gt; kneeY =
                below parallel):
              </div>
              {metrics.reps.map((rep) => {
                const bf = frames[rep.bottomFrame];
                const hipY =
                  bf && bf.landmarks.hip.status !== "missing"
                    ? `${Math.round(bf.landmarks.hip.y * height)}px`
                    : "missing";
                const kneeY =
                  bf && bf.landmarks.knee.status !== "missing"
                    ? `${Math.round(bf.landmarks.knee.y * height)}px`
                    : "missing";
                return (
                  <div key={rep.repNumber}>
                    Rep {rep.repNumber} (frame #{rep.bottomFrame} @ {rep.bottomTimeSec.toFixed(3)}s):
                    hipY={hipY}, kneeY={kneeY}, depthDeltaNorm={rep.depthDeltaNorm ?? "null"}
                  </div>
                );
              })}
            </div>
          )}

          {analyzeTelemetry && (
            <div className="space-y-2 rounded border border-zinc-800 bg-zinc-950/60 p-2.5 font-mono text-[11px] text-zinc-400">
              <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-200">
                <span>
                  Skill hash:{" "}
                  <span className="text-sky-300">{analyzeTelemetry.skillVersionHash}</span> (
                  {analyzeTelemetry.skillSource})
                </span>
                <span>
                  Model: <span className="text-emerald-300">{analyzeTelemetry.modelUsed}</span>
                </span>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-400">
                <span>
                  Tokens: {analyzeTelemetry.inputTokens ?? "—"} in /{" "}
                  {analyzeTelemetry.outputTokens ?? "—"} out
                </span>
                <span>
                  Est. cost:{" "}
                  {analyzeTelemetry.estimatedCostUsd !== null
                    ? `$${analyzeTelemetry.estimatedCostUsd.toFixed(5)}`
                    : "—"}
                </span>
                <span>
                  Latency: {analyzeTelemetry.latencyMs} ms
                  {analyzeTelemetry.loadSkillMs !== undefined &&
                    analyzeTelemetry.evaluateRulesMs !== undefined &&
                    ` (skill ${analyzeTelemetry.loadSkillMs} ms · eval ${analyzeTelemetry.evaluateRulesMs} ms)`}
                </span>
                <span>Thinking: {analyzeTelemetry.thinkingConfigUsed}</span>
                <span>
                  Items: {analyzeTelemetry.llmSynthesizedCount} LLM +{" "}
                  {analyzeTelemetry.deterministicOnlyCount} deterministic
                </span>
              </div>
              {heuristicKeysSummary && heuristicKeysSummary.length > 0 && (
                <div className="rounded border border-zinc-800/80 bg-zinc-950/80 p-2 text-[10px] text-zinc-400">
                  <div className="mb-1 text-zinc-300">Active skill heuristic keys:</div>
                  {heuristicKeysSummary.map((h) => (
                    <div key={`${h.ruleId}:${h.heuristicKey}`}>
                      {h.ruleId} → <span className="text-sky-300">{h.heuristicKey}</span> (
                      {h.heuristicApplied})
                    </div>
                  ))}
                </div>
              )}
              <details className="rounded border border-zinc-800/80 bg-zinc-950/80 p-2">
                <summary className="cursor-pointer text-zinc-300">
                  Raw LLM Input Prompt Preview
                </summary>
                <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap text-[10px] text-zinc-400">
                  {analyzeTelemetry.rawPromptPreview}
                </pre>
              </details>
              <details className="rounded border border-zinc-800/80 bg-zinc-950/80 p-2">
                <summary className="cursor-pointer text-zinc-300">
                  Raw LLM Structured JSON Output
                </summary>
                <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap text-[10px] text-zinc-400">
                  {analyzeTelemetry.rawModelOutput}
                </pre>
              </details>
            </div>
          )}

          <pre className="max-h-96 overflow-auto rounded border border-zinc-800 bg-zinc-950/80 p-3 font-mono text-[11px] leading-relaxed text-zinc-300">
            {metricsJson}
          </pre>
        </div>
      )}
    </div>
  );
}
