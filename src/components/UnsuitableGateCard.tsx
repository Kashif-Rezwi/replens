"use client";

import type { GatekeeperResult } from "@/lib/types";

interface UnsuitableGateCardProps {
  gatekeeper: GatekeeperResult;
  exerciseLabel: string;
  inspectUnsuitable: boolean;
  canRunOverrideReport: boolean;
  onToggleInspect: () => void;
  onRunOverrideReport: () => void;
}

export function UnsuitableGateCard({
  gatekeeper,
  exerciseLabel,
  inspectUnsuitable,
  canRunOverrideReport,
  onToggleInspect,
  onRunOverrideReport,
}: UnsuitableGateCardProps) {
  return (
    <section
      role="alert"
      className="rounded-xl border border-rose-500/40 bg-rose-950/25 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <span className="inline-block rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-200">
            Not suitable for {exerciseLabel} grading
          </span>
          <h2 className="text-base font-semibold text-zinc-100">
            We skipped automated form grading so we don&apos;t guess on this video
          </h2>
        </div>
        <span className="font-mono text-[11px] text-zinc-400">
          View: {gatekeeper.cameraView} · Reps detected: {gatekeeper.signals.repCount}
        </span>
      </div>

      <div className="space-y-1.5 text-sm text-rose-100/90">
        <p className="text-xs font-medium uppercase tracking-wider text-rose-300/80">
          Why this clip was flagged
        </p>
        <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed">
          {gatekeeper.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      </div>

      {gatekeeper.guidance.length > 0 && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3.5 space-y-1.5 text-xs text-zinc-300">
          <p className="font-medium text-zinc-100">What to adjust when re-recording</p>
          <ul className="list-disc space-y-1 pl-4">
            {gatekeeper.guidance.map((g, i) => (
              <li key={i}>{g}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          onClick={onToggleInspect}
          className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-500"
        >
          {inspectUnsuitable ? "Hide raw tracking overlay" : "Inspect tracking anyway"}
        </button>
        {inspectUnsuitable && canRunOverrideReport && (
          <button
            type="button"
            onClick={onRunOverrideReport}
            className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-400 transition hover:border-zinc-600 hover:text-zinc-200"
          >
            Run rule report anyway
          </button>
        )}
      </div>
    </section>
  );
}
