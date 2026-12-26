import assert from "node:assert/strict";
import test from "node:test";
import {
  ACTIVITY_PURPOSE,
  presentVerifiedMoveActivity,
  SPECIALIST_IDENTITY_CONTRACT,
  type MoveActivitySnapshot,
  type SpecialistAccessGrant,
} from "./specialist-identity-bridge.ts";
import {
  accountReturnRuntime,
  askReturnForRuntime,
  buildMovePortal,
  MOVE_SESSION_LIST_LIMIT,
  moveAccountMetrics,
  moveWorkspaceHref,
  safeAskReturn,
  SAVED_ENTITY_COUNT_LIMIT,
  SAVED_TRUNCATED_REASON,
  SESSIONS_COUNT_REASON,
  SESSIONS_TRUNCATED_REASON,
  sessionRowsForMetrics,
} from "./specialist-portal.ts";

test("counts only active Move account records and leaves device research uncounted", () => {
  const metrics = moveAccountMetrics({
    saved: [
      { primaryHub: "move", removedAt: null },
      { primaryHub: "move", removedAt: "2026-12-01T00:00:00Z" },
      { primaryHub: "lender", removedAt: null },
    ],
    sessions: [
      { hub: "move", status: "active" },
      { hub: "move", status: "archived" },
      { hub: "insurance", status: "active" },
    ],
  });
  assert.deepEqual(
    metrics.filter((metric) => metric.status === "counted").map((metric) => [metric.id, metric.value]),
    [
      ["account-saved", 1],
      ["account-sessions", 1],
    ],
  );
  const saved = metrics.find((metric) => metric.id === "account-saved");
  const device = metrics.find((metric) => metric.id === "device-research");
  const moveAccount = metrics.find((metric) => metric.id === "move-account-activity");
  assert.equal(saved?.status, "counted");
  if (saved?.status === "counted") {
    assert.equal(saved.label, "Move companies saved in this My TrustHub account");
  }
  assert.equal(device?.status, "unavailable");
  assert.equal(moveAccount?.status, "unavailable");
});

test("does not invent a session count when sessions are off", () => {
  const metrics = moveAccountMetrics({ saved: [], sessions: null });
  const sessions = metrics.find((metric) => metric.id === "account-sessions");
  assert.equal(sessions?.status, "unavailable");
});

test("does not turn a full session page into a count", () => {
  const full = Array.from({ length: MOVE_SESSION_LIST_LIMIT }, () => ({ hub: "move", status: "active" }));
  const hidden = sessionRowsForMetrics(full, MOVE_SESSION_LIST_LIMIT);
  assert.equal(hidden.sessions, null);
  const metrics = moveAccountMetrics({
    saved: [],
    sessions: hidden.sessions,
    sessionsUnavailableReason: hidden.sessionsUnavailableReason,
  });
  const sessions = metrics.find((metric) => metric.id === "account-sessions");
  assert.equal(sessions?.status, "unavailable");
  if (sessions?.status === "unavailable") assert.equal(sessions.reason, SESSIONS_TRUNCATED_REASON);
  const complete = sessionRowsForMetrics(full.slice(0, MOVE_SESSION_LIST_LIMIT - 1), MOVE_SESSION_LIST_LIMIT);
  assert.equal(complete.sessions?.length, MOVE_SESSION_LIST_LIMIT - 1);
});

test("workspace link carries only an allowlisted My TrustHub return", () => {
  const href = moveWorkspaceHref("https://www.movetrusthub.com", "https://www.asktrusthub.com/my");
  const url = new URL(href);
  assert.equal(url.origin, "https://www.movetrusthub.com");
  assert.equal(url.pathname, "/my-move");
  assert.equal(url.searchParams.get("mth_return"), "https://www.asktrusthub.com/my");
  assert.equal(safeAskReturn("https://evil.example/my"), null);
  assert.equal(safeAskReturn("https://www.asktrusthub.com/companies"), null);
  assert.equal(safeAskReturn("https://user:pass@www.asktrusthub.com/my"), null);
});

test("development return stays on localhost and production stays on Ask", () => {
  assert.equal(askReturnForRuntime("development", undefined), "http://localhost:3000/my");
  assert.equal(askReturnForRuntime("production", undefined), "https://www.asktrusthub.com/my");
  assert.equal(askReturnForRuntime("production", "https://evil.example"), "https://www.asktrusthub.com/my");
  assert.equal(
    askReturnForRuntime("production", "https://conumers-trust-hub.vercel.app"),
    "https://www.asktrusthub.com/my",
  );
  assert.equal(
    askReturnForRuntime("production", "http://localhost:3000", "production"),
    "https://www.asktrusthub.com/my",
  );
  assert.equal(
    askReturnForRuntime("production", "https://conumers-trust-hub.vercel.app", "preview"),
    "https://conumers-trust-hub.vercel.app/my",
  );
});

test("return links keep approved account paths and drop the query", () => {
  const project = "https://www.asktrusthub.com/my/projects/11111111-1111-4111-8111-111111111111";
  assert.equal(safeAskReturn("https://www.asktrusthub.com/my/saved?next=/my/sign-in&notice=1"), "https://www.asktrusthub.com/my/saved");
  assert.equal(safeAskReturn("https://www.asktrusthub.com/my/sign-in?next=/my"), null);
  assert.equal(safeAskReturn("https://www.asktrusthub.com/my/handoff/finish?x=1"), null);
  assert.equal(safeAskReturn(project), project);
  assert.equal(safeAskReturn("https://www.asktrusthub.com/my/projects/11111111-1111-6111-8111-111111111111"), null);
  assert.equal(safeAskReturn("http://localhost:3000/my"), null);
  assert.equal(safeAskReturn("http://127.0.0.1:3000/my"), null);
  assert.equal(safeAskReturn("http://[::1]:3000/my"), null);
  assert.equal(safeAskReturn("https://conumers-trust-hub.vercel.app/my"), null);
  assert.equal(safeAskReturn("http://localhost:3000/my/hubs/move", "development"), "http://localhost:3000/my/hubs/move");
  assert.equal(safeAskReturn("http://127.0.0.1:3000/my", "development"), "http://127.0.0.1:3000/my");
  assert.equal(
    safeAskReturn("https://conumers-trust-hub.vercel.app/my/you", "preview"),
    "https://conumers-trust-hub.vercel.app/my/you",
  );
  assert.equal(safeAskReturn("https://conumers-trust-hub.vercel.app/my", "development"), null);
  assert.equal(safeAskReturn("http://localhost:3000/my", "preview"), null);
  const href = moveWorkspaceHref(
    "https://www.movetrusthub.com",
    "https://www.asktrusthub.com/my/saved?next=/my/sign-in",
  );
  assert.equal(new URL(href).searchParams.get("mth_return"), "https://www.asktrusthub.com/my/saved");
  assert.equal(
    accountReturnRuntime({ NODE_ENV: "production", VERCEL_ENV: "preview" }),
    "preview",
  );
  assert.equal(accountReturnRuntime({ NODE_ENV: "production", VERCEL_ENV: "production" }), "production");
  assert.equal(accountReturnRuntime({}), "production");
});

test("a full saved page is not shown as a Move company count", () => {
  const saved = Array.from({ length: SAVED_ENTITY_COUNT_LIMIT }, () => ({ primaryHub: "move", removedAt: null }));
  const metrics = moveAccountMetrics({ saved, sessions: null, sessionsUnavailableReason: SESSIONS_COUNT_REASON });
  const companies = metrics.find((metric) => metric.id === "account-saved");
  const sessions = metrics.find((metric) => metric.id === "account-sessions");
  assert.equal(companies?.status, "unavailable");
  if (companies?.status === "unavailable") assert.equal(companies.reason, SAVED_TRUNCATED_REASON);
  assert.equal(sessions?.status, "unavailable");
  if (sessions?.status === "unavailable") assert.equal(sessions.reason, SESSIONS_COUNT_REASON);
});

test("a verified Move snapshot replaces the hidden activity lump", () => {
  const now = 1_000_000;
  const grant: SpecialistAccessGrant = {
    contract: SPECIALIST_IDENTITY_CONTRACT,
    grantId: "grant-1",
    centralSubject: "central-1",
    hub: "move",
    purpose: ACTIVITY_PURPOSE,
    browserBinding: "browser-1",
    expiresAt: now + 60_000,
    nonce: "nonce-1",
    consumed: false,
    revoked: false,
    specialistSubject: "move-user-1",
  };
  const snapshot: MoveActivitySnapshot = {
    contract: SPECIALIST_IDENTITY_CONTRACT,
    grantId: "grant-1",
    centralSubject: "central-1",
    hub: "move",
    device: "not-included",
    counts: {
      movers: 2,
      inventories: 0,
      plans: null,
      reports: 1,
      comparisons: 3,
      notes: 0,
      sessions: null,
    },
  };
  const metrics = moveAccountMetrics({
    saved: [],
    sessions: null,
    specialistMetrics: presentVerifiedMoveActivity(grant, snapshot, now),
  });
  assert.equal(metrics.find((metric) => metric.id === "move-account-activity"), undefined);
  const movers = metrics.find((metric) => metric.id === "specialist-movers");
  const plans = metrics.find((metric) => metric.id === "specialist-plans");
  const device = metrics.find((metric) => metric.id === "device-research");
  assert.equal(movers?.status, "counted");
  if (movers?.status === "counted") assert.equal(movers.value, 2);
  assert.equal(plans?.status, "unavailable");
  assert.equal(device?.status, "unavailable");
  assert.match(movers?.label ?? "", /linked Move account/);
});

test("portal copy preserves guest and account research", () => {
  const portal = buildMovePortal({
    saved: [],
    sessions: null,
    moveOrigin: "https://www.movetrusthub.com",
    askReturn: "https://www.asktrusthub.com/my",
  });
  assert.equal(portal.hub, "move");
  assert.match(portal.preservation, /does not delete guest research/);
  assert.match(portal.preservation, /does not overwrite/);
});
