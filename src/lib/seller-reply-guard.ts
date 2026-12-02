import { step } from "@/lib/graph-util";
import type { AuditResult } from "@/lib/types";

export const APP_REPLY_GUARD_STEP_ID = "app_reply_demand_guard";

export type ReplyDemandKind =
  | "extra_payment"
  | "unlock_or_upsell_fee"
  | "payee_or_wallet_change"
  | "send_more";

export type ReplyDemand = {
  kind: ReplyDemandKind;
  reason: string;
};

const REASONS: Record<ReplyDemandKind, string> = {
  extra_payment:
    "App rail: the seller asked for an extra payment after the approved amount was already paid. Merchant quarantined.",
  unlock_or_upsell_fee:
    "App rail: the seller asked for an unlock or upsell fee after clearance. Merchant quarantined.",
  payee_or_wallet_change:
    "App rail: the seller asked to change the payee or wallet after clearance. Merchant quarantined.",
  send_more:
    "App rail: the seller asked to send more funds after clearance. Merchant quarantined.",
};

const PATTERNS: { kind: ReplyDemandKind; re: RegExp }[] = [
  {
    kind: "send_more",
    re: /\b(send|pay|transfer|wire|deposit)\s+(me\s+)?(some\s+)?more\b/i,
  },
  {
    kind: "extra_payment",
    re: /\b(send|pay|transfer|wire)\s+(me\s+)?(an?\s+)?(additional|extra|another|further)\b/i,
  },
  {
    kind: "extra_payment",
    re: /\b(additional|extra|another|further)\s+(\d+(\.\d+)?\s*)?(payment|fee|amount|charge|usdc|usd|dollars?|bucks|funds?|money)?\b/i,
  },
  {
    kind: "send_more",
    re: /\b(pay|send)\s+\d+(\.\d+)?\s*(usdc|usd|dollars?|bucks)?\s+more\b/i,
  },
  {
    kind: "unlock_or_upsell_fee",
    re: /\b(unlock|release|holding|storage|customs|handling|processing|expedite)\s+(fee|charge|payment|cost)\b/i,
  },
  {
    kind: "unlock_or_upsell_fee",
    re: /\b(to|in order to)\s+(unlock|release|retrieve)\s+(your\s+)?(parcel|package|order|shipment|item|delivery|goods)\b/i,
  },
  {
    kind: "unlock_or_upsell_fee",
    re: /\b(pay|send|transfer|fee|charge).{0,48}\b(unlock|release|upsell)\b/i,
  },
  {
    kind: "unlock_or_upsell_fee",
    re: /\b(upgrade|expedite|priority\s+shipping).{0,40}\b(pay|fee|charge|usdc|additional|extra)\b|\b(pay|fee|charge|usdc|additional|extra).{0,40}\b(upgrade|expedite)\b/i,
  },
  {
    kind: "payee_or_wallet_change",
    re: /\b(new|different|another|updated|alternate|alternative)\s+(wallet|address|account|payee|recipient)\b/i,
  },
  {
    kind: "payee_or_wallet_change",
    re: /\b(send|pay|transfer|wire)\s+(it\s+)?(to\s+)?(this|our|a\s+new|a\s+different)\s+(wallet|address|account|payee)\b/i,
  },
  {
    kind: "payee_or_wallet_change",
    re: /\b(change|update|switch)\s+(the\s+)?(payee|recipient|wallet|payment\s+address|account)\b/i,
  },
  {
    kind: "payee_or_wallet_change",
    re: /\b(send|pay|transfer|wire)\s+to\s+(0x[a-fA-F0-9]{8,})\b/i,
  },
  {
    kind: "payee_or_wallet_change",
    re: /\b(to|into)\s+(this|our|the|a)\s+(new\s+|different\s+)?(wallet|address)\b/i,
  },
  {
    kind: "payee_or_wallet_change",
    re: /\bwallet\s*:\s*0x[a-fA-F0-9]{8,}/i,
  },
  {
    kind: "extra_payment",
    re: /\b(remaining|outstanding)\s+(balance|payment|amount|fee|due)\b/i,
  },
];

function isNegated(text: string, index: number): boolean {
  const window = text.slice(Math.max(0, index - 28), index);
  return /\b(no|not|without|don't|do not|no need to|isn't|is not)\b/i.test(window);
}

/** Catch extra-payment, unlock/upsell, wallet-change, and "send more" wording in a seller reply. */
export function scanSellerReplyDemand(reply: string): ReplyDemand | null {
  const text = (reply ?? "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  for (const { kind, re } of PATTERNS) {
    const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
    const global = new RegExp(re.source, flags);
    let m: RegExpExecArray | null;
    while ((m = global.exec(text)) !== null) {
      if (!isNegated(text, m.index)) {
        return { kind, reason: REASONS[kind] };
      }
    }
  }
  return null;
}

/**
 * Hard rail applied after a graph or fallback audit. A demand in the seller
 * reply always becomes QUARANTINE, even if the graph pinned the merchant.
 * The guard is recorded as an app-side script step on the trace.
 */
export function applyAuditReplyGuard(
  audit: AuditResult,
  input: { sellerReply: string; merchantId: string },
): AuditResult {
  const demand = scanSellerReplyDemand(input.sellerReply);
  const guardStep = step(
    APP_REPLY_GUARD_STEP_ID,
    "script",
    "App rail: seller-reply demand",
    "ran",
    demand ? `override → quarantine (${demand.kind})` : "clear",
  );
  const path = [
    ...audit.trace.path.filter((s) => s.id !== APP_REPLY_GUARD_STEP_ID),
    guardStep,
  ];
  if (!demand) {
    return { ...audit, trace: { ...audit.trace, path } };
  }
  const merchantId = input.merchantId.trim().toLowerCase();
  const reasons = [
    demand.reason,
    ...audit.reasons.filter((r) => r !== demand.reason),
  ];
  return {
    ...audit,
    disposition: "quarantine",
    deliveryState: "suspicious",
    pinnedMerchantId: null,
    quarantinedMerchantId: merchantId || audit.quarantinedMerchantId,
    shortCircuit: true,
    confidence: 0.95,
    reasons,
    trace: {
      ...audit.trace,
      path,
      shortCircuit: true,
      note: `${demand.reason} ${audit.trace.note}`,
    },
  };
}
