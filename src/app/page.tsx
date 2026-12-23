"use client";

import { useEffect, useRef, useState } from "react";
import { AnnotatedPlayer } from "@/components/AnnotatedPlayer";
import { VideoUploader } from "@/components/VideoUploader";
import {
  trackVideoPose,
  type PoseTrackingProgress,
  type PoseTrackingResult,
} from "@/lib/vision/poseTracker";

export default function HomePage() {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>("");
  const [progress, setProgress] = useState<PoseTrackingProgress | null>(null);
  const [tracking, setTracking] = useState<PoseTrackingResult | null>(null);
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
    setTracking(null);
    setError(null);
    setProgress({ stage: "loading_video", percent: 5 });
    setIsProcessing(true);

    try {
      const result = await trackVideoPose(nextUrl, setProgress, controller.signal);
      if (controller.signal.aborted) return;
      setTracking(result);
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

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <header className="mb-8 space-y-1">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Replens</h1>
          <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2.5 py-0.5 text-[11px] text-zinc-400">
            Barbell Squat · Side View
          </span>
        </div>
        <p className="text-sm text-zinc-400">
          Upload a side-view squat clip to inspect tracked movement landmarks directly in your browser.
        </p>
      </header>

      <div className="space-y-8">
        <VideoUploader
          onVideoValidated={handleVideoValidated}
          progress={progress}
          error={error}
          isProcessing={isProcessing}
        />

        {videoUrl && tracking && (
          <AnnotatedPlayer videoUrl={videoUrl} fileName={fileName} tracking={tracking} />
        )}
      </div>
    </main>
  );
}
