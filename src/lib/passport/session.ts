import type { PassportSession } from "../types";
import { kpass, KpassError, type KpassRunner } from "./kpass";

/** Parse a Passport decimal string ("5.00") or number into USD. */
export function usd(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

type RawSession = {
  id?: string;
  session_id?: string;
  status?: string;
  expires_at?: string;
  agent_id?: string;
  delegation?: {
    task?: { summary?: string };
    payment_policy?: { max_amount_per_tx?: string | number; max_total_amount?: string | number };
  };
  usage?: { spent_total?: string | number; reserved_total?: string | number };
};

/**
 * Map one Passport session (as `kpass session list|status|execute` print it) to
 * Brih's PassportSession shape. Reserved (in-flight) spend counts as spent, so
 * Brih never clears money Passport has already promised elsewhere.
 */
export function toPassportSession(
  raw: RawSession,
  fallbackAgentId: string,
  now = Date.now(),
): PassportSession {
  const policy = raw.delegation?.payment_policy ?? {};
  const budget = usd(policy.max_total_amount);
  const spent = usd(raw.usage?.spent_total) + usd(raw.usage?.reserved_total);
  const remaining = Math.max(0, Math.round((budget - spent) * 100) / 100);
  const expiresAt = raw.expires_at ?? new Date(now).toISOString();
  const expired =
    raw.status === "expired" ||
    raw.status === "revoked" ||
    (raw.expires_at ? Date.parse(raw.expires_at) <= now : false);

  return {
    agentId: raw.agent_id ?? fallbackAgentId,
    mode: "live",
    sessionId: raw.id ?? raw.session_id ?? null,
    taskSummary: raw.delegation?.task?.summary ?? null,
    budgetUsdc: budget,
    spentUsdc: Math.round(spent * 100) / 100,
    remainingUsdc: remaining,
    maxPerTxUsdc: usd(policy.max_amount_per_tx),
    expiresAt,
    status: expired ? "expired" : remaining <= 0 ? "exhausted" : "active",
    error: null,
  };
}

export function missingSession(agentId: string, error: string): PassportSession {
  return {
    agentId,
    mode: "live",
    sessionId: null,
    taskSummary: null,
    budgetUsdc: 0,
    spentUsdc: 0,
    remainingUsdc: 0,
    maxPerTxUsdc: 0,
    expiresAt: new Date().toISOString(),
    status: "missing",
    error,
  };
}

/**
 * Read the agent's live Passport session (run with the user's own kpass login).
 * Picks the given session id when set, otherwise the active session with the
 * most budget left. Never throws: a Passport problem becomes a "missing" session,
 * which every clearance path treats as a hard DENY.
 */
export async function readLiveSession(
  runner: KpassRunner,
  opts: { agentId: string; sessionId?: string | null },
): Promise<PassportSession> {
  try {
    const out = await kpass(runner, ["session", "list", "--status", "active"]);
    const sessions = (Array.isArray(out.sessions) ? out.sessions : []) as RawSession[];
    const mapped = sessions.map((s) => toPassportSession(s, opts.agentId));
    const pick = opts.sessionId
      ? mapped.find((s) => s.sessionId === opts.sessionId)
      : mapped
          .filter((s) => s.status === "active")
          .sort((a, b) => b.remainingUsdc - a.remainingUsdc)[0];
    if (!pick) {
      return missingSession(
        opts.agentId,
        opts.sessionId
          ? `Passport session ${opts.sessionId} is not active.`
          : "No active Kite Passport session. Request one from your Brih policy.",
      );
    }
    return pick;
  } catch (err) {
    const message =
      err instanceof KpassError
        ? err.exitCode === 3
          ? "Your Kite Passport login has expired or Brih's agent was removed. Reconnect Kite Passport."
          : err.message
        : err instanceof Error
          ? err.message
          : "Could not reach Kite Passport.";
    return missingSession(opts.agentId, message);
  }
}
