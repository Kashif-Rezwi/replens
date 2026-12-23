"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AnalyzeTelemetry,
  FrameData,
  LandmarkPoint,
  PointStatus,
  RepMetrics,
  VideoMetrics,
} from "@/lib/types";
import type { BarTrackingResult, ManualPlateSeed } from "@/lib/vision/barTracker";
import { computeBackAngleDeg } from "@/lib/vision/repSegmenter";

interface AnnotatedPlayerProps {
  videoUrl: string;
  fileName: string;
  frames: FrameData[];
  width: number;
  height: number;
  durationSec: number;
  fpsEstimate: number;
  timingMethod: "stepped_seek" | "requestVideoFrameCallback" | "seeked_fallback";
  multiPersonFrames: number;
  barTracking: BarTrackingResult;
  metrics: VideoMetrics;
  analyzeTelemetry?: AnalyzeTelemetry | null;
  heuristicKeysSummary?: Array<{ ruleId: string; heuristicKey: string; heuristicApplied: string }>;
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

const SEGMENTS: Array<[keyof FrameData["landmarks"], keyof FrameData["landmarks"]]> = [
  ["shoulder", "hip"],
  ["hip", "knee"],
  ["knee", "ankle"],
  ["ankle", "heel"],
  ["heel", "footIndex"],
  ["ankle", "footIndex"],
];

const LABELED_JOINTS: Array<{ key: keyof FrameData["landmarks"]; label: string }> = [
  { key: "shoulder", label: "Shoulder" },
  { key: "hip", label: "Hip" },
  { key: "knee", label: "Knee" },
  { key: "ankle", label: "Ankle" },
];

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
  const dir =
    rep.depthBorderline
      ? "borderline"
      : rep.depthDeltaNorm > 0
        ? "below"
        : "above";
  const isEst =
    rep.bottomLandmarkStatuses.hip === "estimated" ||
    rep.bottomLandmarkStatuses.knee === "estimated";
  return `${sign}${rep.depthDeltaNorm}×thigh (${dir})${isEst ? " (est.)" : ""}`;
}

/** Binary search for the nearest precomputed FrameData by mediaTimeSec */
function findNearestFrame(frames: FrameData[], timeSec: number): FrameData | null {
  if (frames.length === 0) return null;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].mediaTimeSec < timeSec) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0) {
    const prev = frames[lo - 1];
    const curr = frames[lo];
    if (Math.abs(timeSec - prev.mediaTimeSec) < Math.abs(curr.mediaTimeSec - timeSec)) {
      return prev;
    }
  }
  return frames[lo];
}

/** Computes exact rendered video rect inside an object-contain <video> element */
function getRenderedVideoRect(
  video: HTMLVideoElement,
  fallbackW: number,
  fallbackH: number
) {
  const elW = video.clientWidth;
  const elH = video.clientHeight;
  const vidW = video.videoWidth || fallbackW || 1;
  const vidH = video.videoHeight || fallbackH || 1;

  const scale = Math.min(elW / vidW, elH / vidH);
  const drawW = vidW * scale;
  const drawH = vidH * scale;
  const offsetX = (elW - drawW) / 2;
  const offsetY = (elH - drawH) / 2;

  return { elW, elH, drawW, drawH, offsetX, offsetY };
}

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
  const [techOpen, setTechOpen] = useState(false);
  const [copied, setCopied] = useState(false);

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

      const { elW, elH, drawW, drawH, offsetX, offsetY } = getRenderedVideoRect(
        video,
        width,
        height
      );
      if (elW === 0 || elH === 0) return;

      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.round(elW * dpr);
      const targetH = Math.round(elH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, elW, elH);

      setCurrentTimeSec(timeSec);
      const nearest = findNearestFrame(frames, timeSec);
      const isStale =
        !nearest || Math.abs(timeSec - nearest.mediaTimeSec) > MAX_STALE_FRAME_DELTA_SEC;
      setFrameIsStale((prev) => (prev === isStale ? prev : isStale));
      const frame = isStale ? null : nearest;
      setActiveFrame((prev) => (prev === frame ? prev : frame));
      if (!frame) {
        ctx.restore();
        return;
      }

      const toCanvasXY = (nx: number, ny: number) => ({
        x: offsetX + nx * drawW,
        y: offsetY + ny * drawH,
      });

      const toCanvas = (pt: LandmarkPoint) => toCanvasXY(pt.x, pt.y);

      // 1. Draw barbell path trail (active rep prominent; pre/post walkout & prior reps subtly faded)
      if (barTracking.source !== "unavailable") {
        const currentRepRange = metrics.reps.find(
          (r) => frame.frameIndex >= r.startFrame && frame.frameIndex <= r.endFrame
        );
        const insideAnyRep = (idx: number) =>
          metrics.reps.some((r) => idx >= r.startFrame && idx <= r.endFrame);

        let prevIdx = -1;
        for (let i = 0; i <= frame.frameIndex && i < frames.length; i += 1) {
          const b = frames[i].bar;
          if (b.status === "missing") {
            prevIdx = -1;
            continue;
          }
          if (prevIdx >= 0) {
            const prevB = frames[prevIdx].bar;
            const p1 = toCanvasXY(prevB.x, prevB.y);
            const p2 = toCanvasXY(b.x, b.y);
            const bothObserved = prevB.status === "observed" && b.status === "observed";
            const inActiveRep = currentRepRange
              ? i >= currentRepRange.startFrame && i <= currentRepRange.endFrame
              : insideAnyRep(i);

            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.lineWidth = inActiveRep ? 3 : 1.5;
            ctx.strokeStyle = bothObserved
              ? inActiveRep
                ? "#38bdf8"
                : "rgba(56, 189, 248, 0.22)"
              : inActiveRep
                ? "#f59e0b"
                : "rgba(245, 158, 11, 0.22)";
            ctx.setLineDash(bothObserved ? [] : [5, 4]);
            ctx.stroke();
          }
          prevIdx = i;
        }
        ctx.setLineDash([]);
      }

      // 2. Draw horizontal parallel reference line at knee on exact bottom frame
      const exactBottomRep = metrics.reps.find((r) => frame.frameIndex === r.bottomFrame);
      if (exactBottomRep && frame.landmarks.knee.status !== "missing") {
        const kneePt = toCanvas(frame.landmarks.knee);
        ctx.beginPath();
        ctx.moveTo(Math.max(offsetX, kneePt.x - drawW * 0.28), kneePt.y);
        ctx.lineTo(Math.min(offsetX + drawW, kneePt.x + drawW * 0.28), kneePt.y);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#f43f5e";
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 3. Draw skeleton segments (solid emerald if both observed; dashed amber if either estimated)
      for (const [aKey, bKey] of SEGMENTS) {
        const a = frame.landmarks[aKey];
        const b = frame.landmarks[bKey];
        if (a.status === "missing" || b.status === "missing") continue;

        const pA = toCanvas(a);
        const pB = toCanvas(b);
        const isObserved = a.status === "observed" && b.status === "observed";

        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.lineWidth = aKey === "shoulder" && bKey === "hip" ? 3.5 : 2.5;
        ctx.strokeStyle = isObserved ? "#10b981" : "#f59e0b";
        ctx.setLineDash(isObserved ? [] : [6, 4]);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // 4. Draw landmarks: solid filled circle for observed, hollow dashed ring for estimated
      const pointKeys: Array<keyof FrameData["landmarks"]> = [
        "shoulder",
        "hip",
        "knee",
        "ankle",
        "heel",
        "footIndex",
      ];

      for (const key of pointKeys) {
        const pt = frame.landmarks[key];
        if (pt.status === "missing") continue;
        const { x, y } = toCanvas(pt);
        const isPrimary = key === "shoulder" || key === "hip" || key === "knee" || key === "ankle";
        const r = isPrimary ? 6 : 4;

        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);

        if (pt.status === "observed") {
          ctx.fillStyle = "#10b981";
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = "#09090b";
          ctx.stroke();
        } else {
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = "#f59e0b";
          ctx.setLineDash([3, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // 5. Draw current barbell plate disc outline + center marker
      if (frame.bar.status !== "missing" && frame.bar.source !== "unavailable") {
        const bc = toCanvasXY(frame.bar.x, frame.bar.y);
        const discR = (frame.bar.radiusNorm ?? 0.08) * drawW;
        const barObs = frame.bar.status === "observed";

        ctx.beginPath();
        ctx.arc(bc.x, bc.y, discR, 0, Math.PI * 2);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = barObs ? "rgba(56, 189, 248, 0.7)" : "rgba(245, 158, 11, 0.7)";
        ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.arc(bc.x, bc.y, 5, 0, Math.PI * 2);
        if (barObs) {
          ctx.fillStyle = "#38bdf8";
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = "#09090b";
          ctx.stroke();
        } else {
          ctx.lineWidth = 2;
          ctx.strokeStyle = "#f59e0b";
          ctx.stroke();
        }
      }

      ctx.restore();
    },
    [frames, width, height, barTracking.source, metrics.reps]
  );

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
      if (typeof video.requestVideoFrameCallback === "function") {
        const onVideoFrame = (_now: DOMHighResTimeStamp, metadata: VideoFrameCallbackMetadata) => {
          rvfcHandle = null;
          drawFrameAt(metadata.mediaTime);
          if (!video.paused && !video.ended) {
            rvfcHandle = video.requestVideoFrameCallback!(onVideoFrame);
          }
        };
        rvfcHandle = video.requestVideoFrameCallback(onVideoFrame);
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
    const normX = (clickX - offsetX) / Math.max(1, drawW);
    const normY = (clickY - offsetY) / Math.max(1, drawH);
    if (normX < 0 || normX > 1 || normY < 0 || normY > 1) return;

    setSeedMode(false);
    onManualPlateSeed({ x: normX, y: normY, frameIndex: activeFrame.frameIndex });
  };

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
    const payload = JSON.stringify({ fileName, width, height, durationSec, fpsEstimate, timingMethod, barTracking, metrics, frames }, null, 2);
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `replens-frames-${fileName.replace(/\.[^.]+$/, "")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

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
              Barbell path tracked automatically ({Math.round(barTracking.validFraction * 100)}% of frames)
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
            {/* Native controls removed so shoes, heels, and ankles stay 100% unobstructed */}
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

            {/* Clean top-right HUD only (legend moved outside video so it never collides) */}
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

        {/* Custom playback control bar BELOW the video (feet/ankles unobstructed) */}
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

          {/* Clean external legend (zero collision with video HUD) */}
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

      {/* Single collapsible Technical Details & Raw Metrics drawer */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
          <button
            type="button"
            onClick={() => setTechOpen((v) => !v)}
            className="text-xs font-medium text-zinc-200 hover:text-white"
          >
            {techOpen ? "▾" : "▸"} Technical Details &amp; Raw Metrics ({pluralizeRep(metrics.reps.length)} ·{" "}
            {frames.length} frames @ ~{fpsEstimate} fps)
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
                Frame{" "}
                <span className="font-mono text-zinc-100">#{activeFrame?.frameIndex ?? "—"}</span> ·
                Timestamp{" "}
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
                  <span className="opacity-70">
                    ({Math.round(activeFrame.bar.confidence * 100)}%)
                  </span>
                )}
              </span>
            </div>

            {/* Raw hipPx.y vs kneePx.y verification table at each rep bottom */}
            {metrics.reps.length > 0 && (
              <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2 font-mono text-[11px] text-zinc-400">
                <div className="mb-1 text-zinc-300">
                  Bottom-frame pixel depth verification (image Y increases downward; hipY &gt; kneeY
                  = below parallel):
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
                      Rep {rep.repNumber} (frame #{rep.bottomFrame} @ {rep.bottomTimeSec.toFixed(3)}
                      s): hipY={hipY}, kneeY={kneeY}, depthDeltaNorm={rep.depthDeltaNorm ?? "null"}
                    </div>
                  );
                })}
              </div>
            )}

            {analyzeTelemetry && (
              <div className="space-y-2 rounded border border-zinc-800 bg-zinc-950/60 p-2.5 font-mono text-[11px] text-zinc-400">
                <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-200">
                  <span>
                    Skill hash: <span className="text-sky-300">{analyzeTelemetry.skillVersionHash}</span>{" "}
                    ({analyzeTelemetry.skillSource})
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
    </section>
  );
}
