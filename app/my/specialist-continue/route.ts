import {
  authenticateProductionSpecialistParent,
  handleSpecialistContinuePost,
} from "@/lib/my-trusthub/specialist-continue-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleSpecialistContinuePost(request, process.env, authenticateProductionSpecialistParent);
}
