import { describe, expect, it } from "vitest";
import type { BarTrackPoint, FrameData, LandmarkPoint } from "@/lib/types";
import {
  computeBarHipCorrelation,
  isAutoBarTrackInvalid,
  smoothBarTrack,
} from "@/lib/vision/barTracker";
import {
  computeBackAngleDeg,
  computeInteriorAngleDeg,
  computeVideoMetrics,
  flagAnatomicalScaleCollapse,
} from "@/lib/vision/repSegmenter";

function pt(
  x: number,
  y: number,
  status: LandmarkPoint["status"] = "observed",
  reason?: string
): LandmarkPoint {
  return {
    x,
    y,
    visibility: status === "observed" ? 0.95 : status === "estimated" ? 0.5 : 0.1,
    status,
    reason,
  };
}

function generateSquatSequence(options: {
  repBottomDepthOffsets: number[]; // hip.y - knee.y at bottom in pixels (>0 below parallel)
  fps?: number;
  width?: number;
  height?: number;
  noiseAmp?: number;
  trailingPartial?: boolean;
  includeBar?: boolean;
  barForwardOffsetPx?: number;
  barHorizontalDriftPx?: number;
  barOutlierFrameOffset?: number;
  missingKneeAtBottomRep1?: boolean;
  estimatedShoulder?: boolean;
  estimatedHead?: boolean;
  invertHead?: boolean;
  dropoutFramesAtRep1?: number[]; // absolute frame indices to blank as 0-person dropouts
  cameraTiltPerRepHeelPx?: number; // simulate camera shift between reps
  rep2HeelLiftPx?: number;
}): { frames: FrameData[]; bars: BarTrackPoint[]; expectedBottomTimes: number[] } {
  const fps = options.fps ?? 15;
  const width = options.width ?? 1000;
  const height = options.height ?? 1000;
  const kneeY = 650;
  const ankleY = 850;
  const standingHipY = 420;
  const thighLen = 230;
  const footLen = 120;
  const heelX = 440;
  const toeX = heelX + footLen; // midfoot = 500
  const dropoutSet = new Set(options.dropoutFramesAtRep1 ?? []);

  const frames: FrameData[] = [];
  const bars: BarTrackPoint[] = [];
  const expectedBottomTimes: number[] = [];

  let frameIdx = 0;

  const pushFrame = (hipY: number, phaseProgress: number, repIndex: number, isBottom: boolean) => {
    const t = frameIdx / fps;
    const isDropped = dropoutSet.has(frameIdx);

    if (isDropped) {
      const missingBar: BarTrackPoint = {
        x: 0,
        y: 0,
        confidence: 0,
        status: "missing",
        source: options.includeBar ? "auto_plate" : "unavailable",
      };
      bars.push(missingBar);
      frames.push({
        frameIndex: frameIdx,
        mediaTimeSec: t,
        facing: "unknown",
        landmarks: {
          shoulder: pt(0, 0, "missing", "no_person_detected"),
          hip: pt(0, 0, "missing", "no_person_detected"),
          knee: pt(0, 0, "missing", "no_person_detected"),
          ankle: pt(0, 0, "missing", "no_person_detected"),
          heel: pt(0, 0, "missing", "no_person_detected"),
          footIndex: pt(0, 0, "missing", "no_person_detected"),
          ear: pt(0, 0, "missing", "no_person_detected"),
          nose: pt(0, 0, "missing", "no_person_detected"),
        },
        bar: missingBar,
      });
      if (isBottom) expectedBottomTimes.push(t);
      frameIdx += 1;
      return;
    }

    const noise = options.noiseAmp ? Math.sin(frameIdx * 2.7) * options.noiseAmp : 0;
    const noisyHipY = hipY + noise;

    const backDeg = 85 - 40 * phaseProgress;
    const backRad = (backDeg * Math.PI) / 180;
    const torsoLen = 260;
    const kneeX = 500 + 60 * phaseProgress;
    // Keep femur anatomically rigid (~thighLen) during clean synthetic squats
    const dyThigh = kneeY - noisyHipY;
    const dxThigh = Math.sqrt(Math.max(0, thighLen * thighLen - dyThigh * dyThigh));
    const hipX = kneeX - Math.max(40, dxThigh * (0.95 - 0.05 * phaseProgress));
    const shoulderX = hipX + Math.cos(backRad) * torsoLen;
    const shoulderY = noisyHipY - Math.sin(backRad) * torsoLen;

    const kneeStatus: LandmarkPoint["status"] =
      options.missingKneeAtBottomRep1 && repIndex === 0 && isBottom ? "missing" : "observed";
    const shoulderStatus: LandmarkPoint["status"] = options.estimatedShoulder
      ? "estimated"
      : "observed";
    const headStatus: LandmarkPoint["status"] = options.estimatedHead ? "estimated" : "observed";

    const outlier =
      options.barOutlierFrameOffset && frameIdx === 20 ? options.barOutlierFrameOffset : 0;
    const barX =
      500 +
      (options.barForwardOffsetPx ?? 0) +
      Math.sin(phaseProgress * Math.PI) * (options.barHorizontalDriftPx ?? 0) +
      outlier;
    const barY = shoulderY + 10;

    const bar: BarTrackPoint = options.includeBar
      ? {
          x: barX / width,
          y: barY / height,
          radiusNorm: 0.08,
          confidence: outlier ? 0.52 : 0.88,
          status: outlier ? "estimated" : "observed",
          source: "auto_plate",
        }
      : { x: 0, y: 0, confidence: 0, status: "missing", source: "unavailable" };

    const repTiltShift =
      options.cameraTiltPerRepHeelPx && repIndex >= 1 ? options.cameraTiltPerRepHeelPx : 0;
    const heelLift =
      options.rep2HeelLiftPx && repIndex === 1 && isBottom ? options.rep2HeelLiftPx : 0;
    const heelY = 880 + repTiltShift - heelLift;

    const noseX = options.invertHead ? shoulderX - 30 : shoulderX + 55;

    bars.push(bar);
    frames.push({
      frameIndex: frameIdx,
      mediaTimeSec: t,
      facing: "right",
      landmarks: {
        shoulder: pt(
          shoulderX / width,
          shoulderY / height,
          shoulderStatus,
          options.estimatedShoulder ? "occluded_by_plate" : undefined
        ),
        hip: pt(hipX / width, noisyHipY / height),
        knee: pt(kneeX / width, kneeY / height, kneeStatus),
        ankle: pt(485 / width, ankleY / height),
        heel: pt(heelX / width, heelY / height),
        footIndex: pt(toeX / width, (880 + repTiltShift) / height),
        ear: pt((shoulderX + 20) / width, (shoulderY - 50) / height, headStatus),
        nose: pt(noseX / width, (shoulderY - 40) / height, headStatus),
      },
      bar,
    });

    if (isBottom) expectedBottomTimes.push(t);
    frameIdx += 1;
  };

  for (let i = 0; i < 10; i += 1) pushFrame(standingHipY, 0, -1, false);

  options.repBottomDepthOffsets.forEach((depthOffsetPx, repIdx) => {
    const targetBottomHipY = kneeY + depthOffsetPx;
    const stepsPerHalf = 15;

    for (let s = 1; s < stepsPerHalf; s += 1) {
      const p = s / stepsPerHalf;
      const eased = 0.5 - 0.5 * Math.cos(p * Math.PI);
      pushFrame(standingHipY + (targetBottomHipY - standingHipY) * eased, eased, repIdx, false);
    }
    pushFrame(targetBottomHipY, 1, repIdx, true);
    for (let s = 1; s <= stepsPerHalf; s += 1) {
      const p = s / stepsPerHalf;
      const eased = 0.5 + 0.5 * Math.cos(p * Math.PI);
      pushFrame(standingHipY + (targetBottomHipY - standingHipY) * eased, eased, repIdx, false);
    }
    for (let i = 0; i < 8; i += 1) pushFrame(standingHipY, 0, repIdx, false);
  });

  if (options.trailingPartial) {
    for (let s = 1; s <= 12; s += 1) {
      const p = s / 12;
      pushFrame(standingHipY + thighLen * 0.6 * p, p * 0.6, 99, false);
    }
  }

  return { frames, bars, expectedBottomTimes };
}

describe("diagnostic angles (Ref p. 9, Figure 2-5)", () => {
  it("computes exact 45 deg back angle, 90 deg hip angle, and 90 deg knee angle including portrait 9:16 scaling", () => {
    const w = 720;
    const h = 1280;
    const hip = pt(360 / w, 640 / h);
    const shoulder = pt(460 / w, 540 / h);
    expect(computeBackAngleDeg(shoulder, hip, w, h)).toBe(45);

    const knee = pt(460 / w, 740 / h);
    expect(computeInteriorAngleDeg(shoulder, hip, knee, w, h)).toBe(90);

    const ankle = pt(360 / w, 840 / h);
    expect(computeInteriorAngleDeg(hip, knee, ankle, w, h)).toBe(90);
  });

  it("returns null when any contributing landmark is missing", () => {
    const missing = pt(0, 0, "missing", "out_of_frame");
    const ok = pt(0.5, 0.5, "observed");
    expect(computeBackAngleDeg(missing, ok, 1000, 1000)).toBeNull();
    expect(computeInteriorAngleDeg(ok, ok, missing, 1000, 1000)).toBeNull();
  });
});

describe("computeVideoMetrics (rep segmentation, depth honesty, bar metrics)", () => {
  it("segments 3 noisy reps, filters single-frame bar outliers, and ignores an incomplete trailing dip", () => {
    const { frames, bars, expectedBottomTimes } = generateSquatSequence({
      repBottomDepthOffsets: [45, 50, 40],
      noiseAmp: 4,
      trailingPartial: true,
      includeBar: true,
      barForwardOffsetPx: 12,
      barHorizontalDriftPx: 30,
      barOutlierFrameOffset: 120, // huge single-frame spike that should be filtered out
    });

    const metrics = computeVideoMetrics({
      videoId: "test-3reps",
      frames,
      barTrack: smoothBarTrack(bars),
      durationSec: frames.length / 15,
      width: 1000,
      height: 1000,
      fpsEstimate: 15,
    });

    expect(metrics.reps).toHaveLength(3);
    metrics.reps.forEach((rep, idx) => {
      expect(rep.repNumber).toBe(idx + 1);
      expect(Math.abs(rep.bottomTimeSec - expectedBottomTimes[idx])).toBeLessThanOrEqual(0.14);
      expect(rep.depthDeltaNorm!).toBeGreaterThan(0.1);
      expect(rep.depthBorderline).toBe(false);
      expect(rep.backAngleBottomDeg).toBeCloseTo(45, 0);
      expect(rep.barTrackStatus).toBe("observed");
      // Outlier spike (+120px = +1.0x foot) must be suppressed so drift stays near 0.25
      expect(rep.barHorizontalDriftFootRatio!).toBeLessThan(0.4);
      expect(rep.barMidfootOffsetFootRatio!).toBeGreaterThan(0.1);
      expect(rep.barVerticalDisplacementNorm!).toBeGreaterThan(0.2);
    });
    expect(metrics.quality.passesQualityGate).toBe(true);
  });

  it("detects both reps even across a 4-frame pose dropout gap near Rep 1 and flags low_fps below 12 fps", () => {
    const { frames, bars } = generateSquatSequence({
      repBottomDepthOffsets: [35, 45],
      fps: 15,
      dropoutFramesAtRep1: [22, 23, 25, 26],
      includeBar: false,
    });

    const mLow = computeVideoMetrics({
      videoId: "test-dropout-low",
      frames,
      barTrack: bars,
      durationSec: frames.length / 15,
      width: 1000,
      height: 1000,
      fpsEstimate: 10.5, // < 12 fps -> low_fps warning
    });
    expect(mLow.reps).toHaveLength(2);
    expect(mLow.quality.framingIssues.some((issue) => issue.startsWith("low_fps:"))).toBe(true);

    // 14.7 fps (normal half-rate 30fps) should NOT trigger a false low_fps warning
    const mNormal = computeVideoMetrics({
      videoId: "test-dropout-normal",
      frames,
      barTrack: bars,
      durationSec: frames.length / 15,
      width: 1000,
      height: 1000,
      fpsEstimate: 14.7,
    });
    expect(mNormal.quality.framingIssues.some((issue) => issue.startsWith("low_fps:"))).toBe(false);
  });

  it("detects bottom-frame anatomical scale collapse, downgrades landmarks, flags depthBorderline, anchors foot, and omits heelLiftNorm", () => {
    const { frames, bars } = generateSquatSequence({
      repBottomDepthOffsets: [40],
      includeBar: true,
    });

    // Simulate BlazePose bottom scale collapse across the bottom frames (23..25):
    // shrink torso >35% and shrink foot >40% while keeping hip deepest so Rep 1 bottom hits the collapsed frame
    for (const idx of [23, 24, 25]) {
      const bf = frames[idx];
      bf.landmarks.shoulder = pt(bf.landmarks.hip.x + 0.05, bf.landmarks.hip.y - 0.13, "observed");
      bf.landmarks.heel = pt(0.45, 0.83, "observed");
      bf.landmarks.footIndex = pt(0.51, 0.83, "observed");
    }

    const flagged = flagAnatomicalScaleCollapse(frames, 1000, 1000);
    expect(flagged[24].landmarks.hip.status).toBe("estimated");
    expect(flagged[24].landmarks.hip.reason).toBe("anatomical_scale_collapse");
    expect(flagged[24].landmarks.heel.status).toBe("estimated");

    const metrics = computeVideoMetrics({
      videoId: "test-collapse",
      frames: flagged,
      barTrack: bars,
      durationSec: frames.length / 15,
      width: 1000,
      height: 1000,
      fpsEstimate: 15,
    });

    expect(metrics.reps).toHaveLength(1);
    const rep = metrics.reps[0];
    expect(rep.depthBorderline).toBe(true);
    expect(rep.heelLiftNorm).toBeNull();
    expect(rep.bottomLandmarkStatuses.hip).toBe("estimated");
    expect(rep.uncertainties.some((u) => u.toLowerCase().includes("scale collapse"))).toBe(true);
    expect(rep.uncertainties.some((u) => u.toLowerCase().includes("anchored midfoot"))).toBe(true);
  });

  it("rejects auto bar tracks uncorrelated with vertical hip motion (e.g. stationary rack post)", () => {
    const { frames } = generateSquatSequence({
      repBottomDepthOffsets: [45, 45],
      includeBar: false,
    });

    // Background rack post drifting erratically / uncorrelated with squat depth
    const bogusRackTrack: BarTrackPoint[] = frames.map((f, i) => ({
      x: 0.46,
      y: 0.52 + (i % 7 === 0 ? 0.04 : -0.02),
      radiusNorm: 0.14,
      confidence: 0.78,
      status: "observed",
      source: "auto_plate",
    }));

    const corr = computeBarHipCorrelation(frames, bogusRackTrack);
    expect(corr).not.toBeNull();
    expect(corr!).toBeLessThan(0.5);
    expect(isAutoBarTrackInvalid(frames, bogusRackTrack)).toBe(true);

    // Properly correlated bar track moving vertically with hip should pass
    const goodTrack: BarTrackPoint[] = frames.map((f) => ({
      x: 0.5,
      y: Math.max(0.1, f.landmarks.hip.y - 0.18),
      radiusNorm: 0.15,
      confidence: 0.85,
      status: "observed",
      source: "auto_plate",
    }));
    expect(computeBarHipCorrelation(frames, goodTrack)!).toBeGreaterThan(0.9);
    expect(isAutoBarTrackInvalid(frames, goodTrack)).toBe(false);
  });

  it("anchors heelLiftNorm per rep so camera shift between reps does not cause false heel lift", () => {
    const { frames, bars } = generateSquatSequence({
      repBottomDepthOffsets: [40, 40],
      cameraTiltPerRepHeelPx: -30, // camera shifted up 30px before Rep 2
      rep2HeelLiftPx: 0, // lifter's heel stayed flat during Rep 2
    });

    const metrics = computeVideoMetrics({
      videoId: "test-per-rep-heel",
      frames,
      barTrack: bars,
      durationSec: frames.length / 15,
      width: 1000,
      height: 1000,
      fpsEstimate: 15,
    });

    expect(metrics.reps).toHaveLength(2);
    expect(Math.abs(metrics.reps[0].heelLiftNorm!)).toBeLessThan(0.05);
    expect(Math.abs(metrics.reps[1].heelLiftNorm!)).toBeLessThan(0.05);
  });

  it("returns null headTiltDeg when ear/nose are estimated (occluded) or inverted", () => {
    const estimatedRun = generateSquatSequence({
      repBottomDepthOffsets: [40],
      estimatedHead: true,
    });
    const mEst = computeVideoMetrics({
      frames: estimatedRun.frames,
      barTrack: estimatedRun.bars,
      durationSec: estimatedRun.frames.length / 15,
      width: 1000,
      height: 1000,
      fpsEstimate: 15,
    });
    expect(mEst.reps[0].headTiltDeg).toBeNull();
    expect(mEst.reps[0].uncertainties.some((u) => u.toLowerCase().includes("head tilt"))).toBe(true);

    const invertedRun = generateSquatSequence({
      repBottomDepthOffsets: [40],
      invertHead: true,
    });
    const mInv = computeVideoMetrics({
      frames: invertedRun.frames,
      barTrack: invertedRun.bars,
      durationSec: invertedRun.frames.length / 15,
      width: 1000,
      height: 1000,
      fpsEstimate: 15,
    });
    expect(mInv.reps[0].headTiltDeg).toBeNull();
    expect(mInv.reps[0].uncertainties.some((u) => u.toLowerCase().includes("inverted"))).toBe(true);
  });

  it("flags borderline-near-parallel depth and propagates missing/estimated landmark uncertainty", () => {
    const { frames, bars } = generateSquatSequence({
      repBottomDepthOffsets: [5, -60],
      includeBar: false,
      estimatedShoulder: true,
    });

    const metrics = computeVideoMetrics({
      videoId: "test-borderline",
      frames,
      barTrack: bars,
      durationSec: frames.length / 15,
      width: 1000,
      height: 1000,
      fpsEstimate: 15,
    });

    expect(metrics.reps).toHaveLength(2);
    expect(metrics.reps[0].depthBorderline).toBe(true);
    expect(metrics.reps[0].bottomLandmarkStatuses.shoulder).toBe("estimated");
    expect(metrics.reps[0].barTrackStatus).toBe("missing");
    expect(metrics.reps[0].barHorizontalDriftFootRatio).toBeNull();
    expect(metrics.reps[0].uncertainties.some((u) => u.toLowerCase().includes("borderline"))).toBe(true);
    expect(metrics.reps[0].uncertainties.some((u) => u.toLowerCase().includes("occluded_by_plate"))).toBe(true);

    expect(metrics.reps[1].depthDeltaNorm!).toBeLessThan(-0.15);
    expect(metrics.reps[1].depthBorderline).toBe(false);
  });

  it("propagates null depth and knee angle when knee is missing at bottom", () => {
    const { frames, bars } = generateSquatSequence({
      repBottomDepthOffsets: [40],
      missingKneeAtBottomRep1: true,
    });

    const metrics = computeVideoMetrics({
      videoId: "test-missing-knee",
      frames,
      barTrack: bars,
      durationSec: frames.length / 15,
      width: 1000,
      height: 1000,
      fpsEstimate: 15,
    });

    expect(metrics.reps).toHaveLength(1);
    expect(metrics.reps[0].depthDeltaNorm).toBeNull();
    expect(metrics.reps[0].kneeAngleBottomDeg).toBeNull();
    expect(metrics.reps[0].hipAngleBottomDeg).toBeNull();
    expect(metrics.reps[0].backAngleBottomDeg).not.toBeNull();
  });
});
