"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  drawFrameOverlay,
  findNearestFrame,
  getRenderedVideoRect,
} from "@/components/player/drawOverlay";
import {
  TechnicalDetailsDrawer,
  type HeuristicKeySummary,
} from "@/components/player/TechnicalDetailsDrawer";
import type { AnalyzeTelemetry, FrameData, RepMetrics, VideoMetrics } from "@/lib/types";
import type { BarTrackingResult, ManualPlateSeed } from "@/lib/vision/barTracker";
import { computeBackAngleDeg } from "@/lib/vision/geometry";

interface AnnotatedPlayerProps {
  videoUrl: string;
  fileName: string;
  frames: FrameData[];
  width: number;
  height: number;
  durationSec: number;
  fpsEstimate: number;
  timingMethod: "stepped_seek";
  multiPersonFrames: number;
  barTracking: BarTrackingResult;
  metrics: VideoMetrics;
  analyzeTelemetry?: AnalyzeTelemetry | null;
  heuristicKeysSummary?: HeuristicKeySummary[];
  externalSeekRequest?: { timeSec: number; nonce: number } | null;
  onManualPlateSeed: (seed: ManualPlateSeed) => void;
  onResetPlateSeed: () => void;
}

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: DOMHighResTimeStamp, metadata: VideoFrameCallbackMetadata) => void
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

// Engineering heuristic: never draw stale body/bar markers when playback time is >250ms away from nearest tracked frame
const MAX_STALE_FRAME_DELTA_SEC = 0.25;

function pluralizeRep(count: number): string {
  return count === 1 ? "1 rep" : `${count} reps`;
}

function formatTime(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${mins}:${rem < 10 ? "0" : ""}${rem.toFixed(1)}`;
}

function formatDepthLabel(rep: RepMetrics): string {
  if (rep.depthDeltaNorm === null) return "—";
  const sign = rep.depthDeltaNorm > 0 ? "+" : "";
  const dir = rep.depthBorderline
    ? "borderline"
    : rep.depthDeltaNorm > 0
      ? "below"
      : "above";
  const isEst =
    rep.bottomLandmarkStatuses.hip === "estimated" ||
    rep.bottomLandmarkStatuses.knee === "estimated";
  return `${sign}${rep.depthDeltaNorm}×thigh (${dir})${isEst ? " (est.)" : ""}`;
}

export function AnnotatedPlayer({
  videoUrl,
  fileName,
  frames,
  width,
  height,
  durationSec,
  fpsEstimate,
  timingMethod,
  multiPersonFrames,
  barTracking,
  metrics,
  analyzeTelemetry,
  heuristicKeysSummary,
  externalSeekRequest,
  onManualPlateSeed,
  onResetPlateSeed,
}: AnnotatedPlayerProps) {
  const videoRef = useRef<VideoWithRVFC | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [activeFrame, setActiveFrame] = useState<FrameData | null>(frames[0] ?? null);
  const [frameIsStale, setFrameIsStale] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [seedMode, setSeedMode] = useState(false);

  const metricsJson = useMemo(() => JSON.stringify(metrics, null, 2), [metrics]);

  const activeRep = useMemo(() => {
    if (!activeFrame) return null;
    return (
      metrics.reps.find(
        (r) => activeFrame.frameIndex >= r.startFrame && activeFrame.frameIndex <= r.endFrame
      ) ?? null
    );
  }, [activeFrame, metrics.reps]);

  const bottomBadgeState = useMemo<"exact" | "near" | null>(() => {
    if (!activeFrame || !activeRep) return null;
    if (activeFrame.frameIndex === activeRep.bottomFrame) return "exact";
    if (Math.abs(activeFrame.frameIndex - activeRep.bottomFrame) === 1) return "near";
    return null;
  }, [activeFrame, activeRep]);

  const liveBack = useMemo(() => {
    if (!activeFrame) return { deg: null as number | null, estimated: false };
    const deg = computeBackAngleDeg(
      activeFrame.landmarks.shoulder,
      activeFrame.landmarks.hip,
      width,
      height
    );
    const estimated =
      activeFrame.landmarks.shoulder.status === "estimated" ||
      activeFrame.landmarks.hip.status === "estimated";
    return { deg, estimated };
  }, [activeFrame, width, height]);

  const drawFrameAt = useCallback(
    (timeSec: number) => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas) return;

      const rect = getRenderedVideoRect(video, width, height);
      if (rect.elW === 0 || rect.elH === 0) return;

      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.round(rect.elW * dpr);
      const targetH = Math.round(rect.elH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, rect.elW, rect.elH);

      setCurrentTimeSec(timeSec);
      const nearest = findNearestFrame(frames, timeSec);
      const isStale =
        !nearest || Math.abs(timeSec - nearest.mediaTimeSec) > MAX_STALE_FRAME_DELTA_SEC;
      setFrameIsStale((prev) => (prev === isStale ? prev : isStale));
      const frame = isStale ? null : nearest;
      setActiveFrame((prev) => (prev === frame ? prev : frame));

      if (frame) {
        drawFrameOverlay({
          ctx,
          rect,
          frame,
          frames,
          reps: metrics.reps,
          barSource: barTracking.source,
        });
      }
      ctx.restore();
    },
    [frames, width, height, barTracking.source, metrics.reps]
  );

  // Sync canvas overlay to live playback via requestVideoFrameCallback (or rAF fallback)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let rvfcHandle: number | null = null;
    let rafHandle: number | null = null;

    const cancelScheduled = () => {
      if (rvfcHandle !== null && video.cancelVideoFrameCallback) {
        video.cancelVideoFrameCallback(rvfcHandle);
        rvfcHandle = null;
      }
      if (rafHandle !== null) {
        cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
    };

    const schedulePlaybackSync = () => {
      cancelScheduled();
      const rvfc = video.requestVideoFrameCallback;
      if (typeof rvfc === "function") {
        const onVideoFrame = (_now: DOMHighResTimeStamp, metadata: VideoFrameCallbackMetadata) => {
          rvfcHandle = null;
          drawFrameAt(metadata.mediaTime);
          if (!video.paused && !video.ended) {
            rvfcHandle = rvfc.call(video, onVideoFrame);
          }
        };
        rvfcHandle = rvfc.call(video, onVideoFrame);
      } else {
        const onRaf = () => {
          rafHandle = null;
          drawFrameAt(video.currentTime);
          if (!video.paused && !video.ended) {
            rafHandle = requestAnimationFrame(onRaf);
          }
        };
        rafHandle = requestAnimationFrame(onRaf);
      }
    };

    const onPlay = () => {
      setIsPlaying(true);
      schedulePlaybackSync();
    };
    const onPauseOrEnded = () => {
      setIsPlaying(false);
      cancelScheduled();
      drawFrameAt(video.currentTime);
    };
    const onSeekOrTime = () => drawFrameAt(video.currentTime);
    const onLoadedData = () => drawFrameAt(video.currentTime);

    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPauseOrEnded);
    video.addEventListener("ended", onPauseOrEnded);
    video.addEventListener("seeked", onSeekOrTime);
    video.addEventListener("timeupdate", onSeekOrTime);
    video.addEventListener("loadeddata", onLoadedData);

    const resizeObserver = new ResizeObserver(() => {
      drawFrameAt(video.currentTime);
    });
    resizeObserver.observe(video);

    drawFrameAt(video.currentTime || 0);

    return () => {
      cancelScheduled();
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPauseOrEnded);
      video.removeEventListener("ended", onPauseOrEnded);
      video.removeEventListener("seeked", onSeekOrTime);
      video.removeEventListener("timeupdate", onSeekOrTime);
      video.removeEventListener("loadeddata", onLoadedData);
      resizeObserver.disconnect();
    };
  }, [drawFrameAt]);

  // Honor external seek requests from clickable ReportPanel finding timestamps
  useEffect(() => {
    if (!externalSeekRequest) return;
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    const clamped = Math.max(0, Math.min(durationSec, externalSeekRequest.timeSec));
    video.currentTime = clamped;
    drawFrameAt(clamped);
  }, [externalSeekRequest, durationSec, drawFrameAt]);

  // Expose read-only per-frame debug snapshot for local diagnostic inspection
  useEffect(() => {
    const win = window as Window & {
      __REPLENS_DEBUG__?: {
        frames: FrameData[];
        barTracking: BarTrackingResult;
        metrics: VideoMetrics;
        width: number;
        height: number;
        durationSec: number;
        fpsEstimate: number;
        seedPlate: (seed: ManualPlateSeed) => void;
      };
    };
    win.__REPLENS_DEBUG__ = {
      frames,
      barTracking,
      metrics,
      width,
      height,
      durationSec,
      fpsEstimate,
      seedPlate: onManualPlateSeed,
    };
    return () => {
      delete win.__REPLENS_DEBUG__;
    };
  }, [frames, barTracking, metrics, width, height, durationSec, fpsEstimate, onManualPlateSeed]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      if (video.ended) video.currentTime = 0;
      void video.play();
    } else {
      video.pause();
    }
  };

  const seekToTime = (timeSec: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    video.currentTime = Math.max(0, Math.min(durationSec, timeSec));
    drawFrameAt(video.currentTime);
  };

  const stepFrame = (delta: -1 | 1) => {
    if (frames.length === 0) return;
    const baseFrame = activeFrame ?? findNearestFrame(frames, currentTimeSec);
    const currIdx = baseFrame?.frameIndex ?? 0;
    const nextIdx = Math.max(0, Math.min(frames.length - 1, currIdx + delta));
    seekToTime(frames[nextIdx].mediaTimeSec);
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!seedMode || !videoRef.current || !activeFrame) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;
    const { drawW, drawH, offsetX, offsetY } = getRenderedVideoRect(
      videoRef.current,
      width,
      height
    );
    if (drawW <= 0 || drawH <= 0) return;

    const normX = (clickX - offsetX) / drawW;
    const normY = (clickY - offsetY) / drawH;
    if (normX < 0 || normX > 1 || normY < 0 || normY > 1) return;

    setSeedMode(false);
    onManualPlateSeed({ x: normX, y: normY, frameIndex: activeFrame.frameIndex });
  };

  const isPortrait = height > width;
  const seedFrameDisplay = (barTracking.seedFrameIndex ?? 0) + 1;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
        <span className="font-medium text-zinc-200">{fileName}</span>
        <span>
          {durationSec.toFixed(1)}s ·{" "}
          <span className="text-zinc-200">{pluralizeRep(metrics.reps.length)} detected</span>
        </span>
      </div>

      {/* Bar tracking status & optional 1-click plate seed bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {barTracking.source === "auto_plate" && (
            <span className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-sky-300">
              Barbell path tracked automatically ({Math.round(barTracking.validFraction * 100)}% of
              frames)
            </span>
          )}
          {barTracking.source === "manual_seed_plate" && (
            <span className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-amber-200">
              Seeded on frame {seedFrameDisplay} · tracked across{" "}
              {Math.round(barTracking.validFraction * 100)}% of frames
            </span>
          )}
          {barTracking.source === "unavailable" && (
            <span className="rounded border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-zinc-300">
              Barbell path not detected — click the weight plate to track it, or skip
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (!seedMode && videoRef.current) videoRef.current.pause();
              setSeedMode((v) => !v);
            }}
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
              seedMode
                ? "border-sky-400 bg-sky-500/20 text-sky-200"
                : "border-zinc-700 bg-zinc-800 text-zinc-200 hover:border-zinc-500"
            }`}
          >
            {seedMode ? "Cancel plate seed" : "1-click plate seed"}
          </button>
          {barTracking.manualSeedUsed && (
            <button
              type="button"
              onClick={() => {
                setSeedMode(false);
                onResetPlateSeed();
              }}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-500"
            >
              Reset to Auto
            </button>
          )}
        </div>
      </div>

      {seedMode && (
        <div className="rounded-lg border border-sky-700/70 bg-sky-950/40 px-3 py-2 text-xs text-sky-200">
          Video paused. Click directly on the <strong>center of the near-side weight plate</strong>{" "}
          to seed barbell tracking (disclosed as a manual step).
        </div>
      )}

      {multiPersonFrames > 0 && (
        <div className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          Multiple people appeared in {multiPersonFrames} frame(s). Replens tracked the most
          prominent lifter—verify overlay alignment carefully.
        </div>
      )}

      {/* Video + unobstructed canvas + external legend + custom playback bar below */}
      <div className="overflow-hidden rounded-xl border border-zinc-800 bg-black">
        <div className="relative mx-auto flex justify-center">
          <div
            className={`relative w-full ${
              isPortrait ? "max-w-[380px] aspect-[9/16]" : "max-w-3xl aspect-video"
            }`}
          >
            {/* Native controls omitted so shoes, heels, and ankles stay 100% unobstructed */}
            <video
              ref={videoRef}
              src={videoUrl}
              playsInline
              onClick={() => {
                if (!seedMode) togglePlay();
              }}
              className="h-full w-full cursor-pointer object-contain"
            />
            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              className={`absolute inset-0 h-full w-full ${
                seedMode ? "pointer-events-auto cursor-crosshair" : "pointer-events-none"
              }`}
            />

            {/* Top-right HUD (legend lives below video so they never collide) */}
            <div className="pointer-events-none absolute top-3 right-3 flex flex-col items-end gap-1.5">
              {frameIsStale ? (
                <div className="rounded-md border border-zinc-700 bg-zinc-950/90 px-2.5 py-1.5 text-right font-mono text-[11px] text-zinc-400 backdrop-blur-sm">
                  No tracked frame at this timestamp
                </div>
              ) : (
                <div className="rounded-md bg-zinc-950/85 px-2.5 py-1.5 text-right font-mono text-[11px] text-zinc-100 backdrop-blur-sm">
                  <div>
                    {activeRep
                      ? `Rep ${activeRep.repNumber} / ${metrics.reps.length}`
                      : metrics.reps.length > 0
                        ? `Standing (${pluralizeRep(metrics.reps.length)})`
                        : "0 reps"}
                  </div>
                  <div className="text-zinc-400">
                    Back:{" "}
                    {liveBack.deg !== null
                      ? `${liveBack.estimated ? "~" : ""}${liveBack.deg.toFixed(0)}°${
                          liveBack.estimated ? " (est.)" : ""
                        }`
                      : "—"}
                  </div>
                </div>
              )}
              {bottomBadgeState === "exact" && activeRep && (
                <div className="rounded-md border border-rose-400/70 bg-rose-500/90 px-2.5 py-1 font-mono text-[11px] font-semibold text-white shadow">
                  BOTTOM · REP {activeRep.repNumber}
                </div>
              )}
              {bottomBadgeState === "near" && activeRep && (
                <div className="rounded-md border border-zinc-600/80 bg-zinc-900/90 px-2.5 py-1 font-mono text-[11px] text-zinc-200 shadow">
                  NEAR BOTTOM · REP {activeRep.repNumber}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Custom playback control bar BELOW the video */}
        <div className="space-y-2 border-t border-zinc-800 bg-zinc-950 px-3 py-2.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={togglePlay}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1 text-xs font-medium text-zinc-100 hover:border-zinc-500"
            >
              {isPlaying ? "Pause" : "Play"}
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(durationSec, 0.1)}
              step={0.01}
              value={Math.min(currentTimeSec, durationSec)}
              onChange={(e) => seekToTime(Number(e.target.value))}
              aria-label="Video timeline"
              className="h-1.5 flex-1 cursor-pointer accent-emerald-500"
            />
            <span className="font-mono text-[11px] text-zinc-400">
              {formatTime(currentTimeSec)} / {formatTime(durationSec)}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => stepFrame(-1)}
                title="Previous tracked frame"
                className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-300 hover:border-zinc-600"
              >
                −1f
              </button>
              <button
                type="button"
                onClick={() => stepFrame(1)}
                title="Next tracked frame"
                className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-300 hover:border-zinc-600"
              >
                +1f
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[11px] text-zinc-400">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" />
              Observed joint
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-dashed border-amber-400" />
              Estimated / occluded
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3.5 bg-sky-400" />
              Barbell path
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3.5 border-t-2 border-dashed border-rose-500" />
              Knee parallel line (at bottom)
            </span>
          </div>
        </div>
      </div>

      {/* Clickable per-rep bottom jump pills */}
      {metrics.reps.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {metrics.reps.map((rep) => {
            const backEst =
              rep.bottomLandmarkStatuses.shoulder === "estimated" ||
              rep.bottomLandmarkStatuses.hip === "estimated";
            return (
              <button
                key={rep.repNumber}
                type="button"
                onClick={() => seekToTime(rep.bottomTimeSec)}
                className="rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-left text-xs transition hover:border-emerald-500/60"
              >
                <div className="font-medium text-zinc-100">
                  Rep {rep.repNumber} bottom ·{" "}
                  <span className="font-mono text-emerald-400">
                    {rep.bottomTimeSec.toFixed(2)}s
                  </span>
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-zinc-400">
                  Back{" "}
                  {rep.backAngleBottomDeg !== null
                    ? `${backEst ? "~" : ""}${rep.backAngleBottomDeg}°${backEst ? " (est.)" : ""}`
                    : "—"}{" "}
                  · Depth {formatDepthLabel(rep)}
                  {rep.barHorizontalDriftFootRatio !== null &&
                    ` · Drift ${rep.barHorizontalDriftFootRatio}×ft`}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <TechnicalDetailsDrawer
        fileName={fileName}
        width={width}
        height={height}
        durationSec={durationSec}
        fpsEstimate={fpsEstimate}
        timingMethod={timingMethod}
        activeFrame={activeFrame}
        frames={frames}
        barTracking={barTracking}
        metrics={metrics}
        metricsJson={metricsJson}
        analyzeTelemetry={analyzeTelemetry}
        heuristicKeysSummary={heuristicKeysSummary}
      />
    </section>
  );
}
