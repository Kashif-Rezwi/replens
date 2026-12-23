import { describe, expect, it } from "vitest";
import type { BarTrackPoint, FrameData, LandmarkPoint } from "@/lib/types";
import { applyPlateOcclusion } from "@/lib/vision/occlusion";

function pt(
  x: number,
  y: number,
  status: LandmarkPoint["status"] = "observed",
  visibility = 0.95
): LandmarkPoint {
  return { x, y, visibility, status };
}

function makeFrame(overrides?: Partial<FrameData["landmarks"]>): FrameData {
  return {
    frameIndex: 0,
    mediaTimeSec: 0,
    facing: "right",
    landmarks: {
      shoulder: pt(0.5, 0.3),
      hip: pt(0.45, 0.55),
      knee: pt(0.58, 0.72),
      ankle: pt(0.52, 0.9),
      heel: pt(0.48, 0.93),
      footIndex: pt(0.6, 0.93),
      ear: pt(0.53, 0.2),
      nose: pt(0.57, 0.21),
      ...overrides,
    },
    bar: { x: 0, y: 0, confidence: 0, status: "missing", source: "unavailable" },
  };
}

describe("applyPlateOcclusion", () => {
  it("downgrades an observed landmark inside the tracked plate disc to estimated while keeping coordinates", () => {
    const frame = makeFrame({ shoulder: pt(0.52, 0.31, "observed", 0.92) });
    const bar: BarTrackPoint = {
      x: 0.5,
      y: 0.3,
      radiusNorm: 0.08,
      confidence: 0.88,
      status: "observed",
      source: "auto_plate",
    };

    const [result] = applyPlateOcclusion([frame], [bar], 1);

    expect(result.landmarks.shoulder.status).toBe("estimated");
    expect(result.landmarks.shoulder.reason).toBe("occluded_by_plate");
    expect(result.landmarks.shoulder.x).toBe(0.52);
    expect(result.landmarks.shoulder.y).toBe(0.31);
    expect(result.landmarks.shoulder.visibility).toBe(0.92);
    // Landmarks outside the disc remain observed
    expect(result.landmarks.hip.status).toBe("observed");
    expect(result.landmarks.knee.status).toBe("observed");
    // Input frame is not mutated
    expect(frame.landmarks.shoulder.status).toBe("observed");
    expect(result.bar).toEqual(bar);
  });

  it("respects portrait 9:16 aspect ratio so the plate disc stays circular in pixel space", () => {
    // Portrait 9:16 -> aspectRatio = 9 / 16 = 0.5625
    // radiusNorm = 0.10 of width; padded radius = 0.11 of width.
    // A vertical offset dy = 0.09 in normalized height is 0.09 / 0.5625 = 0.16 width-units -> OUTSIDE disc!
    const frame = makeFrame({ shoulder: pt(0.5, 0.39, "observed", 0.9) });
    const bar: BarTrackPoint = {
      x: 0.5,
      y: 0.3,
      radiusNorm: 0.1,
      confidence: 0.9,
      status: "observed",
      source: "auto_plate",
    };

    const [portraitResult] = applyPlateOcclusion([frame], [bar], 9 / 16);
    expect(portraitResult.landmarks.shoulder.status).toBe("observed");

    // Same point in a 1:1 square frame is 0.09 <= 0.11 -> INSIDE disc
    const [squareResult] = applyPlateOcclusion([frame], [bar], 1);
    expect(squareResult.landmarks.shoulder.status).toBe("estimated");
    expect(squareResult.landmarks.shoulder.reason).toBe("occluded_by_plate");
  });

  it("masks shoulder and head across the full outer bumper-plate disc rather than only an inner sleeve", () => {
    // Portrait 608x1080 -> aspectRatio = 0.563
    // Plate center at (0.56, 0.45), shoulder at (0.59, 0.49) -> width-normalized dist ≈ 0.077
    // Inner metal sleeve (rNorm=0.05) misses it; full outer bumper plate (rNorm=0.155) catches it!
    const frame = makeFrame({
      shoulder: pt(0.59, 0.49, "observed", 0.99),
      ear: pt(0.54, 0.41, "observed", 0.95),
    });
    const innerSleeveOnly: BarTrackPoint = {
      x: 0.56,
      y: 0.45,
      radiusNorm: 0.05,
      confidence: 0.9,
      status: "observed",
      source: "manual_seed_plate",
    };
    const fullOuterDisc: BarTrackPoint = {
      ...innerSleeveOnly,
      radiusNorm: 0.155,
    };

    const [innerRes] = applyPlateOcclusion([frame], [innerSleeveOnly], 608 / 1080);
    expect(innerRes.landmarks.shoulder.status).toBe("observed");

    const [outerRes] = applyPlateOcclusion([frame], [fullOuterDisc], 608 / 1080);
    expect(outerRes.landmarks.shoulder.status).toBe("estimated");
    expect(outerRes.landmarks.shoulder.reason).toBe("occluded_by_plate");
    expect(outerRes.landmarks.ear.status).toBe("estimated");
    expect(outerRes.landmarks.ear.reason).toBe("occluded_by_plate");
  });

  it("leaves missing landmarks and frames without bar tracking untouched", () => {
    const frame = makeFrame({
      shoulder: { x: 0.5, y: 0.3, visibility: 0.1, status: "missing", reason: "low_visibility" },
    });
    const unavailableBar: BarTrackPoint = {
      x: 0,
      y: 0,
      confidence: 0,
      status: "missing",
      source: "unavailable",
    };

    const [result] = applyPlateOcclusion([frame], [unavailableBar], 9 / 16);
    expect(result.landmarks.shoulder.status).toBe("missing");
    expect(result.landmarks.shoulder.reason).toBe("low_visibility");
    expect(result.landmarks.hip.status).toBe("observed");
  });
});
