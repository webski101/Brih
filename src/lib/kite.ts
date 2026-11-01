import type { PassportSession } from "@/lib/types";

/** In-memory demo spend for the mock Passport session (resets on cold start). */
let mockSpentUsdc = 12.5;

export function getPassportSession(): PassportSession {
  const budget = Number(process.env.KITE_SESSION_BUDGET_USDC ?? 150);
  const maxPerTx = Number(process.env.KITE_MAX_PER_TX_USDC ?? 40);
  const agentId = process.env.KITE_AGENT_ID ?? "agent_brih_demo";
  const mode = (process.env.KITE_PASSPORT_MODE ?? "mock") as "mock" | "live";
  const remaining = Math.max(0, budget - mockSpentUsdc);
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 6).toISOString();

  return {
    agentId,
    mode,
    budgetUsdc: budget,
    spentUsdc: mockSpentUsdc,
    remainingUsdc: remaining,
    maxPerTxUsdc: maxPerTx,
    expiresAt,
    status: remaining <= 0 ? "exhausted" : "active",
  };
}

export function applyPassportSpend(amountUsdc: number): PassportSession {
  mockSpentUsdc = Math.min(
    Number(process.env.KITE_SESSION_BUDGET_USDC ?? 150),
    mockSpentUsdc + amountUsdc,
  );
  return getPassportSession();
}

export function resetPassportSpend(seed = 12.5) {
  mockSpentUsdc = seed;
  return getPassportSession();
}

/**
 * Deterministic Passport gate — mirrors Kite session limits.
 * Live MCP/OAuth can replace this later without changing Brih's clearance shape.
 */
export function evaluatePassport(input: {
  amountUsdc: number;
  session?: PassportSession;
}): { ok: boolean; cappedTo: number | null; note: string } {
  const session = input.session ?? getPassportSession();
  if (session.status !== "active") {
    return {
      ok: false,
      cappedTo: null,
      note: `Passport session is ${session.status}. Approve a new Kite spending session.`,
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
