"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnnotatedPlayer } from "@/components/AnnotatedPlayer";
import { ReportPanel } from "@/components/ReportPanel";
import { VideoUploader } from "@/components/VideoUploader";
import { computeDetectMotionSignals } from "@/lib/eval/detectSuitability";
import type {
  AnalyzeApiResponse,
  AnalyzeTelemetry,
  AssessmentReport,
  GatekeeperResult,
  RuleEditDiff,
  VideoMetrics,
} from "@/lib/types";
import { trackBarbell, type ManualPlateSeed } from "@/lib/vision/barTracker";
import { applyPlateOcclusion } from "@/lib/vision/occlusion";
import {
  trackVideoPose,
  type PoseTrackingProgress,
  type PoseTrackingResult,
} from "@/lib/vision/poseTracker";
import { computeVideoMetrics, flagAnatomicalScaleCollapse } from "@/lib/vision/repSegmenter";

function computeRuleEditDiff(
  previous: AssessmentReport,
  current: AssessmentReport
): RuleEditDiff {
  const prevMap = new Map(
    previous.findings.map((f) => [`${f.repNumber}:${f.ruleId}`, f])
  );
  const changedFindings: RuleEditDiff["changedFindings"] = [];

  for (const nextF of current.findings) {
    const key = `${nextF.repNumber}:${nextF.ruleId}`;
    const prevF = prevMap.get(key);
    if (prevF && prevF.status !== nextF.status) {
      changedFindings.push({
        repNumber: nextF.repNumber,
        ruleId: nextF.ruleId,
        ruleName: nextF.ruleName,
        beforeStatus: prevF.status,
        afterStatus: nextF.status,
        beforeExplanation: prevF.explanation,
        afterExplanation: nextF.explanation,
      });
    }
  }

  return {
    previousSkillHash: previous.skillHash,
    currentSkillHash: current.skillHash,
    changedFindings,
  };
}

export default function HomePage() {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>("");
  const [videoId, setVideoId] = useState<string>("");
  const [progress, setProgress] = useState<PoseTrackingProgress | null>(null);
  const [rawTracking, setRawTracking] = useState<PoseTrackingResult | null>(null);
  const [manualSeed, setManualSeed] = useState<ManualPlateSeed | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  // Slice 4: Privacy-first suitability gatekeeper state
  const [gatekeeper, setGatekeeper] = useState<GatekeeperResult | null>(null);
  const [isCheckingSuitability, setIsCheckingSuitability] = useState(false);
  const [inspectUnsuitable, setInspectUnsuitable] = useState(false);

  // Slice 3: Server-side document-grounded assessment state
  const [report, setReport] = useState<AssessmentReport | null>(null);
  const [telemetry, setTelemetry] = useState<AnalyzeTelemetry | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isManualRerun, setIsManualRerun] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [lastDiff, setLastDiff] = useState<RuleEditDiff | null>(null);
  const [rerunNotice, setRerunNotice] = useState<string | null>(null);
  const [skillOverrideJson, setSkillOverrideJson] = useState<string | undefined>(undefined);
  const [externalSeekRequest, setExternalSeekRequest] = useState<{
    timeSec: number;
    nonce: number;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const detectAbortRef = useRef<AbortController | null>(null);
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const latestReportRef = useRef<AssessmentReport | null>(null);
  const skillOverrideRef = useRef<string | undefined>(undefined);
  const playerSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    latestReportRef.current = report;
  }, [report]);

  useEffect(() => {
    skillOverrideRef.current = skillOverrideJson;
  }, [skillOverrideJson]);

  // Unmount-only cleanup: never abort an active upload when videoUrl state updates
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      detectAbortRef.current?.abort();
      analyzeAbortRef.current?.abort();
      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
        videoUrlRef.current = null;
      }
    };
  }, []);

  const handleVideoValidated = async (file: File, nextUrl: string) => {
    abortRef.current?.abort();
    detectAbortRef.current?.abort();
    analyzeAbortRef.current?.abort();
    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
    }

    const controller = new AbortController();
    abortRef.current = controller;
    videoUrlRef.current = nextUrl;

    setVideoUrl(nextUrl);
    setFileName(file.name);
    setVideoId(`vid-${Date.now()}`);
    setRawTracking(null);
    setManualSeed(undefined);
    setGatekeeper(null);
    setInspectUnsuitable(false);
    setReport(null);
    setTelemetry(null);
    setAnalyzeError(null);
    setLastDiff(null);
    setRerunNotice(null);
    setError(null);
    setProgress({ stage: "loading_video", percent: 5 });
    setIsProcessing(true);

    try {
      const result = await trackVideoPose(nextUrl, setProgress, controller.signal);
      if (controller.signal.aborted) return;
      setRawTracking(result);
    } catch (err) {
      if (controller.signal.aborted) return;
      setProgress(null);
      setError(err instanceof Error ? err.message : "Unexpected error while tracking video.");
    } finally {
      if (abortRef.current === controller) {
        setIsProcessing(false);
      }
    }
  };

  // Deterministic Slice 2 pipeline: bar tracking -> plate occlusion downgrade -> VideoMetrics
  // Recomputes in <30ms from cached thumbnails if user clicks 1-click plate seed or resets to auto.
  const analysis = useMemo(() => {
    if (!rawTracking) return null;

    const barTracking = trackBarbell(rawTracking.frames, rawTracking.thumbnails, manualSeed);
    const aspectRatio = rawTracking.width / Math.max(1, rawTracking.height);
    const occludedFrames = applyPlateOcclusion(rawTracking.frames, barTracking.points, aspectRatio);
    const frames = flagAnatomicalScaleCollapse(
      occludedFrames,
      rawTracking.width,
      rawTracking.height
    );
    const metrics = computeVideoMetrics({
      videoId,
      frames,
      barTrack: barTracking.points,
      durationSec: rawTracking.durationSec,
      width: rawTracking.width,
      height: rawTracking.height,
      fpsEstimate: rawTracking.fpsEstimate,
      multiPersonFrames: rawTracking.multiPersonFrames,
      zeroPersonFrames: rawTracking.zeroPersonFrames,
      manualStepsUsed: barTracking.manualSeedUsed ? ["manual_seed_plate"] : [],
    });
    const motionSignals = computeDetectMotionSignals(
      frames,
      rawTracking.width,
      rawTracking.height,
      rawTracking.frontalViewRatio
    );

    return { barTracking, frames, metrics, motionSignals };
  }, [rawTracking, manualSeed, videoId]);

  const runServerAnalysis = useCallback(
    async (
      metrics: VideoMetrics,
      options: { isRerun: boolean; overrideJson?: string }
    ) => {
      analyzeAbortRef.current?.abort();
      const controller = new AbortController();
      analyzeAbortRef.current = controller;

      setIsAnalyzing(true);
      setIsManualRerun(options.isRerun);
      setAnalyzeError(null);
      if (!options.isRerun) {
        setLastDiff(null);
        setRerunNotice(null);
      }

      const previousReport = options.isRerun ? latestReportRef.current : null;

      try {
        const res = await fetch("/api/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          signal: controller.signal,
          body: JSON.stringify({
            metrics,
            ...(options.overrideJson ? { skillOverride: options.overrideJson } : {}),
          }),
        });

        const data = (await res.json()) as Partial<AnalyzeApiResponse> & {
          message?: string;
        };

        if (!res.ok || !data.report || !data.telemetry) {
          throw new Error(data.message ?? `Analysis failed (HTTP ${res.status}).`);
        }

        if (controller.signal.aborted) return;

        setReport(data.report);
        setTelemetry(data.telemetry);

        if (previousReport) {
          const diff = computeRuleEditDiff(previousReport, data.report);
          setLastDiff(diff);
          if (diff.changedFindings.length > 0) {
            setRerunNotice(null);
          } else if (diff.previousSkillHash !== diff.currentSkillHash) {
            setRerunNotice(
              `Skill reloaded (${diff.previousSkillHash} → ${diff.currentSkillHash}): 0 finding status changes on this video.`
            );
          } else {
            setRerunNotice(
              `Re-ran on cached VideoMetrics (skill hash ${diff.currentSkillHash} unchanged). Edit skills/barbell-squat.json and re-run to see a live status diff.`
            );
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setAnalyzeError(
          err instanceof Error ? err.message : "Unexpected error while running form assessment."
        );
      } finally {
        if (analyzeAbortRef.current === controller) {
          setIsAnalyzing(false);
          setIsManualRerun(false);
        }
      }
    },
    []
  );

  // Slice 4 gate: run privacy-first /api/detect first; only auto-run /api/analyze if suitable
  useEffect(() => {
    if (!analysis) return;

    detectAbortRef.current?.abort();
    analyzeAbortRef.current?.abort();
    const controller = new AbortController();
    detectAbortRef.current = controller;

    setIsCheckingSuitability(true);
    setGatekeeper(null);
    setInspectUnsuitable(false);

    void (async () => {
      try {
        const res = await fetch("/api/detect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          signal: controller.signal,
          body: JSON.stringify({
            metrics: analysis.metrics,
            motionSignals: analysis.motionSignals,
          }),
        });
        if (!res.ok) throw new Error(`Suitability check failed (HTTP ${res.status}).`);
        const detected = (await res.json()) as GatekeeperResult;
        if (controller.signal.aborted) return;

        setGatekeeper(detected);
        setIsCheckingSuitability(false);

        if (detected.suitability !== "unsuitable") {
          void runServerAnalysis(analysis.metrics, {
            isRerun: false,
            overrideJson: skillOverrideRef.current,
          });
        } else {
          // Skip LLM cost & misleading squat scores on unsuitable clips
          setReport(null);
          setTelemetry(null);
          setAnalyzeError(null);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setIsCheckingSuitability(false);
        // If /api/detect itself failed transiently, fall back cleanly to running /api/analyze
        void runServerAnalysis(analysis.metrics, {
          isRerun: false,
          overrideJson: skillOverrideRef.current,
        });
        void err;
      }
    })();

    return () => {
      controller.abort();
      analyzeAbortRef.current?.abort();
    };
  }, [analysis, runServerAnalysis]);

  const handleRerunFromDisk = () => {
    if (!analysis) return;
    skillOverrideRef.current = undefined;
    setSkillOverrideJson(undefined);
    void runServerAnalysis(analysis.metrics, { isRerun: true });
  };

  const handleApplySkillOverride = (overrideJson: string) => {
    if (!analysis) return;
    skillOverrideRef.current = overrideJson;
    setSkillOverrideJson(overrideJson);
    void runServerAnalysis(analysis.metrics, { isRerun: true, overrideJson });
  };

  const handleClearSkillOverride = () => {
    if (!analysis) return;
    skillOverrideRef.current = undefined;
    setSkillOverrideJson(undefined);
    void runServerAnalysis(analysis.metrics, { isRerun: true });
  };

  const handleSeekToTimestamp = (timeSec: number) => {
    setExternalSeekRequest({ timeSec, nonce: Date.now() });
    playerSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const heuristicKeysSummary = useMemo(() => {
    if (!report) return [];
    const seen = new Set<string>();
    const out: Array<{ ruleId: string; heuristicKey: string; heuristicApplied: string }> = [];
    for (const f of report.findings) {
      if (f.heuristicKey && f.heuristicApplied && !seen.has(`${f.ruleId}:${f.heuristicKey}`)) {
        seen.add(`${f.ruleId}:${f.heuristicKey}`);
        out.push({
          ruleId: f.ruleId,
          heuristicKey: f.heuristicKey,
          heuristicApplied: f.heuristicApplied,
        });
      }
    }
    return out;
  }, [report]);

  const isUnsuitable = gatekeeper?.suitability === "unsuitable";
  const showPlayer = Boolean(videoUrl && rawTracking && analysis && (!isUnsuitable || inspectUnsuitable));
  const showReport = Boolean(
    videoUrl &&
      rawTracking &&
      analysis &&
      !isCheckingSuitability &&
      (!isUnsuitable || Boolean(report) || isAnalyzing)
  );

  return (
    <main className="mx-auto max-w-4xl px-4 pt-8 pb-20 sm:px-6">
      <header className="mb-8 space-y-1">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Replens</h1>
          <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2.5 py-0.5 text-[11px] text-zinc-400">
            Barbell Squat · Side View
          </span>
        </div>
        <p className="text-sm text-zinc-400">
          Upload a side-view squat clip to track landmarks, barbell path, reps, and document-grounded
          form feedback locally in your browser.
        </p>
      </header>

      <div className="space-y-8">
        <VideoUploader
          onVideoValidated={handleVideoValidated}
          progress={progress}
          error={error}
          isProcessing={isProcessing}
        />

        {/* Unsuitable video gatekeeper rejection card (skips misleading grading & LLM cost) */}
        {isUnsuitable && gatekeeper && (
          <section
            role="alert"
            className="rounded-xl border border-rose-500/40 bg-rose-950/25 p-5 space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <span className="inline-block rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-200">
                  Not suitable for side-view squat grading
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
                onClick={() => setInspectUnsuitable((v) => !v)}
                className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-500"
              >
                {inspectUnsuitable ? "Hide raw tracking overlay" : "Inspect tracking anyway"}
              </button>
              {inspectUnsuitable && !report && !isAnalyzing && analysis && (
                <button
                  type="button"
                  onClick={() =>
                    void runServerAnalysis(analysis.metrics, {
                      isRerun: false,
                      overrideJson: skillOverrideRef.current,
                    })
                  }
                  className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-400 transition hover:border-zinc-600 hover:text-zinc-200"
                >
                  Run rule report anyway
                </button>
              )}
            </div>
          </section>
        )}

        {showPlayer && videoUrl && rawTracking && analysis && (
          <div ref={playerSectionRef}>
            <AnnotatedPlayer
              videoUrl={videoUrl}
              fileName={fileName}
              frames={analysis.frames}
              width={rawTracking.width}
              height={rawTracking.height}
              durationSec={rawTracking.durationSec}
              fpsEstimate={rawTracking.fpsEstimate}
              timingMethod={rawTracking.timingMethod}
              multiPersonFrames={rawTracking.multiPersonFrames}
              barTracking={analysis.barTracking}
              metrics={analysis.metrics}
              analyzeTelemetry={telemetry}
              heuristicKeysSummary={heuristicKeysSummary}
              externalSeekRequest={externalSeekRequest}
              onManualPlateSeed={setManualSeed}
              onResetPlateSeed={() => setManualSeed(undefined)}
            />
          </div>
        )}

        {/* Suitable with warnings banner above report */}
        {gatekeeper?.suitability === "suitable_with_warnings" && gatekeeper.warnings.length > 0 && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-amber-200">
                Tracking &amp; Framing Notes ({gatekeeper.warnings.length})
              </span>
              <span className="font-mono text-[11px] text-amber-300/80">
                View: {gatekeeper.cameraView} · {gatekeeper.signals.repCount}{" "}
                {gatekeeper.signals.repCount === 1 ? "rep" : "reps"}
              </span>
            </div>
            <ul className="list-disc space-y-1 pl-4 leading-relaxed text-amber-100/85">
              {gatekeeper.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}

        {showReport && (
          <ReportPanel
            report={report}
            telemetry={telemetry}
            isAnalyzing={isAnalyzing}
            isManualRerun={isManualRerun}
            error={analyzeError}
            lastDiff={lastDiff}
            rerunNotice={rerunNotice}
            skillOverrideActive={Boolean(skillOverrideJson)}
            onSeekToTimestamp={handleSeekToTimestamp}
            onRerunFromDisk={handleRerunFromDisk}
            onApplySkillOverride={handleApplySkillOverride}
            onClearSkillOverride={handleClearSkillOverride}
          />
        )}
      </div>
    </main>
  );
}
