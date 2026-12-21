import type { PaymentIntent, Settlement } from "../types";

/**
 * Browser-side memory of payments that must not be sent as new ones.
 *
 * After an unknown outcome Kite only allows a resend with the SAME idempotency
 * key (so it can never pay twice), and after a held or unfulfilled payment it
 * allows no resend at all. Brih remembers both per payment intent, so pressing
 * "Check and pay" again does the safe thing.
 */

export type RetryMemory = Record<string, { key: string; retry: "same_key" | "never"; note: string }>;

/** The parts of an intent that make it the same payment to the same merchant. */
export function intentFingerprint(intent: PaymentIntent): string {
  return JSON.stringify([
    intent.paymentUrl ?? "",
    (intent.paymentMethod ?? "GET").toUpperCase(),
    intent.merchantId,
    Math.round(intent.amountUsdc * 1_000_000),
  ]);
}

export type PayAttempt =
  | { ok: true; idempotencyKey: string | undefined; resend: boolean }
  | { ok: false; reason: string };

/** What the next "Check and pay" for this intent may do. */
export function nextPayAttempt(memory: RetryMemory, intent: PaymentIntent): PayAttempt {
  const prior = memory[intentFingerprint(intent)];
  if (!prior) return { ok: true, idempotencyKey: undefined, resend: false };
  if (prior.retry === "never") return { ok: false, reason: prior.note };
  return { ok: true, idempotencyKey: prior.key, resend: true };
}

/** Update the memory with how a payment for this intent ended. */
export function rememberOutcome(
  memory: RetryMemory,
  intent: PaymentIntent,
  settlement: Settlement | undefined,
): RetryMemory {
  const id = intentFingerprint(intent);
  const next = { ...memory };
  if (!settlement) return next;
  if ((settlement.retry === "same_key" || settlement.retry === "never") && settlement.idempotencyKey) {
    next[id] = {
      key: settlement.idempotencyKey,
      retry: settlement.retry,
      note:
        settlement.retry === "never"
          ? `Brih won't pay this again: ${settlement.nextStep ?? settlement.note}`
          : settlement.note,
    };
  } else if (
    settlement.status === "settled" ||
    settlement.retry === "new_key" ||
    settlement.retry === "after_fix"
  ) {
    // Settled, or Kite said nothing was charged: a later payment is a new one.
    // (A Brih-side block or a preview never reached Kite, so it keeps any saved key.)
    delete next[id];
  }
  return next;
}
