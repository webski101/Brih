import type { PassportSession } from "./types";
import type { UserRecord } from "./store/users";
import { missingSession, readLiveSession } from "./passport/session";
import { withUserKpass, type UserKpassDeps } from "./passport/user-kpass";

/**
 * Kite Passport entry point for Brih.
 *
 * KITE_PASSPORT_MODE=live reads each signed-in user's OWN Passport spending
 * session through the `kpass` CLI and pays through it, with only that user's
 * saved login (see passport/user-kpass.ts). Anything else gives every user
 * their own in-memory demo session, so the app runs end to end without a
 * Passport account.
 */

export type PassportMode = "mock" | "live";

/**
 * Real Kite Passport is the default. KITE_PASSPORT_MODE=mock is only for
 * local development and tests (an in-memory session, no money moves).
 */
export function passportMode(): PassportMode {
  return process.env.KITE_PASSPORT_MODE === "mock" ? "mock" : "live";
}

function agentId() {
  return process.env.KITE_AGENT_ID ?? "agent_brih_demo";
}

const DEFAULT_MOCK_SPENT = 12.5;

/** In-memory demo spend per user (resets on cold start). */
const mockSpent = new Map<string, number>();

function mockBudget() {
  return Number(process.env.KITE_SESSION_BUDGET_USDC ?? 150);
}

export function getMockSession(uid: string): PassportSession {
  const spent = mockSpent.get(uid) ?? DEFAULT_MOCK_SPENT;
  const budget = mockBudget();
  const maxPerTx = Number(process.env.KITE_MAX_PER_TX_USDC ?? 40);
  const remaining = Math.max(0, budget - spent);
  return {
    agentId: agentId(),
    mode: "mock",
    sessionId: null,
    taskSummary: null,
    budgetUsdc: budget,
    spentUsdc: spent,
    remainingUsdc: remaining,
    maxPerTxUsdc: maxPerTx,
    expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 6).toISOString(),
    status: remaining <= 0 ? "exhausted" : "active",
    error: null,
  };
}

/**
 * The session Brih clears against for this user: their own live Passport
 * when live, else their own demo session. A user who hasn't connected a
 * Passport gets a "missing" session, which every clearance path DENYs.
 */
export async function getPassportSession(
  user: Pick<UserRecord, "id" | "passport">,
  deps?: UserKpassDeps,
): Promise<PassportSession> {
  if (passportMode() !== "live") return getMockSession(user.id);
  if (user.passport?.status !== "connected") {
    return missingSession(agentId(), "Connect your Kite Passport to pay from your own account.");
  }
  const fallback = user.passport.agentId ?? agentId();
  try {
    return await withUserKpass(
      user.id,
      async (runner) => ({ result: await readLiveSession(runner, { agentId: fallback }) }),
      deps,
    );
  } catch (err) {
    return missingSession(fallback, err instanceof Error ? err.message : "Could not reach Kite Passport.");
  }
}

/** Record spend on the user's demo session. Live spend is tracked by Passport itself. */
export function applyMockSpend(uid: string, amountUsdc: number): PassportSession {
  const spent = mockSpent.get(uid) ?? DEFAULT_MOCK_SPENT;
  mockSpent.set(uid, Math.min(mockBudget(), spent + amountUsdc));
  return getMockSession(uid);
}

export function resetPassportSpend(uid: string, seed = DEFAULT_MOCK_SPENT) {
  mockSpent.set(uid, seed);
  return getMockSession(uid);
}

/**
 * Deterministic Passport gate. Mirrors the session's hard limits so SERV's
 * verdict and Passport's enforcement always agree on the numbers.
 */
export function evaluatePassport(input: {
  amountUsdc: number;
  session: PassportSession;
}): { ok: boolean; cappedTo: number | null; note: string } {
  const { session } = input;
  if (session.status !== "active") {
    return {
      ok: false,
      cappedTo: null,
      note:
        session.status === "missing"
          ? `No usable Kite Passport session${session.error ? `: ${session.error}` : "."}`
          : `Passport session is ${session.status}. Approve a new Kite spending session.`,
    };
  }
  if (input.amountUsdc > session.maxPerTxUsdc) {
    return {
      ok: false,
      cappedTo: session.maxPerTxUsdc,
      note: `Passport max per tx is $${session.maxPerTxUsdc}. Request exceeds session guardrail.`,
    };
  }
  if (input.amountUsdc > session.remainingUsdc) {
    if (session.remainingUsdc <= 0) {
      return {
        ok: false,
        cappedTo: null,
        note: "Passport budget exhausted for this session.",
      };
    }
    return {
      ok: false,
      cappedTo: Number(session.remainingUsdc.toFixed(2)),
      note: `Only $${session.remainingUsdc.toFixed(2)} remains on the Passport session.`,
    };
  }
  return {
    ok: true,
    cappedTo: null,
    note: `Passport OK — $${session.remainingUsdc.toFixed(2)} left this session.`,
  };
}
