/**
 * Specialist portal view model. Move is the first hub. Other hubs stay
 * undescribed until their own workspace is integrated.
 * Specialist metrics are optional. The live page does not supply them.
 */

/** Production Ask account origins. Local and staging origins are not in this list. */
export const PRODUCTION_ASK_RETURN_ORIGINS = [
  "https://www.asktrusthub.com",
  "https://asktrusthub.com",
] as const;

const STAGING_ASK_RETURN_ORIGIN = "https://conumers-trust-hub.vercel.app";
const DEVELOPMENT_ASK_RETURN_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"] as const;

const ACCOUNT_PATHS = new Set([
  "/my",
  "/my/saved",
  "/my/projects",
  "/my/you",
  "/my/profile-save",
  "/my/hubs/move",
]);

const ACCOUNT_UUID_PATH = /^\/my\/(projects|sessions)\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ReturnRuntime = "production" | "preview" | "development";

export type PortalMetric =
  | { id: string; label: string; status: "counted"; value: number }
  | { id: string; label: string; status: "unavailable"; reason: string };

export type MovePortal = {
  hub: "move";
  title: "Move";
  workspaceHref: string;
  metrics: PortalMetric[];
  preservation: string;
};

/** Highest limit consumer.list_saved_session_summaries accepts. The live portal does not use this as a count. */
export const MOVE_SESSION_LIST_LIMIT = 100;

/** Continue cards on the home page. This page is not an account total. */
export const CONTINUE_SESSION_LIMIT = 5;

/** PostgREST max_rows default. A list this long is not a complete count. */
export const SAVED_ENTITY_COUNT_LIMIT = 1000;

export const SESSIONS_DISABLED_REASON =
  "Account sessions are not enabled, so this portal does not show a session count.";

export const SESSIONS_TRUNCATED_REASON =
  "The account returned the full session list limit, so this portal does not show a partial session count.";

export const SESSIONS_COUNT_REASON =
  "Move sessions are not counted from a partial list. This page does not estimate them.";

export const SAVED_TRUNCATED_REASON =
  "The account returned the saved-list limit, so this portal does not show a partial Move company count.";

export const SAVED_UNAVAILABLE_REASON =
  "Saved Move companies could not be counted. This page does not estimate them.";

export function sessionRowsForMetrics<T>(
  rows: T[] | null,
  limit: number,
): { sessions: T[] | null; sessionsUnavailableReason?: string } {
  if (rows == null) return { sessions: null };
  if (rows.length >= limit) {
    return { sessions: null, sessionsUnavailableReason: SESSIONS_TRUNCATED_REASON };
  }
  return { sessions: rows };
}

export function accountReturnRuntime(
  env: { NODE_ENV?: string; VERCEL_ENV?: string } = {
    NODE_ENV: process.env.NODE_ENV,
    VERCEL_ENV: process.env.VERCEL_ENV,
  },
): ReturnRuntime {
  if (env.VERCEL_ENV === "preview" || env.VERCEL_ENV === "staging") return "preview";
  if (env.VERCEL_ENV === "production" || env.NODE_ENV === "production") return "production";
  if (env.NODE_ENV === "development" || env.NODE_ENV === "test") return "development";
  return "production";
}

export function askReturnOrigins(runtime: string | undefined): readonly string[] {
  if (runtime === "development" || runtime === "test") {
    return [...PRODUCTION_ASK_RETURN_ORIGINS, ...DEVELOPMENT_ASK_RETURN_ORIGINS];
  }
  if (runtime === "preview" || runtime === "staging") {
    return [...PRODUCTION_ASK_RETURN_ORIGINS, STAGING_ASK_RETURN_ORIGIN];
  }
  return PRODUCTION_ASK_RETURN_ORIGINS;
}

function allowedAccountPath(pathname: string): boolean {
  return ACCOUNT_PATHS.has(pathname) || ACCOUNT_UUID_PATH.test(pathname);
}

/** Fixed Ask account paths. The query and hash are removed. Unknown runtimes stay on production origins. */
export function safeAskReturn(raw: string | undefined | null, runtime?: string): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!askReturnOrigins(runtime).includes(url.origin)) return null;
  if (!allowedAccountPath(url.pathname)) return null;
  return `${url.origin}${url.pathname}`;
}

export function askReturnForRuntime(
  nodeEnv: string | undefined,
  publicOrigin: string | undefined,
  runtime?: string,
): string {
  const effective = runtime ?? (nodeEnv === "development" || nodeEnv === "test" ? "development" : "production");
  const fallback = effective === "development" || effective === "test"
    ? "http://localhost:3000/my"
    : "https://www.asktrusthub.com/my";
  const candidate = publicOrigin?.trim()
    ? `${publicOrigin.trim().replace(/\/$/, "")}/my`
    : fallback;
  return safeAskReturn(candidate, effective) ?? "https://www.asktrusthub.com/my";
}

export function moveWorkspaceHref(moveOrigin: string, askReturn: string, runtime?: string): string {
  const url = new URL("/my-move", moveOrigin.endsWith("/") ? moveOrigin : `${moveOrigin}/`);
  const safe = safeAskReturn(askReturn, runtime);
  if (safe) url.searchParams.set("mth_return", safe);
  return url.toString();
}

export function moveAccountMetrics(input: {
  saved: Array<{ primaryHub: string; removedAt: string | null }> | null;
  sessions: Array<{ hub: string; status: string }> | null;
  sessionsUnavailableReason?: string;
  specialistMetrics?: PortalMetric[] | null;
}): PortalMetric[] {
  const metrics: PortalMetric[] = [];
  if (input.saved == null || input.saved.length >= SAVED_ENTITY_COUNT_LIMIT) {
    metrics.push({
      id: "account-saved",
      label: "Move companies saved in this My TrustHub account",
      status: "unavailable",
      reason: input.saved == null ? SAVED_UNAVAILABLE_REASON : SAVED_TRUNCATED_REASON,
    });
  } else {
    metrics.push({
      id: "account-saved",
      label: "Move companies saved in this My TrustHub account",
      status: "counted",
      value: input.saved.filter((row) => row.primaryHub === "move" && row.removedAt == null).length,
    });
  }
  if (input.sessions) {
    metrics.push({
      id: "account-sessions",
      label: "Move sessions in this account",
      status: "counted",
      value: input.sessions.filter((row) => row.hub === "move" && row.status === "active").length,
    });
  } else {
    metrics.push({
      id: "account-sessions",
      label: "Move sessions in this account",
      status: "unavailable",
      reason: input.sessionsUnavailableReason ?? SESSIONS_DISABLED_REASON,
    });
  }
  if (input.specialistMetrics && input.specialistMetrics.length > 0) {
    metrics.push(...input.specialistMetrics);
  } else {
    metrics.push({
      id: "move-account-activity",
      label: "Move account activity",
      status: "unavailable",
      reason: "Saved movers, inventories, calculations, plans, reports, comparisons, and private notes stay hidden until a verified Move link grant is present. This page does not estimate them.",
    });
  }
  metrics.push({
    id: "device-research",
    label: "Research stored in My Move",
    status: "unavailable",
    reason: "Inventories, calculators, plans, comparisons, notes, and device shortlists stay in My Move. This portal does not copy or estimate them.",
  });
  return metrics;
}

export function buildMovePortal(input: {
  saved: Array<{ primaryHub: string; removedAt: string | null }> | null;
  sessions: Array<{ hub: string; status: string }> | null;
  sessionsUnavailableReason?: string;
  specialistMetrics?: PortalMetric[] | null;
  moveOrigin: string;
  askReturn: string;
  runtime?: string;
}): MovePortal {
  return {
    hub: "move",
    title: "Move",
    workspaceHref: moveWorkspaceHref(input.moveOrigin, input.askReturn, input.runtime),
    metrics: moveAccountMetrics({
      saved: input.saved,
      sessions: input.sessions,
      sessionsUnavailableReason: input.sessionsUnavailableReason,
      specialistMetrics: input.specialistMetrics,
    }),
    preservation: "Opening My Move does not delete guest research on this device and does not overwrite research already in your Move account.",
  };
}
