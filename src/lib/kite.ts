import type { PassportSession } from "./types";
import { execKpass, type KpassRunner } from "./passport/kpass";
import { readLiveSession } from "./passport/session";

/**
 * Kite Passport entry point for Brih.
 *
 * KITE_PASSPORT_MODE=live reads the agent's real Passport spending session through
 * the `kpass` CLI and pays through it. Anything else keeps the in-memory demo
 * session, so the app still runs end to end without a Passport account.
 */

export type PassportMode = "mock" | "live";

export function passportMode(): PassportMode {
  return process.env.KITE_PASSPORT_MODE === "live" ? "live" : "mock";
}

function agentId() {
  return process.env.KITE_AGENT_ID ?? "agent_brih_demo";
}

/** In-memory demo spend for the mock Passport session (resets on cold start). */
let mockSpentUsdc = 12.5;

export function getMockSession(): PassportSession {
  const budget = Number(process.env.KITE_SESSION_BUDGET_USDC ?? 150);
  const maxPerTx = Number(process.env.KITE_MAX_PER_TX_USDC ?? 40);
  const remaining = Math.max(0, budget - mockSpentUsdc);
  return {
    agentId: agentId(),
    mode: "mock",
    sessionId: null,
    taskSummary: null,
    budgetUsdc: budget,
    spentUsdc: mockSpentUsdc,
    remainingUsdc: remaining,
    maxPerTxUsdc: maxPerTx,
    expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 6).toISOString(),
    status: remaining <= 0 ? "exhausted" : "active",
    error: null,
  };
}

/** The session Brih clears against: live Passport when configured, else the demo session. */
export async function getPassportSession(
  runner: KpassRunner = execKpass,
): Promise<PassportSession> {
  if (passportMode() === "live") {
    return readLiveSession(runner, {
      agentId: agentId(),
      sessionId: process.env.KITE_PASSPORT_SESSION_ID || null,
    });
  }
  return getMockSession();
}

/** Record spend on the demo session. Live spend is tracked by Passport itself. */
export function applyMockSpend(amountUsdc: number): PassportSession {
  mockSpentUsdc = Math.min(
    Number(process.env.KITE_SESSION_BUDGET_USDC ?? 150),
    mockSpentUsdc + amountUsdc,
  );
  return getMockSession();
}

export function resetPassportSpend(seed = 12.5) {
  mockSpentUsdc = seed;
  return getMockSession();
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
