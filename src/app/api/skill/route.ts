import { NextResponse } from "next/server";
import { loadSkillFromDisk } from "@/lib/eval/loadSkill";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const loaded = await loadSkillFromDisk();
    return NextResponse.json({
      skill: loaded.skill,
      skillVersionHash: loaded.skillVersionHash,
      source: loaded.source,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: "skill_load_failed",
        message:
          err instanceof Error
            ? `Failed to load skills/barbell-squat.json: ${err.message}`
            : "Failed to load skills/barbell-squat.json.",
      },
      { status: 500 }
    );
  }
}
