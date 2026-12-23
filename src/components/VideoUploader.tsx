"use client";

import { useRef, useState } from "react";
import type { PoseTrackingProgress } from "@/lib/vision/poseTracker";

const MAX_FILE_SIZE_MB = 100;
const MAX_DURATION_SEC = 60;
const ACCEPTED_MIME_TYPES = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
]);
const ACCEPTED_EXTENSIONS = [".mp4", ".mov", ".webm"];

interface VideoUploaderProps {
  onVideoValidated: (file: File, objectUrl: string) => void;
  progress: PoseTrackingProgress | null;
  error: string | null;
  isProcessing: boolean;
  exerciseLabel?: string;
}

function readVideoDuration(objectUrl: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.muted = true;

    const timeoutId = window.setTimeout(() => {
      cleanup();
      reject(new Error("Timed out reading video metadata. Please try a standard H.264 MP4 clip."));
    }, 10_000);

    const cleanup = () => {
      window.clearTimeout(timeoutId);
      probe.removeEventListener("loadedmetadata", onLoaded);
      probe.removeEventListener("error", onError);
      probe.removeAttribute("src");
      probe.load();
    };
    const onLoaded = () => {
      const dur = probe.duration;
      const vidW = probe.videoWidth;
      cleanup();
      if (!Number.isFinite(dur) || vidW === 0) {
        reject(new Error("Unsupported video codec. Please upload a standard MP4 (H.264), MOV, or WebM clip."));
        return;
      }
      resolve(dur);
    };
    const onError = () => {
      cleanup();
      reject(new Error("Your browser could not decode this video file. Try a standard H.264 MP4 or WebM file."));
    };

    // Attach listeners before setting src to prevent blob metadata race
    probe.addEventListener("loadedmetadata", onLoaded);
    probe.addEventListener("error", onError);
    probe.src = objectUrl;
    probe.load();
  });
}

function stageLabel(progress: PoseTrackingProgress): string {
  switch (progress.stage) {
    case "loading_video":
      return "Loading video...";
    case "loading_model":
      return "Loading pose model...";
    case "tracking":
      return `Tracking movement (${progress.percent}%)`;
    case "ready":
      return "Ready";
  }
}

export function VideoUploader({
  onVideoValidated,
  progress,
  error,
  isProcessing,
  exerciseLabel = "side-view squat",
}: VideoUploaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleFile = async (file: File) => {
    setLocalError(null);

    const lowerName = file.name.toLowerCase();
    const hasValidExt = ACCEPTED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
    const hasValidMime =
      ACCEPTED_MIME_TYPES.has(file.type) ||
      file.type === "" ||
      file.type.startsWith("video/");

    if (!hasValidExt || !hasValidMime) {
      setLocalError("Unsupported format. Please choose an MP4, MOV, or WebM video.");
      return;
    }

    if (file.size === 0) {
      setLocalError("The selected file is empty.");
      return;
    }

    if (file.size > MAX_FILE_SIZE_MB * 1024 * 1024) {
      setLocalError(`Video exceeds the ${MAX_FILE_SIZE_MB} MB limit. Please trim or compress the clip.`);
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    try {
      const durationSec = await readVideoDuration(objectUrl);
      if (durationSec > MAX_DURATION_SEC) {
        URL.revokeObjectURL(objectUrl);
        setLocalError(
          `Video is ${Math.round(durationSec)}s long (limit: ${MAX_DURATION_SEC}s). Please upload a shorter set.`
        );
        return;
      }
      onVideoValidated(file, objectUrl);
    } catch (err) {
      URL.revokeObjectURL(objectUrl);
      setLocalError(err instanceof Error ? err.message : "Could not read video metadata.");
    }
  };

  const displayError = localError ?? error;

  return (
    <section className="space-y-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!isProcessing) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (isProcessing) return;
          const file = e.dataTransfer.files?.[0];
          if (file) void handleFile(file);
        }}
        onClick={() => {
          if (!isProcessing) inputRef.current?.click();
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && !isProcessing) {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        className={`cursor-pointer rounded-xl border-2 border-dashed p-8 text-center transition ${
          isDragging
            ? "border-emerald-400 bg-emerald-950/20"
            : "border-zinc-700 bg-zinc-900/60 hover:border-zinc-500"
        } ${isProcessing ? "pointer-events-none opacity-60" : ""}`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleFile(file);
            e.target.value = "";
          }}
        />
        <p className="text-base font-medium text-zinc-100">
          Drop a {exerciseLabel} video here, or click to browse
        </p>
        <p className="mt-2 text-sm text-zinc-400">
          Supported: <span className="text-zinc-200">MP4, MOV, WebM</span> · Max{" "}
          <span className="text-zinc-200">{MAX_DURATION_SEC}s</span> · Up to{" "}
          <span className="text-zinc-200">{MAX_FILE_SIZE_MB} MB</span>
        </p>
        <p className="mt-3 text-xs text-emerald-400/90">
          Private by design: your video never leaves your device — tracking runs locally in your browser and only compact numeric metrics are sent for grading.
        </p>
      </div>

      {/* Recording guidelines */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4 text-xs text-zinc-400">
        <p className="font-medium text-zinc-200">Side-view recording tips</p>
        <ul className="mt-1.5 list-disc space-y-1 pl-4">
          <li>Film directly from the side (about hip height) with your full body—head to shoes—in frame.</li>
          <li>Keep the camera steady and avoid people walking across the frame.</li>
          <li>Multiple repetitions in one set are supported.</li>
        </ul>
      </div>

      {/* Progress stepper */}
      {progress && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-4">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium text-zinc-100">{stageLabel(progress)}</span>
            <span className="font-mono text-xs text-zinc-400">{progress.percent}%</span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-150"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-zinc-500">
            <span className={progress.stage === "loading_video" ? "text-emerald-400" : ""}>
              1. Loading video
            </span>
            <span className={progress.stage === "loading_model" ? "text-emerald-400" : ""}>
              2. Loading pose model
            </span>
            <span className={progress.stage === "tracking" ? "text-emerald-400" : ""}>
              3. Tracking movement
            </span>
            <span className={progress.stage === "ready" ? "text-emerald-400" : ""}>
              4. Ready
            </span>
          </div>
        </div>
      )}

      {/* Actionable error */}
      {displayError && (
        <div
          role="alert"
          className="rounded-lg border border-red-900/70 bg-red-950/40 p-4 text-sm text-red-200"
        >
          <p className="font-medium text-red-100">Could not process video</p>
          <p className="mt-1 text-xs text-red-200/90">{displayError}</p>
        </div>
      )}
    </section>
  );
}
