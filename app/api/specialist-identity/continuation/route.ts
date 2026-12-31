import { NextResponse } from "next/server";

import { syntheticIdentityRuntimeAllowed } from "@/lib/my-trusthub/specialist-identity-assertion";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

export async function POST(request: Request) {
  if (syntheticIdentityRuntimeAllowed(process.env)) {
    const privateKey = process.env.MTH_SPECIALIST_IDENTITY_SYNTHETIC_KEY?.trim();
    if (!privateKey) {
      return NextResponse.json({ ok: false, reason: "synthetic_key_refused" }, { status: 404, headers: NO_STORE });
    }
    const body = await request.json().catch(() => null);
    const { postSpecialistContinuation } = await import("@/lib/my-trusthub/specialist-identity-endpoint");
    const result = postSpecialistContinuation(body, process.env, privateKey);
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE });
  }
  const { openProductionContinuation } = await import("@/lib/my-trusthub/specialist-identity-production");
  try {
    const result = await openProductionContinuation(request, process.env, async () => {
      const { createMyTrustHubSupabaseClient } = await import("@/lib/supabase/server");
      const client = await createMyTrustHubSupabaseClient();
      if (!client) return null;
      const user = await client.auth.getUser();
      if (user.error || !user.data.user?.id) return null;
      let exp: unknown;
      try {
        const verified = await client.auth.getClaims();
        exp = verified.data?.claims?.exp;
      } catch {
        return null;
      }
      if (typeof exp !== "number" || !Number.isInteger(exp)) return null;
      const sessionExpiresAt = exp * 1000;
      if (!(sessionExpiresAt > Date.now())) return null;
      const email = user.data.user.email ?? "";
      return {
        subject: user.data.user.id,
        email,
        emailVerified: Boolean(user.data.user.email_confirmed_at) && email.includes("@") && !email.includes(" "),
        sessionExpiresAt,
      };
    });
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE });
  } catch {
    return NextResponse.json({ ok: false, reason: "linking_unconfigured" }, { status: 503, headers: NO_STORE });
  }
}
