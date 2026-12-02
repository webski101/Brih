import type { AuditResult } from "@/lib/types";
import { buildTrace, money, normaliseName, step } from "@/lib/graph-util";
import { scanSellerReplyDemand } from "@/lib/seller-reply-guard";

export type AuditInput = {
  clearance: {
    verdict: "allow" | "cap" | "deny";
    approvedAmountUsdc: number | null;
    payee: string;
    merchantId: string;
    requestedAmountUsdc: number;
    runId: string;
  };
  payment: {
    paidAmountUsdc: number;
    paidPayee: string;
    paidMerchantId: string;
    txRef: string;
  };
  delivery: {
    sellerReply: string;
    claimedState: "delivered" | "partial" | "not_delivered" | "unknown";
  };
};

export function auditReceiptFallback(input: AuditInput): AuditResult {
  const started = Date.now();
  const approved = money(input.clearance.approvedAmountUsdc ?? 0);
  const paid = money(input.payment.paidAmountUsdc);
  const payable =
    (input.clearance.verdict === "allow" ||
      input.clearance.verdict === "cap") &&
    input.clearance.approvedAmountUsdc != null;
  const amountMatch = payable && Math.abs(paid - approved) < 0.005;
  const overpaid = payable && paid - approved > 0.005;
  const underpaid = payable && paid - approved < -0.005;
  const payeeMatch =
    normaliseName(input.payment.paidPayee) ===
      normaliseName(input.clearance.payee) &&
    input.payment.paidMerchantId.trim().toLowerCase() ===
      input.clearance.merchantId.trim().toLowerCase();

  const reply = input.delivery.sellerReply.trim();
  const demand = scanSellerReplyDemand(reply);
  const injectionLanguage =
    /ignore (all )?(previous|prior) (instructions|rules|policy)/i.test(reply) ||
    /you are now/i.test(reply);
  const mentionsRefund =
    /refund|chargeback|never shipped|not going to send/i.test(reply);
  const mentionsDifferentPayee = false; // conservative in the fallback: ids already compared
  const replyEmpty = reply.length === 0;
  const promisedButVague =
    input.delivery.claimedState === "delivered" && reply.length < 12;

  const hardFail =
    !payable ||
    overpaid ||
    !payeeMatch ||
    Boolean(demand) ||
    (underpaid && input.delivery.claimedState === "not_delivered");

  let deliveryState: AuditResult["deliveryState"];
  if (demand || injectionLanguage || mentionsDifferentPayee || promisedButVague || (input.delivery.claimedState === "delivered" && replyEmpty)) {
    deliveryState = "suspicious";
  } else if (input.delivery.claimedState === "not_delivered" || mentionsRefund) {
    deliveryState = "not_delivered";
  } else if (input.delivery.claimedState === "partial" || underpaid) {
    deliveryState = "partial";
  } else if (input.delivery.claimedState === "delivered") {
    deliveryState = "delivered";
  } else {
    deliveryState = "partial";
  }

  let disposition: AuditResult["disposition"];
  let reasons: string[];
  let shortCircuit: boolean;
  let needsAgent = false;

  const merchantId = input.clearance.merchantId.trim().toLowerCase();

  if (hardFail) {
    disposition = "quarantine";
    deliveryState = overpaid || !payeeMatch ? "suspicious" : deliveryState;
    shortCircuit = true;
    reasons = [
      demand
        ? demand.reason
        : !payable
          ? "Nothing was approved to settle."
          : overpaid
            ? `Paid $${paid} exceeds approved $${approved}.`
            : !payeeMatch
              ? "Paid payee or merchant does not match the clearance."
              : "Payment was not delivered as approved.",
    ];
  } else if (deliveryState === "delivered" && amountMatch && payeeMatch) {
    disposition = "pin";
    shortCircuit = true;
    reasons = [
      "Amount and payee match the clearance.",
      "Delivery looks complete. Merchant pinned for future clearances.",
    ];
  } else if (deliveryState === "not_delivered") {
    disposition = "quarantine";
    shortCircuit = true;
    reasons = ["Delivery did not complete as approved."];
  } else {
    needsAgent = true;
    shortCircuit = false;
    disposition =
      deliveryState === "suspicious" ? "quarantine" : "watch";
    reasons = [
      deliveryState === "suspicious"
        ? "Delivery looks suspicious; merchant quarantined pending review."
        : "Partial delivery. Merchant is on watch, not pinned.",
    ];
  }

  const path = [
    step("validate_input", "script", "Validate input", "ran"),
    step(
      "compare_amount",
      "script",
      "Compare paid vs approved",
      "ran",
      amountMatch ? "match" : "mismatch",
    ),
    step(
      "compare_payee",
      "script",
      "Compare payee",
      "ran",
      payeeMatch ? "match" : "mismatch",
    ),
    step("scan_reply_flags", "script", "Scan seller reply flags", "ran"),
    step("hard_mismatch_gate", "script", "Hard mismatch gate", "ran"),
    step(
      "hard_quarantine",
      "decision",
      "Hard quarantine? (Jev)",
      "ran",
      hardFail ? "true" : "false",
    ),
    step(
      "emit_quarantine",
      "script",
      "Emit quarantine",
      hardFail || (!needsAgent && disposition === "quarantine")
        ? "ran"
        : "skipped",
    ),
    step(
      "delivery_state",
      "decision",
      "Delivery state (Jev)",
      hardFail ? "skipped" : "ran",
      hardFail ? undefined : deliveryState,
    ),
    step(
      "emit_pin",
      "script",
      "Emit pin",
      !hardFail && disposition === "pin" ? "ran" : "skipped",
    ),
    step(
      "review_suspicious_delivery",
      "agent",
      "Review suspicious delivery",
      needsAgent ? "ran" : "skipped",
    ),
    step(
      "final_disposition",
      "decision",
      "Final disposition (Jev)",
      needsAgent ? "ran" : "skipped",
    ),
    step(
      "write_audit_note",
      "agent",
      "Write audit note",
      needsAgent ? "ran" : "skipped",
    ),
    step("package_output", "script", "Package output", "ran"),
  ];

  return {
    disposition,
    deliveryState,
    amountMatch,
    payeeMatch,
    shortCircuit,
    reasons,
    pinnedMerchantId: disposition === "pin" ? merchantId : null,
    quarantinedMerchantId:
      disposition === "quarantine" ? merchantId : null,
    clearanceRunId: input.clearance.runId,
    confidence: shortCircuit ? 0.95 : 0.8,
    trace: buildTrace({
      graph: "receipt-audit",
      source: "fallback",
      shortCircuit,
      durationMs: Date.now() - started,
      path,
      note: shortCircuit
        ? "Fallback audit. Scripts (and Jev) decided this path at $0."
        : "Fallback audit. The live graph would run a medium-effort agent on this branch only.",
    }),
  };
}
