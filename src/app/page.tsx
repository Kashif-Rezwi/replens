"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnnotatedPlayer } from "@/components/AnnotatedPlayer";
import { VideoUploader } from "@/components/VideoUploader";
import { trackBarbell, type ManualPlateSeed } from "@/lib/vision/barTracker";
import { applyPlateOcclusion } from "@/lib/vision/occlusion";
import {
  trackVideoPose,
  type PoseTrackingProgress,
  type PoseTrackingResult,
} from "@/lib/vision/poseTracker";
import { computeVideoMetrics, flagAnatomicalScaleCollapse } from "@/lib/vision/repSegmenter";

export default function HomePage() {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>("");
  const [videoId, setVideoId] = useState<string>("");
  const [progress, setProgress] = useState<PoseTrackingProgress | null>(null);
  const [rawTracking, setRawTracking] = useState<PoseTrackingResult | null>(null);
  const [manualSeed, setManualSeed] = useState<ManualPlateSeed | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const videoUrlRef = useRef<string | null>(null);

  // Unmount-only cleanup: never abort an active upload when videoUrl state updates
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
        videoUrlRef.current = null;
      }
    };
  }, []);

  const handleVideoValidated = async (file: File, nextUrl: string) => {
    abortRef.current?.abort();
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

    const barTracking = trackBarbell(
      rawTracking.frames,
      rawTracking.thumbnails,
      manualSeed
    );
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

    return { barTracking, frames, metrics };
  }, [rawTracking, manualSeed, videoId]);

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
          Upload a side-view squat clip to track landmarks, barbell path, reps, and biomechanics locally in your browser.
        </p>
      </header>

      <div className="space-y-8">
        <VideoUploader
          onVideoValidated={handleVideoValidated}
          progress={progress}
          error={error}
          isProcessing={isProcessing}
        />

        {videoUrl && rawTracking && analysis && (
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
            onManualPlateSeed={setManualSeed}
            onResetPlateSeed={() => setManualSeed(undefined)}
          />
        )}
      </div>
    </main>
  );
}
