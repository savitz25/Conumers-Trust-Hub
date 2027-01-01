import {
  authenticateProductionSpecialistParent,
  handleSpecialistContinueMint,
} from "@/lib/my-trusthub/specialist-continue-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleSpecialistContinueMint(request, process.env, authenticateProductionSpecialistParent);
}
