import { NextResponse } from "next/server";
import { DEFAULT_SKILL_ID, loadSkillFromDisk } from "@/lib/eval/loadSkill";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const skillId = searchParams.get("skillId")?.trim() || DEFAULT_SKILL_ID;

  try {
    const loaded = await loadSkillFromDisk(skillId);
    return NextResponse.json({
      skill: loaded.skill,
      skillVersionHash: loaded.skillVersionHash,
      source: loaded.source,
    });
  } catch (err) {
    const isValidationOrInput =
      err instanceof Error && err.message.startsWith("Invalid skillId");
    return NextResponse.json(
      {
        error: isValidationOrInput ? "invalid_skill_id" : "skill_load_failed",
        message:
          err instanceof Error
            ? `Failed to load skills/${skillId}.json: ${err.message}`
            : `Failed to load skills/${skillId}.json.`,
      },
      { status: isValidationOrInput ? 400 : 500 }
    );
  }
}
