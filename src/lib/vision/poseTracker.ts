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
 * Engineering heuristics for landmark provenance classification & frame sampling.
 * NOTE: These are computer-vision heuristics, NOT reference PDF rules.
 */
const OBSERVED_VISIBILITY_THRESHOLD = 0.65; // engineering heuristic (strict observed gate)
const ESTIMATED_VISIBILITY_THRESHOLD = 0.3; // engineering heuristic
const TARGET_FPS_SHORT_CLIP = 15; // engineering heuristic: deterministic stepped-seek sampling for clips < 15s (every 2nd frame on 30fps video)
const TARGET_FPS_LONG_CLIP = 12; // engineering heuristic: stepped-seek sampling for clips >= 15s
const SHORT_CLIP_SEC = 15; // engineering heuristic
const END_CAP_MARGIN_SEC = 0.04; // engineering heuristic: stay just inside durationSec so final seek decodes cleanly
const MIN_DISTINCT_FRAME_GAP_SEC = 0.005; // engineering heuristic: skip duplicate decoded frames on VFR/trailing seeks
const UI_YIELD_EVERY_N_FRAMES = 4; // engineering heuristic: keep progress UI responsive during stepped inference
const THUMBNAIL_MIN_WIDTH = 180; // engineering heuristic: keep inner plate-hub patch well-resolved
const THUMBNAIL_MAX_WIDTH = 240; // engineering heuristic: cap memory & template search cost
const MAX_IMAGE_MODE_RETRIES = 14; // engineering heuristic: cap IMAGE-mode fallback retries per clip

const MEDIAPIPE_WASM_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm";
// Heavy model handles severe upper-body / head plate occlusion markedly better than Lite/Full
const POSE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task";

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
  timingMethod: "stepped_seek" | "requestVideoFrameCallback" | "seeked_fallback";
  personDetectedFrames: number;
  multiPersonFrames: number;
  zeroPersonFrames: number;
  frontalViewRatio: number; // [0, 1] fraction of valid frames whose shoulder/hip horizontal spread looks front/rear rather than side profile
}

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: DOMHighResTimeStamp, metadata: VideoFrameCallbackMetadata) => void
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

type WasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;

let cachedVision: WasmFileset | null = null;

async function createFreshPoseLandmarker(
  runningMode: "VIDEO" | "IMAGE"
): Promise<PoseLandmarker> {
  try {
    if (!cachedVision) {
      cachedVision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
    }
    const common = {
      runningMode,
      numPoses: 2, // Detect multi-person frames honestly without crashing
      minPoseDetectionConfidence: runningMode === "IMAGE" ? 0.35 : 0.4,
      minPosePresenceConfidence: runningMode === "IMAGE" ? 0.35 : 0.4,
      minTrackingConfidence: 0.3, // engineering heuristic: reduce transient 1-frame drops while keeping observed gate strict
    };
    try {
      return await PoseLandmarker.createFromOptions(cachedVision, {
        baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate: "GPU" },
        ...common,
      });
    } catch {
      return await PoseLandmarker.createFromOptions(cachedVision, {
        baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate: "CPU" },
        ...common,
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

/** Triggers WebGL shader compilation before capture starts so neither VIDEO nor IMAGE mode stalls mid-clip */
function warmupLandmarker(landmarker: PoseLandmarker, mode: "VIDEO" | "IMAGE"): void {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, 64, 64);
  }
  try {
    if (mode === "VIDEO") {
      landmarker.detectForVideo(canvas, 0);
    } else {
      landmarker.detect(canvas);
    }
  } catch {
    // Warm-up failure is non-fatal; actual video frames will still run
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

/**
 * Locks a single near-side ("left" or "right") across the entire video using standing-frame
 * majority visibility, preventing mid-rep near-side <-> far-side swaps when plates occlude shoulders.
 */
function lockVideoSide(rawPoses: Array<NormalizedLandmark[] | null>): "left" | "right" {
  const validWithHip = rawPoses
    .filter((p): p is NormalizedLandmark[] => p !== null)
    .map((p) => {
      const avgHipY =
        ((p[LM.LEFT_HIP]?.y ?? 0.5) + (p[LM.RIGHT_HIP]?.y ?? 0.5)) * 0.5;
      return { pose: p, hipY: avgHipY };
    });

  if (validWithHip.length === 0) return "left";

  // Prefer the upper 40% of hip-Y frames (standing frames where legs don't overlap as tightly)
  const sorted = [...validWithHip].sort((a, b) => a.hipY - b.hipY);
  const standingSlice = sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.4)));

  let leftSum = 0;
  let rightSum = 0;
  for (const { pose } of standingSlice) {
    leftSum +=
      (pose[LM.LEFT_SHOULDER]?.visibility ?? 0) +
      (pose[LM.LEFT_HIP]?.visibility ?? 0) +
      (pose[LM.LEFT_KNEE]?.visibility ?? 0) +
      (pose[LM.LEFT_ANKLE]?.visibility ?? 0);
    rightSum +=
      (pose[LM.RIGHT_SHOULDER]?.visibility ?? 0) +
      (pose[LM.RIGHT_HIP]?.visibility ?? 0) +
      (pose[LM.RIGHT_KNEE]?.visibility ?? 0) +
      (pose[LM.RIGHT_ANKLE]?.visibility ?? 0);
  }
  return leftSum >= rightSum ? "left" : "right";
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

function buildFrameFromPose(
  frameIndex: number,
  mediaTimeSec: number,
  pose: NormalizedLandmark[] | null,
  lockedSide: "left" | "right"
): FrameData {
  if (!pose) {
    return {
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
    };
  }

  const isLeft = lockedSide === "left";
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
    frameIndex,
    mediaTimeSec,
    facing: inferFacing(landmarks),
    landmarks,
    bar: unavailableBar(),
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

function waitForFirstFrame(video: HTMLVideoElement, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PoseTrackerError("aborted", "Tracking cancelled."));
      return;
    }
    if (video.readyState >= 2) {
      resolve();
      return;
    }
    const timeoutId = window.setTimeout(() => {
      cleanup();
      reject(
        new PoseTrackerError(
          "video_decode_failed",
          "Timed out decoding first video frame. Try exporting the clip as standard H.264 MP4."
        )
      );
    }, 15_000);
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new PoseTrackerError("video_decode_failed", "Failed decoding initial video frame."));
    };
    const onAbort = () => {
      cleanup();
      reject(new PoseTrackerError("aborted", "Tracking cancelled."));
    };
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("canplay", onReady);
      video.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    video.addEventListener("loadeddata", onReady);
    video.addEventListener("canplay", onReady);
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
    const clamped = Math.max(0, timeSec);
    // Browsers do not fire `seeked` if currentTime is already at the requested position
    if (Math.abs(video.currentTime - clamped) < 1e-4 && video.readyState >= 2) {
      resolve();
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
    video.currentTime = clamped;
  });
}

/**
 * Extracts per-frame side-view landmarks in the browser using MediaPipe Pose Landmarker (Heavy).
 * - Warms up both VIDEO and IMAGE WebGL shaders before capture starts.
 * - Uses deterministic paused stepped-seek sampling so heavy inference can never race playback
 *   to `ended` and truncate the end of the clip, while recording decoded `video.currentTime`.
 * - Retries isolated 0-pose dropouts via IMAGE-mode detector when the previous frame had a person.
 * - Locks near-side (left vs. right) and majority facing video-wide.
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
  video.style.position = "fixed";
  video.style.bottom = "0";
  video.style.right = "0";
  video.style.width = "2px";
  video.style.height = "2px";
  video.style.opacity = "0.01";
  video.style.pointerEvents = "none";
  video.style.zIndex = "-1";
  document.body.appendChild(video);

  let videoLandmarker: PoseLandmarker | null = null;
  let imageLandmarker: PoseLandmarker | null = null;

  try {
    const metadataPromise = waitForMetadata(video, signal);
    const firstFramePromise = waitForFirstFrame(video, signal);
    video.src = videoUrl;
    video.load();
    await metadataPromise;
    await firstFramePromise;
    if (signal?.aborted) throw new PoseTrackerError("aborted", "Tracking cancelled.");

    const durationSec = video.duration;
    const width = video.videoWidth;
    const height = video.videoHeight;

    onProgress({ stage: "loading_model", percent: 15 });
    videoLandmarker = await createFreshPoseLandmarker("VIDEO");
    if (signal?.aborted) throw new PoseTrackerError("aborted", "Tracking cancelled.");
    warmupLandmarker(videoLandmarker, "VIDEO");

    // Pre-create and warm up IMAGE landmarker for isolated 0-pose dropout retries
    imageLandmarker = await createFreshPoseLandmarker("IMAGE");
    if (signal?.aborted) throw new PoseTrackerError("aborted", "Tracking cancelled.");
    warmupLandmarker(imageLandmarker, "IMAGE");

    const rawRecords: Array<{
      mediaTimeSec: number;
      pose: NormalizedLandmark[] | null;
    }> = [];
    const thumbnails: GrayscaleFrame[] = [];

    let personDetectedFrames = 0;
    let multiPersonFrames = 0;
    let zeroPersonFrames = 0;
    let prevHadPerson = false;
    let imageRetriesUsed = 0;
    let lastTimestampMs = 0; // 0 was used by warmupLandmarker
    let lastSampledMediaTime = -Infinity;

    const targetFps =
      durationSec < SHORT_CLIP_SEC ? TARGET_FPS_SHORT_CLIP : TARGET_FPS_LONG_CLIP;

    // Keep working width ~180-240px so inner plate-hub tracking patches have sufficient pixel detail
    const thumbW = Math.max(THUMBNAIL_MIN_WIDTH, Math.min(THUMBNAIL_MAX_WIDTH, width));
    const thumbH = Math.max(32, Math.round((height / Math.max(1, width)) * thumbW));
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
      const rawTs = Math.round(mediaTimeSec * 1000) + 1;
      const tsMs = Math.max(lastTimestampMs + 1, rawTs);
      lastTimestampMs = tsMs;

      let poses = videoLandmarker!.detectForVideo(video, tsMs).landmarks ?? [];

      // Targeted single-frame IMAGE-mode retry ONLY on isolated 0-pose dropouts after a valid frame
      if (
        poses.length === 0 &&
        prevHadPerson &&
        imageLandmarker &&
        imageRetriesUsed < MAX_IMAGE_MODE_RETRIES
      ) {
        imageRetriesUsed += 1;
        poses = imageLandmarker.detect(video).landmarks ?? [];
      }

      let selected: NormalizedLandmark[] | null = null;
      if (poses.length === 0) {
        zeroPersonFrames += 1;
        prevHadPerson = false;
      } else {
        personDetectedFrames += 1;
        prevHadPerson = true;
        if (poses.length > 1) multiPersonFrames += 1;
        selected = selectPrimaryPose(poses);
      }

      rawRecords.push({ mediaTimeSec, pose: selected });
      thumbnails.push(captureGrayscale());

      const pct = Math.min(99, Math.round(20 + (mediaTimeSec / Math.max(durationSec, 0.1)) * 79));
      onProgress({ stage: "tracking", percent: pct, framesProcessed: rawRecords.length });
    };

    // Deterministic paused stepped-seek loop: guarantees complete coverage through durationSec
    // regardless of GPU/CPU inference speed (fixes premature `ended` truncation under heavy model).
    const timingMethod: PoseTrackingResult["timingMethod"] = "stepped_seek";
    video.pause();
    const stepSec = 1 / targetFps;
    const endCapSec = Math.max(0, durationSec - END_CAP_MARGIN_SEC);
    const targetTimes: number[] = [];
    for (let t = 0; t < endCapSec; t += stepSec) {
      targetTimes.push(t);
    }
    if (
      targetTimes.length === 0 ||
      endCapSec - targetTimes[targetTimes.length - 1] > MIN_DISTINCT_FRAME_GAP_SEC
    ) {
      targetTimes.push(endCapSec);
    }

    for (let i = 0; i < targetTimes.length; i += 1) {
      if (signal?.aborted) throw new PoseTrackerError("aborted", "Tracking cancelled.");
      await seekTo(video, targetTimes[i], signal);
      if (signal?.aborted) throw new PoseTrackerError("aborted", "Tracking cancelled.");

      const decodedTime = Number.isFinite(video.currentTime) ? video.currentTime : targetTimes[i];
      if (
        rawRecords.length > 0 &&
        decodedTime - lastSampledMediaTime < MIN_DISTINCT_FRAME_GAP_SEC
      ) {
        continue;
      }
      lastSampledMediaTime = decodedTime;
      processCurrentFrame(decodedTime);

      if ((i + 1) % UI_YIELD_EVERY_N_FRAMES === 0) {
        await new Promise<void>((r) => window.setTimeout(r, 0));
      }
    }

    if (personDetectedFrames === 0) {
      throw new PoseTrackerError(
        "no_person_detected",
        "No person was detected in this video. Make sure the lifter's full body is clearly visible from the side."
      );
    }

    // Pass 2: Build FrameData[] with video-wide locked near-side & majority facing backfill
    const lockedSide = lockVideoSide(rawRecords.map((r) => r.pose));
    const frames = rawRecords.map((rec, i) =>
      buildFrameFromPose(i, rec.mediaTimeSec, rec.pose, lockedSide)
    );

    // Compute frontal/rear view geometry ratio from raw 33-landmark bilateral shoulder & hip spread
    // Engineering heuristics: in true side view, left/right shoulders & hips overlap horizontally;
    // in front/rear view, horizontal shoulder spread exceeds ~0.58x torso height or hip spread > ~0.45x.
    const FRONTAL_SHOULDER_SPREAD_RATIO = 0.58; // engineering heuristic
    const FRONTAL_HIP_SPREAD_RATIO = 0.45; // engineering heuristic
    let geometryCheckedFrames = 0;
    let frontalGeometryFrames = 0;
    for (const rec of rawRecords) {
      const p = rec.pose;
      if (!p) continue;
      const lSh = p[LM.LEFT_SHOULDER];
      const rSh = p[LM.RIGHT_SHOULDER];
      const lHip = p[LM.LEFT_HIP];
      const rHip = p[LM.RIGHT_HIP];
      if (!lSh || !rSh || !lHip || !rHip) continue;
      const avgShX = (lSh.x + rSh.x) * 0.5;
      const avgShY = (lSh.y + rSh.y) * 0.5;
      const avgHipX = (lHip.x + rHip.x) * 0.5;
      const avgHipY = (lHip.y + rHip.y) * 0.5;
      const torsoPx = Math.hypot((avgShX - avgHipX) * width, (avgShY - avgHipY) * height);
      if (torsoPx < 20) continue;
      geometryCheckedFrames += 1;
      const shSpreadPx = Math.abs(lSh.x - rSh.x) * width;
      const hipSpreadPx = Math.abs(lHip.x - rHip.x) * width;
      if (
        shSpreadPx / torsoPx > FRONTAL_SHOULDER_SPREAD_RATIO ||
        hipSpreadPx / torsoPx > FRONTAL_HIP_SPREAD_RATIO
      ) {
        frontalGeometryFrames += 1;
      }
    }
    const frontalViewRatio =
      geometryCheckedFrames > 0
        ? Number((frontalGeometryFrames / geometryCheckedFrames).toFixed(3))
        : 0;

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
        if (f.facing === "unknown") f.facing = majorityFacing;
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
      frontalViewRatio,
    };
  } finally {
    videoLandmarker?.close();
    imageLandmarker?.close();
    video.pause();
    video.src = "";
    video.load();
    video.remove();
  }
}
