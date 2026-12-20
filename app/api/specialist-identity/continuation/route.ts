import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV === "production" || process.env.MTH_SPECIALIST_IDENTITY_SYNTHETIC !== "local-test") {
    return NextResponse.json({ ok: false, reason: "synthetic_disabled" }, { status: 404, headers: NO_STORE });
  }
  const privateKey = process.env.MTH_SPECIALIST_IDENTITY_SYNTHETIC_KEY?.trim();
  if (!privateKey) {
    return NextResponse.json({ ok: false, reason: "synthetic_key_refused" }, { status: 404, headers: NO_STORE });
  }
  const body = await request.json().catch(() => null);
  const { postSpecialistContinuation } = await import("@/lib/my-trusthub/specialist-identity-endpoint");
  const result = postSpecialistContinuation(body, process.env, privateKey);
  return NextResponse.json(result.body, { status: result.status, headers: NO_STORE });
}
