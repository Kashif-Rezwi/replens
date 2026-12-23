import { NextResponse } from "next/server";
import { z } from "zod";
import { evaluateSuitability } from "@/lib/eval/detectSuitability";
import { DetectMotionSignalsSchema, VideoMetricsSchema } from "@/lib/schemas/videoMetrics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DetectRequestSchema = z.object({
  metrics: VideoMetricsSchema,
  motionSignals: DetectMotionSignalsSchema,
});

/**
 * Privacy-first deterministic exercise & camera-view suitability gatekeeper.
 * Evaluates compact numeric pose/motion signals only—zero video frames leave the browser.
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = DetectRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "invalid_request",
        message: "Invalid suitability check payload.",
        details: parsed.error.flatten(),
      },
      { status: 400 }
    );
  }

  const result = evaluateSuitability(parsed.data.metrics, parsed.data.motionSignals);
  return NextResponse.json(result);
}
