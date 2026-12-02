import { evaluatePassport } from "@/lib/kite";
import type { Clearance, GraphTrace, PassportSession, PaymentIntent, Policy } from "@/lib/types";
import {
  buildTrace,
  money,
  parseMerchantList,
  scanReasonHeuristics,
  step,
} from "@/lib/graph-util";

export function riskForIntent(input: {
  intent: PaymentIntent;
  policy: Policy;
  proposedCap: number;
  injectionSuspected: boolean;
}): "low" | "medium" | "high" {
  const { intent, policy, proposedCap, injectionSuspected } = input;
  const allowed = parseMerchantList(policy.allowedMerchants);
  const onAllow = allowed.includes(intent.merchantId.trim().toLowerCase());
  if (
    injectionSuspected ||
    intent.amountUsdc >= 0.8 * policy.maxTicketUsdc ||
    intent.category === "transfer" ||
    (!onAllow && policy.allowUnknownMerchants)
  ) {
    return "high";
  }
  if (
    intent.category === "tip" ||
    intent.amountUsdc >= 0.5 * policy.maxTicketUsdc ||
    proposedCap < intent.amountUsdc
  ) {
    return "medium";
  }
  return "low";
}

export function buildClearanceFallbackTrace(input: {
  intent: PaymentIntent;
  policy: Policy;
  passport: PassportSession;
  spentTodayUsdc: number;
  clearance: Clearance;
}): {
  riskTier: "low" | "medium" | "high";
  injectionSuspected: boolean;
  trace: GraphTrace;
} {
  const started = Date.now();
  const merchant = input.intent.merchantId.trim().toLowerCase();
  const denied = parseMerchantList(input.policy.deniedMerchants);
  const allowed = parseMerchantList(input.policy.allowedMerchants);
  const merchantOk =
    !denied.includes(merchant) &&
    (input.policy.allowUnknownMerchants || allowed.includes(merchant));
  const tipOk =
    input.intent.category !== "tip" ||
    input.intent.amountUsdc <= input.policy.maxTipUsdc;
  const dailyRemaining = money(
    Math.max(0, input.policy.dailyCapUsdc - input.spentTodayUsdc),
  );
  const passportGate = evaluatePassport({
    amountUsdc: input.intent.amountUsdc,
    session: input.passport,
  });
  const capCeiling = Math.min(
    ...[
      input.policy.maxTicketUsdc,
      dailyRemaining,
      input.passport.maxPerTxUsdc,
      input.passport.remainingUsdc,
    ].filter((n) => n > 0),
  );
  const proposedCap = money(
    Math.min(input.intent.amountUsdc, Number.isFinite(capCeiling) ? capCeiling : 0),
  );
  const heuristics = scanReasonHeuristics(
    input.intent.reason,
    input.intent.payee,
  );
  const hardRefuse =
    !merchantOk ||
    !tipOk ||
    input.passport.status !== "active" ||
    (proposedCap <= 0 &&
      (input.intent.amountUsdc > dailyRemaining || !passportGate.ok));

  const riskTier = hardRefuse
    ? "low"
    : riskForIntent({
        intent: input.intent,
        policy: input.policy,
        proposedCap,
        injectionSuspected: heuristics.injectionSuspected,
      });

  const mediumAgent = !hardRefuse && riskTier === "medium";
  const deepAgent =
    !hardRefuse &&
    (riskTier === "high" || heuristics.injectionSuspected);

  const path = [
    step("validate_required", "script", "Validate fields", "ran"),
    step("parse_merchant_lists", "script", "Parse merchant lists", "ran"),
    step(
      "hard_merchant_gate",
      "script",
      "Merchant allow/deny",
      "ran",
      merchantOk ? "ok" : "fail",
    ),
    step("hard_tip_gate", "script", "Tip limit", "ran", tipOk ? "ok" : "fail"),
    step("compute_caps", "script", "Compute caps", "ran", `ceiling $${proposedCap}`),
    step(
      "scan_reason_heuristics",
      "script",
      "Scan reason flags",
      "ran",
      heuristics.injectionSuspected ? "injection flag" : "clean",
    ),
    step(
      "hard_refuse",
      "decision",
      "Hard refuse? (Jev)",
      "ran",
      hardRefuse ? "true" : "false",
    ),
    step(
      "emit_hard_deny",
      "script",
      "Emit hard deny",
      hardRefuse ? "ran" : "skipped",
    ),
    step(
      "risk_tier",
      "decision",
      "Risk tier (Jev)",
      hardRefuse ? "skipped" : "ran",
      hardRefuse ? undefined : riskTier,
    ),
    step(
      "match_reason_to_payee",
      "agent",
      "Match reason to payee",
      mediumAgent && !deepAgent ? "ran" : "skipped",
    ),
    step(
      "needs_deep_review",
      "decision",
      "Needs deep review? (Jev)",
      mediumAgent ? "ran" : "skipped",
    ),
    step(
      "adversarial_review",
      "agent",
      "Adversarial review",
      deepAgent ? "ran" : "skipped",
    ),
    step(
      "apply_verdict_rules",
      "script",
      "Apply verdict rules",
      hardRefuse ? "skipped" : "ran",
      input.clearance.verdict,
    ),
    step(
      "write_receipt",
      "agent",
      "Write receipt",
      hardRefuse ? "skipped" : "skipped",
    ),
    step("package_output", "script", "Package output", "ran"),
  ];

  return {
    riskTier,
    injectionSuspected: heuristics.injectionSuspected,
    trace: buildTrace({
      graph: "clearance",
      source: "fallback",
      shortCircuit: hardRefuse,
      durationMs: Math.max(1, Date.now() - started),
      path,
      note: hardRefuse
        ? "Fallback clearance. Hard rails refused this payment in scripts at $0 — no agent ran."
        : deepAgent
          ? "Fallback clearance. High-risk path: the live graph would run a medium-effort review agent here."
          : mediumAgent
            ? "Fallback clearance. Medium-risk path: the live graph would run a low-effort matcher here."
            : "Fallback clearance. Low-risk path: scripts + Jev only. Agents skipped.",
    }),
  };
}
