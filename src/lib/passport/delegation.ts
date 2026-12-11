import type { PassportSession, Policy } from "../types";

/**
 * Policy -> Kite Passport delegation.
 *
 * Brih's plain-English policy (compiled by the SERV policy graph) becomes the
 * passkey-approved Passport session that enforces it on chain:
 *
 *   maxTicketUsdc -> payment_policy.max_amount_per_tx
 *   dailyCapUsdc  -> payment_policy.max_total_amount   (ttl = one day)
 *   notes + lists -> task.summary the owner reads on the approval page
 *
 * Tips are capped by Brih only: Passport has no per-category limit, and the tip
 * cap is always tighter than the per-call cap, so Brih stays the stricter layer.
 *
 * Pure module (no Node APIs) so the desk can show drift in the browser too.
 */

export type PassportDelegation = {
  task: { summary: string };
  payment_policy: {
    max_amount_per_tx: string;
    max_total_amount: string;
    ttl_seconds: number;
  };
};

export const DAY_SECONDS = 24 * 60 * 60;

function money(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2);
}

function list(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Owner-facing summary. Kept short and free of control characters: it's shown on the passkey page. */
export function delegationSummary(policy: Policy, agentLabel = "Brih-guarded agent"): string {
  const allowed = list(policy.allowedMerchants);
  const parts = [
    `${agentLabel}: pays only what Brih clears (ALLOW/CAP).`,
    `Max $${money(policy.maxTicketUsdc)} per call, $${money(policy.dailyCapUsdc)} per day, tips up to $${money(policy.maxTipUsdc)}.`,
    policy.allowUnknownMerchants
      ? "Unknown merchants allowed."
      : allowed.length
        ? `Merchants: ${allowed.slice(0, 6).join(", ")}${allowed.length > 6 ? "…" : ""}.`
        : "No merchants allowed.",
  ];
  return parts
    .join(" ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .slice(0, 280);
}

export function policyToDelegation(
  policy: Policy,
  opts: { ttlSeconds?: number; agentLabel?: string } = {},
): PassportDelegation {
  if (policy.dailyCapUsdc <= 0 || policy.maxTicketUsdc <= 0) {
    throw new Error("Policy needs a daily cap and a max ticket above $0 to become a Passport session.");
  }
  const perTx = Math.min(policy.maxTicketUsdc, policy.dailyCapUsdc);
  return {
    task: { summary: delegationSummary(policy, opts.agentLabel) },
    payment_policy: {
      max_amount_per_tx: money(perTx),
      max_total_amount: money(policy.dailyCapUsdc),
      ttl_seconds: opts.ttlSeconds ?? DAY_SECONDS,
    },
  };
}

export type DriftIssue = {
  field: "per_call" | "total";
  severity: "looser" | "stricter";
  message: string;
};

export type PolicyDrift = {
  aligned: boolean;
  issues: DriftIssue[];
  /** The limit that actually binds: the stricter of policy and Passport. */
  effectivePerCallUsdc: number;
};

/**
 * Compare the owner's policy with the live Passport session.
 * "looser" means Passport would let through more than the policy (Brih still
 * blocks it, but the second layer is not backing it up). "stricter" means
 * Passport will refuse payments Brih would clear.
 */
export function policyDrift(policy: Policy, session: PassportSession): PolicyDrift {
  const issues: DriftIssue[] = [];
  if (session.status === "missing" || session.mode !== "live") {
    return { aligned: true, issues, effectivePerCallUsdc: policy.maxTicketUsdc };
  }
  const want = policyToDelegation(policy).payment_policy;
  const perCall = Number(want.max_amount_per_tx);
  const total = Number(want.max_total_amount);
  const near = (a: number, b: number) => Math.abs(a - b) < 0.005;

  if (!near(session.maxPerTxUsdc, perCall)) {
    issues.push(
      session.maxPerTxUsdc > perCall
        ? {
            field: "per_call",
            severity: "looser",
            message: `Passport allows $${money(session.maxPerTxUsdc)} per call; your policy says $${money(perCall)}. Only Brih is holding that line.`,
          }
        : {
            field: "per_call",
            severity: "stricter",
            message: `Passport caps calls at $${money(session.maxPerTxUsdc)}; payments Brih clears above that will be refused.`,
          },
    );
  }
  if (!near(session.budgetUsdc, total)) {
    issues.push(
      session.budgetUsdc > total
        ? {
            field: "total",
            severity: "looser",
            message: `Passport budget is $${money(session.budgetUsdc)}; your daily cap is $${money(total)}.`,
          }
        : {
            field: "total",
            severity: "stricter",
            message: `Passport budget is only $${money(session.budgetUsdc)}; your daily cap is $${money(total)}.`,
          },
    );
  }
  return {
    aligned: issues.length === 0,
    issues,
    effectivePerCallUsdc: Math.min(perCall, session.maxPerTxUsdc),
  };
}
