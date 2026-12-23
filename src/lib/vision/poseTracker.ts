import {
  FilesetResolver,
  PoseLandmarker,
  type NormalizedLandmark,
} from "@mediapipe/tasks-vision";
import type { BarTrackPoint, FrameData, LandmarkPoint } from "@/lib/types";

export interface GrayscaleFrame {
  width: number;
  height: number;
  data: Uint8Array; // luminance [0..255], length = width * height
}

/**
 * Engineering heuristics for landmark provenance classification.
 * NOTE: These are computer-vision visibility heuristics, NOT reference PDF rules.
 */
const OBSERVED_VISIBILITY_THRESHOLD = 0.65; // engineering heuristic (strict observed gate)
const ESTIMATED_VISIBILITY_THRESHOLD = 0.3; // engineering heuristic
const SIDE_SWITCH_HYSTERESIS = 0.15; // engineering heuristic
const TARGET_FPS_SHORT_CLIP = 20; // engineering heuristic: denser sampling for clips < 15s
const TARGET_FPS_LONG_CLIP = 15; // engineering heuristic: sampling rate for clips >= 15s
const SHORT_CLIP_SEC = 15; // engineering heuristic
const INTERVAL_ALIASING_TOLERANCE = 0.85; // engineering heuristic: prevents 30fps VFR boundary skips
const FALLBACK_SAMPLE_FPS = 15; // engineering heuristic
const THUMBNAIL_MAX_SIDE = 240; // engineering heuristic: compact size for fast in-browser bar tracking

const MEDIAPIPE_WASM_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm";
const POSE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task";

// MediaPipe Pose 33-landmark indices
const LM = {
  NOSE: 0,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
  LEFT_HEEL: 29,
  RIGHT_HEEL: 30,
  LEFT_FOOT_INDEX: 31,
  RIGHT_FOOT_INDEX: 32,
} as const;

export type PoseTrackerErrorCode =
  | "model_load_failed"
  | "video_decode_failed"
  | "no_person_detected"
  | "aborted";

export class PoseTrackerError extends Error {
  constructor(
    public readonly code: PoseTrackerErrorCode,
    message: string
  ) {
    super(message);
    this.name = "PoseTrackerError";
  }
}

export type TrackingStage =
  | "loading_video"
  | "loading_model"
  | "tracking"
  | "ready";

export interface PoseTrackingProgress {
  stage: TrackingStage;
  percent: number; // 0..100
  framesProcessed?: number;
}

export interface PoseTrackingResult {
  frames: FrameData[];
  thumbnails: GrayscaleFrame[];
  durationSec: number;
  width: number;
  height: number;
  fpsEstimate: number;
  timingMethod: "requestVideoFrameCallback" | "seeked_fallback";
  personDetectedFrames: number;
  multiPersonFrames: number;
  zeroPersonFrames: number;
}

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: DOMHighResTimeStamp, metadata: VideoFrameCallbackMetadata) => void
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

type WasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;

let cachedVision: WasmFileset | null = null;

async function createFreshPoseLandmarker(): Promise<PoseLandmarker> {
  try {
    if (!cachedVision) {
      cachedVision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
    }
    try {
      return await PoseLandmarker.createFromOptions(cachedVision, {
        baseOptions: {
          modelAssetPath: POSE_MODEL_URL,
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numPoses: 2, // Detect multi-person frames honestly without crashing
        minPoseDetectionConfidence: 0.4,
        minPosePresenceConfidence: 0.4,
        minTrackingConfidence: 0.3, // engineering heuristic: keep brief dips as estimated rather than dropping to all-missing
      });
    } catch {
      // Fallback to CPU delegate if WebGL is unavailable
      return await PoseLandmarker.createFromOptions(cachedVision, {
        baseOptions: {
          modelAssetPath: POSE_MODEL_URL,
          delegate: "CPU",
        },
        runningMode: "VIDEO",
        numPoses: 2,
        minPoseDetectionConfidence: 0.4,
        minPosePresenceConfidence: 0.4,
        minTrackingConfidence: 0.3,
      });
    }
  } catch (err) {
    throw new PoseTrackerError(
      "model_load_failed",
      `Could not load the browser pose model. Check your internet connection and retry. (${
        err instanceof Error ? err.message : "unknown error"
      })`
    );
  }
}

function makeMissingPoint(reason: string): LandmarkPoint {
  return { x: 0, y: 0, visibility: 0, status: "missing", reason };
}

function classifyLandmark(raw: NormalizedLandmark | undefined): LandmarkPoint {
  if (!raw) return makeMissingPoint("not_detected");

  const visibility = typeof raw.visibility === "number" ? raw.visibility : 0;
  const inFrame = raw.x >= 0 && raw.x <= 1 && raw.y >= 0 && raw.y <= 1;

  if (!inFrame) {
    return {
      x: raw.x,
      y: raw.y,
      visibility,
      status: "missing",
      reason: "out_of_frame",
    };
  }

  if (visibility >= OBSERVED_VISIBILITY_THRESHOLD) {
    return { x: raw.x, y: raw.y, visibility, status: "observed" };
  }

  if (visibility >= ESTIMATED_VISIBILITY_THRESHOLD) {
    return {
      x: raw.x,
      y: raw.y,
      visibility,
      status: "estimated",
      reason: "low_visibility",
    };
  }

  return {
    x: raw.x,
    y: raw.y,
    visibility,
    status: "missing",
    reason: "low_visibility",
  };
}

function selectPrimaryPose(poses: NormalizedLandmark[][]): NormalizedLandmark[] {
  if (poses.length === 1) return poses[0];

  // Pick the largest visible person by vertical bounding span
  let best = poses[0];
  let bestSpan = -1;
  for (const pose of poses) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const pt of pose) {
      if ((pt.visibility ?? 0) >= ESTIMATED_VISIBILITY_THRESHOLD) {
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
    }
    const span = maxY > minY ? maxY - minY : 0;
    if (span > bestSpan) {
      bestSpan = span;
      best = pose;
    }
  }
  return best;
}

function chooseVisibleSide(
  pose: NormalizedLandmark[],
  previousSide: "left" | "right" | null
): "left" | "right" {
  const leftScore =
    (pose[LM.LEFT_SHOULDER]?.visibility ?? 0) +
    (pose[LM.LEFT_HIP]?.visibility ?? 0) +
    (pose[LM.LEFT_KNEE]?.visibility ?? 0) +
    (pose[LM.LEFT_ANKLE]?.visibility ?? 0);
  const rightScore =
    (pose[LM.RIGHT_SHOULDER]?.visibility ?? 0) +
    (pose[LM.RIGHT_HIP]?.visibility ?? 0) +
    (pose[LM.RIGHT_KNEE]?.visibility ?? 0) +
    (pose[LM.RIGHT_ANKLE]?.visibility ?? 0);

  if (previousSide && Math.abs(leftScore - rightScore) < SIDE_SWITCH_HYSTERESIS) {
    return previousSide;
  }
  return leftScore >= rightScore ? "left" : "right";
}

function inferFacing(landmarks: FrameData["landmarks"]): "left" | "right" | "unknown" {
  if (
    landmarks.footIndex.status !== "missing" &&
    landmarks.heel.status !== "missing" &&
    Math.abs(landmarks.footIndex.x - landmarks.heel.x) > 0.01
  ) {
    return landmarks.footIndex.x > landmarks.heel.x ? "right" : "left";
  }
  if (
    landmarks.nose.status !== "missing" &&
    landmarks.ear.status !== "missing" &&
    Math.abs(landmarks.nose.x - landmarks.ear.x) > 0.01
  ) {
    return landmarks.nose.x > landmarks.ear.x ? "right" : "left";
  }
  return "unknown";
}

function unavailableBar(): BarTrackPoint {
  return {
    x: 0,
    y: 0,
    confidence: 0,
    status: "missing",
    source: "unavailable",
  };
}

function buildFrameData(
  frameIndex: number,
  mediaTimeSec: number,
  poses: NormalizedLandmark[][],
  previousSide: "left" | "right" | null
): { frame: FrameData; side: "left" | "right" | null } {
  if (poses.length === 0) {
    return {
      side: previousSide,
      frame: {
        frameIndex,
        mediaTimeSec,
        facing: "unknown",
        landmarks: {
          shoulder: makeMissingPoint("no_person_detected"),
          hip: makeMissingPoint("no_person_detected"),
          knee: makeMissingPoint("no_person_detected"),
          ankle: makeMissingPoint("no_person_detected"),
          heel: makeMissingPoint("no_person_detected"),
          footIndex: makeMissingPoint("no_person_detected"),
          ear: makeMissingPoint("no_person_detected"),
          nose: makeMissingPoint("no_person_detected"),
        },
        bar: unavailableBar(),
      },
    };
  }

  const pose = selectPrimaryPose(poses);
  const side = chooseVisibleSide(pose, previousSide);
  const isLeft = side === "left";

  const landmarks: FrameData["landmarks"] = {
    shoulder: classifyLandmark(pose[isLeft ? LM.LEFT_SHOULDER : LM.RIGHT_SHOULDER]),
    hip: classifyLandmark(pose[isLeft ? LM.LEFT_HIP : LM.RIGHT_HIP]),
    knee: classifyLandmark(pose[isLeft ? LM.LEFT_KNEE : LM.RIGHT_KNEE]),
    ankle: classifyLandmark(pose[isLeft ? LM.LEFT_ANKLE : LM.RIGHT_ANKLE]),
    heel: classifyLandmark(pose[isLeft ? LM.LEFT_HEEL : LM.RIGHT_HEEL]),
    footIndex: classifyLandmark(pose[isLeft ? LM.LEFT_FOOT_INDEX : LM.RIGHT_FOOT_INDEX]),
    ear: classifyLandmark(pose[isLeft ? LM.LEFT_EAR : LM.RIGHT_EAR]),
    nose: classifyLandmark(pose[LM.NOSE]),
  };

  return {
    side,
    frame: {
      frameIndex,
      mediaTimeSec,
      facing: inferFacing(landmarks),
      landmarks,
      bar: unavailableBar(),
    },
  };
}

function waitForMetadata(video: HTMLVideoElement, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PoseTrackerError("aborted", "Tracking cancelled."));
      return;
    }
    if (video.readyState >= 1 && video.videoWidth > 0 && Number.isFinite(video.duration)) {
      resolve();
      return;
    }

    const timeoutId = window.setTimeout(() => {
      cleanup();
      reject(
        new PoseTrackerError(
          "video_decode_failed",
          "Timed out waiting for video metadata. Try exporting the clip as standard H.264 MP4."
        )
      );
    }, 15_000);

    const onLoaded = () => {
      cleanup();
      if (video.videoWidth === 0 || video.videoHeight === 0 || !Number.isFinite(video.duration)) {
        reject(
          new PoseTrackerError(
            "video_decode_failed",
            "This video codec could not be decoded by your browser. Try exporting as standard H.264 MP4."
          )
        );
        return;
      }
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(
        new PoseTrackerError(
          "video_decode_failed",
          "Could not decode this video file. Please upload a valid MP4, MOV, or WebM video."
        )
      );
    };
    const onAbort = () => {
      cleanup();
      reject(new PoseTrackerError("aborted", "Tracking cancelled."));
    };
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    video.addEventListener("loadedmetadata", onLoaded);
    video.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort);
  });
}

function seekTo(video: HTMLVideoElement, timeSec: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PoseTrackerError("aborted", "Tracking cancelled."));
      return;
    }
    const timeoutId = window.setTimeout(() => {
      cleanup();
      reject(new PoseTrackerError("video_decode_failed", "Timed out seeking video frame."));
    }, 10_000);
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new PoseTrackerError("video_decode_failed", "Failed while seeking video frames."));
    };
    const onAbort = () => {
      cleanup();
      reject(new PoseTrackerError("aborted", "Tracking cancelled."));
    };
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort);
    video.currentTime = timeSec;
  });
}

/**
 * Extracts per-frame side-view landmarks in the browser using MediaPipe Pose Landmarker.
 * Uses requestVideoFrameCallback so timestamps match actual decoded VFR frames on mobile/9:16 clips,
 * with a documented seeked-event fallback for browsers without rVFC support.
 */
export async function trackVideoPose(
  videoUrl: string,
  onProgress: (progress: PoseTrackingProgress) => void,
  signal?: AbortSignal
): Promise<PoseTrackingResult> {
  onProgress({ stage: "loading_video", percent: 5 });

  const video = document.createElement("video") as VideoWithRVFC;
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  // Keep inside viewport with minimal size & non-zero opacity so browsers do not throttle rVFC
  video.style.position = "fixed";
  video.style.bottom = "0";
  video.style.right = "0";
  video.style.width = "2px";
  video.style.height = "2px";
  video.style.opacity = "0.01";
  video.style.pointerEvents = "none";
  video.style.zIndex = "-1";
  document.body.appendChild(video);

  let landmarker: PoseLandmarker | null = null;
  try {
    // Attach listeners BEFORE assigning src / calling load() to prevent blob metadata race
    const metadataPromise = waitForMetadata(video, signal);
    video.src = videoUrl;
    video.load();
    await metadataPromise;
    if (signal?.aborted) throw new PoseTrackerError("aborted", "Tracking cancelled.");

    const durationSec = video.duration;
    const width = video.videoWidth;
    const height = video.videoHeight;

    onProgress({ stage: "loading_model", percent: 15 });
    landmarker = await createFreshPoseLandmarker();
    if (signal?.aborted) throw new PoseTrackerError("aborted", "Tracking cancelled.");

    const frames: FrameData[] = [];
    const thumbnails: GrayscaleFrame[] = [];
    let previousSide: "left" | "right" | null = null;
    let personDetectedFrames = 0;
    let multiPersonFrames = 0;
    let zeroPersonFrames = 0;
    let lastTimestampMs = -1;
    let lastSampledMediaTime = -Infinity;
    const targetFps =
      durationSec < SHORT_CLIP_SEC ? TARGET_FPS_SHORT_CLIP : TARGET_FPS_LONG_CLIP;
    // 0.85x tolerance prevents 30fps / 29.97fps VFR deltas (~66.6ms) from aliasing past 1/15s (~66.67ms)
    const minIntervalSec = (1 / targetFps) * INTERVAL_ALIASING_TOLERANCE;

    // Reusable compact canvas to capture grayscale frames synced 1-to-1 with Pose frames
    const scale = Math.min(1, THUMBNAIL_MAX_SIDE / Math.max(width, height));
    const thumbW = Math.max(32, Math.round(width * scale));
    const thumbH = Math.max(32, Math.round(height * scale));
    const thumbCanvas = document.createElement("canvas");
    thumbCanvas.width = thumbW;
    thumbCanvas.height = thumbH;
    const thumbCtx = thumbCanvas.getContext("2d", { willReadFrequently: true });

    const captureGrayscale = (): GrayscaleFrame => {
      const gray = new Uint8Array(thumbW * thumbH);
      if (thumbCtx) {
        thumbCtx.drawImage(video, 0, 0, thumbW, thumbH);
        const rgba = thumbCtx.getImageData(0, 0, thumbW, thumbH).data;
        for (let p = 0, g = 0; p < rgba.length; p += 4, g += 1) {
          gray[g] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
        }
      }
      return { width: thumbW, height: thumbH, data: gray };
    };

    const processCurrentFrame = (mediaTimeSec: number) => {
      const rawTs = Math.round(mediaTimeSec * 1000);
      const tsMs = Math.max(lastTimestampMs + 1, rawTs);
      lastTimestampMs = tsMs;

      const result = landmarker!.detectForVideo(video, tsMs);
      const poses = result.landmarks ?? [];

      if (poses.length === 0) zeroPersonFrames += 1;
      else {
        personDetectedFrames += 1;
        if (poses.length > 1) multiPersonFrames += 1;
      }

      const built = buildFrameData(frames.length, mediaTimeSec, poses, previousSide);
      previousSide = built.side;
      frames.push(built.frame);
      thumbnails.push(captureGrayscale());

      const pct = Math.min(99, Math.round(20 + (mediaTimeSec / Math.max(durationSec, 0.1)) * 79));
      onProgress({ stage: "tracking", percent: pct, framesProcessed: frames.length });
    };

    let timingMethod: "requestVideoFrameCallback" | "seeked_fallback";

    if (typeof video.requestVideoFrameCallback === "function") {
      timingMethod = "requestVideoFrameCallback";
      video.currentTime = 0;
      video.playbackRate = durationSec <= 20 ? 1.0 : 1.5;

      await new Promise<void>((resolve, reject) => {
        let rvfcHandle: number | null = null;
        let finished = false;

        const cleanup = () => {
          finished = true;
          if (rvfcHandle !== null && video.cancelVideoFrameCallback) {
            video.cancelVideoFrameCallback(rvfcHandle);
          }
          video.pause();
          video.removeEventListener("ended", onEnded);
          video.removeEventListener("error", onError);
          signal?.removeEventListener("abort", onAbort);
        };

        const onEnded = () => {
          cleanup();
          resolve();
        };

        const onError = () => {
          cleanup();
          reject(new PoseTrackerError("video_decode_failed", "Playback error while sampling video."));
        };

        const onAbort = () => {
          cleanup();
          reject(new PoseTrackerError("aborted", "Tracking cancelled."));
        };

        const onFrame = (_now: DOMHighResTimeStamp, metadata: VideoFrameCallbackMetadata) => {
          if (finished) return;
          const mediaTime = metadata.mediaTime;
          if (mediaTime - lastSampledMediaTime >= minIntervalSec || frames.length === 0) {
            lastSampledMediaTime = mediaTime;
            try {
              processCurrentFrame(mediaTime);
            } catch (err) {
              cleanup();
              reject(err);
              return;
            }
          }
          if (!video.ended && !finished) {
            rvfcHandle = video.requestVideoFrameCallback!(onFrame);
          }
        };

        video.addEventListener("ended", onEnded);
        video.addEventListener("error", onError);
        signal?.addEventListener("abort", onAbort);

        rvfcHandle = video.requestVideoFrameCallback!(onFrame);
        video.play().catch((err) => {
          cleanup();
          reject(
            new PoseTrackerError(
              "video_decode_failed",
              `Browser blocked muted video decoding (${err instanceof Error ? err.message : "unknown"}).`
            )
          );
        });
      });
    } else {
      // Documented fallback for browsers without HTMLVideoElement.requestVideoFrameCallback
      timingMethod = "seeked_fallback";
      const step = 1 / FALLBACK_SAMPLE_FPS;
      for (let t = 0; t <= durationSec; t += step) {
        if (signal?.aborted) throw new PoseTrackerError("aborted", "Tracking cancelled.");
        await seekTo(video, Math.min(t, Math.max(0, durationSec - 0.01)), signal);
        processCurrentFrame(video.currentTime);
      }
    }

    if (personDetectedFrames === 0) {
      throw new PoseTrackerError(
        "no_person_detected",
        "No person was detected in this video. Make sure the lifter's full body is clearly visible from the side."
      );
    }

    // Backfill single-frame "unknown" facing gaps using video-wide majority direction
    let leftVotes = 0;
    let rightVotes = 0;
    for (const f of frames) {
      if (f.facing === "left") leftVotes += 1;
      else if (f.facing === "right") rightVotes += 1;
    }
    const majorityFacing: "left" | "right" | "unknown" =
      leftVotes === 0 && rightVotes === 0
        ? "unknown"
        : rightVotes >= leftVotes
          ? "right"
          : "left";
    if (majorityFacing !== "unknown") {
      for (const f of frames) {
        if (f.facing === "unknown") {
          f.facing = majorityFacing;
        }
      }
    }

    const fpsEstimate =
      durationSec > 0 ? Number((frames.length / durationSec).toFixed(1)) : targetFps;

    onProgress({ stage: "ready", percent: 100, framesProcessed: frames.length });

    return {
      frames,
      thumbnails,
      durationSec,
      width,
      height,
      fpsEstimate,
      timingMethod,
      personDetectedFrames,
      multiPersonFrames,
      zeroPersonFrames,
    };
  } finally {
    landmarker?.close();
    video.pause();
    video.src = "";
    video.load();
    video.remove();
  }
}
