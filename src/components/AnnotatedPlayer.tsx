"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FrameData, LandmarkPoint, PointStatus } from "@/lib/types";
import type { PoseTrackingResult } from "@/lib/vision/poseTracker";

interface AnnotatedPlayerProps {
  videoUrl: string;
  fileName: string;
  tracking: PoseTrackingResult;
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

export function AnnotatedPlayer({ videoUrl, fileName, tracking }: AnnotatedPlayerProps) {
  const videoRef = useRef<VideoWithRVFC | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [activeFrame, setActiveFrame] = useState<FrameData | null>(tracking.frames[0] ?? null);

  const drawFrameAt = useCallback(
    (timeSec: number) => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas) return;

      const { elW, elH, drawW, drawH, offsetX, offsetY } = getRenderedVideoRect(
        video,
        tracking.width,
        tracking.height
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

      const frame = findNearestFrame(tracking.frames, timeSec);
      setActiveFrame((prev) => (prev?.frameIndex === frame?.frameIndex ? prev : frame));
      if (!frame) {
        ctx.restore();
        return;
      }

      const toCanvas = (pt: LandmarkPoint) => ({
        x: offsetX + pt.x * drawW,
        y: offsetY + pt.y * drawH,
      });

      // Draw skeleton segments (solid emerald when both endpoints observed; dashed amber if either estimated)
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

      // Draw landmarks: solid filled circle for observed, hollow dashed ring for estimated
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
          // Unmistakable hollow dashed amber ring for estimated points
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = "#f59e0b";
          ctx.setLineDash([3, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      ctx.restore();
    },
    [tracking.frames, tracking.width, tracking.height]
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

    const onPlay = () => schedulePlaybackSync();
    const onPauseOrEnded = () => {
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

    drawFrameAt(0);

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

  const isPortrait = tracking.height > tracking.width;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
        <span className="font-medium text-zinc-200">{fileName}</span>
        <span>
          {tracking.width}×{tracking.height} ({isPortrait ? "Portrait" : "Landscape"}) ·{" "}
          {tracking.durationSec.toFixed(1)}s · {tracking.frames.length} tracked frames (~
          {tracking.fpsEstimate} fps)
        </span>
      </div>

      {tracking.multiPersonFrames > 0 && (
        <div className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          Multiple people appeared in {tracking.multiPersonFrames} frame(s). Replens tracked the
          most prominent lifter—verify overlay alignment carefully.
        </div>
      )}

      {/* Video + aligned canvas container */}
      <div className="relative mx-auto flex justify-center overflow-hidden rounded-xl border border-zinc-800 bg-black">
        <div
          className={`relative w-full ${
            isPortrait ? "max-w-[380px] aspect-[9/16]" : "max-w-3xl aspect-video"
          }`}
        >
          <video
            ref={videoRef}
            src={videoUrl}
            controls
            playsInline
            className="h-full w-full object-contain"
          />
          <canvas
            ref={canvasRef}
            className="pointer-events-none absolute inset-0 h-full w-full"
          />

          {/* Compact on-screen legend */}
          <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-3 rounded-md bg-zinc-950/80 px-2.5 py-1.5 text-[11px] text-zinc-200 backdrop-blur-sm">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" />
              Observed
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-dashed border-amber-400" />
              Estimated
            </span>
          </div>
        </div>
      </div>

      {/* Compact verification debug readout */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-2 text-zinc-400">
          <span>
            Frame{" "}
            <span className="font-mono text-zinc-100">
              #{activeFrame?.frameIndex ?? "—"}
            </span>{" "}
            · Timestamp{" "}
            <span className="font-mono text-zinc-100">
              {activeFrame ? `${activeFrame.mediaTimeSec.toFixed(3)}s` : "—"}
            </span>
          </span>
          <span className="font-mono text-[11px] text-zinc-500">
            Sync: {tracking.timingMethod} · Facing: {activeFrame?.facing ?? "unknown"}
          </span>
        </div>

        <div className="mt-2.5 flex flex-wrap gap-2">
          {LABELED_JOINTS.map(({ key, label }) => {
            const pt = activeFrame?.landmarks[key];
            const status: PointStatus = pt?.status ?? "missing";
            return (
              <span
                key={key}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] ${statusBadgeClass(
                  status
                )}`}
              >
                <span>{label}:</span>
                <span>{status}</span>
                {pt && status !== "missing" && (
                  <span className="opacity-70">({Math.round(pt.visibility * 100)}%)</span>
                )}
              </span>
            );
          })}
        </div>
      </div>
    </section>
  );
}
