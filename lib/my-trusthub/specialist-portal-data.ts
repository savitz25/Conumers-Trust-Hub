import "server-only";

import { moveOrigin } from "@/lib/network/move-origin";
import { isMyTrustHubFeatureEnabled } from "@/lib/my-trusthub/feature-flags";
import {
  accountReturnRuntime,
  askReturnForRuntime,
  buildMovePortal,
  moveWorkspaceHref,
  SESSIONS_COUNT_REASON,
  SESSIONS_DISABLED_REASON,
  type MovePortal,
} from "@/lib/my-trusthub/specialist-portal";

type PortalSource = {
  listSavedEntities(): Promise<Array<{ primary_hub: string; removed_at: string | null }>>;
};

export type MovePortalLoad =
  | { status: "ready"; portal: MovePortal }
  | { status: "failed"; message: string; workspaceHref: string };

function currentAskReturn() {
  const runtime = accountReturnRuntime();
  return {
    runtime,
    askReturn: askReturnForRuntime(process.env.NODE_ENV, process.env.NEXT_PUBLIC_ASK_ORIGIN, runtime),
  };
}

export async function loadMovePortal(adapter: PortalSource): Promise<MovePortalLoad> {
  const ask = currentAskReturn();
  const workspaceHref = moveWorkspaceHref(moveOrigin(), ask.askReturn, ask.runtime);
  try {
    const sessionsEnabled = isMyTrustHubFeatureEnabled("MY_TRUSTHUB_SESSIONS_ENABLED");
    const saved = await adapter.listSavedEntities();
    return {
      status: "ready",
      portal: buildMovePortal({
        saved: saved.map((item) => ({ primaryHub: item.primary_hub, removedAt: item.removed_at })),
        sessions: null,
        sessionsUnavailableReason: sessionsEnabled ? SESSIONS_COUNT_REASON : SESSIONS_DISABLED_REASON,
        moveOrigin: moveOrigin(),
        askReturn: ask.askReturn,
        runtime: ask.runtime,
      }),
    };
  } catch {
    return {
      status: "failed",
      message: "Move account activity could not be loaded. No count is shown. Research already in My Move is unchanged.",
      workspaceHref,
    };
  }
}
