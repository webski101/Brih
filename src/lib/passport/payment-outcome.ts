import { kpass, KPASS_EXIT, KpassError, type KpassRunner } from "./kpass";

/**
 * What a failed `kpass session execute` means for the person paying.
 *
 * Kite answers a refused or unfinished payment with an exit code, an
 * `error_code` and sometimes `details.outcome`. Those decide three things a
 * user must never have to guess: did money move, may Brih try again (and with
 * which idempotency key), and what should they do next. The rules follow the
 * Passport x402-execute reference (gokite-ai/passport-skills).
 */

/** Where the user's money stands after this attempt. */
export type Funds =
  /** Nothing was sent or charged. */
  | "none"
  /** A signed payment went out; Kite doesn't know the result yet. */
  | "unknown"
  /** Paid, the merchant then failed; the amount is held until Kite decides. */
  | "held"
  /** Charged, and the merchant did not deliver. */
  | "charged";

/** Whether this exact payment may be sent again. */
export type Retry =
  /** Safe to send again as a new payment (new idempotency key). */
  | "new_key"
  /** Only ever resend with the SAME idempotency key, so Kite can't pay twice. */
  | "same_key"
  /** Fix something first (fund the wallet, a new session...), then a new attempt is fine. */
  | "after_fix"
  /** Never resend this payment: it already reached the merchant. */
  | "never";

export type PaymentOutcome = {
  status: "failed" | "pending";
  funds: Funds;
  retry: Retry;
  /** One plain sentence for the receipt: what happened. */
  note: string;
  /** What the user can do now, or null when there's nothing to do. */
  nextStep: string | null;
  /** A Kite page that helps (top-up, allowance, dashboard), https only. */
  link: string | null;
  /** Kite payment id to follow a held or pending payment with `session updates`. */
  paymentId: string | null;
};

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

/** Only pass on links that are plain https, so a merchant can't inject anything else. */
export function safeLink(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

const CATALOG_CODES = new Set([
  "payment_target_forbidden",
  "host_not_in_executable_catalog",
  "merchant_not_allowed",
]);

const NEW_SESSION_CODES = new Set([
  "session_asset_forbidden",
  "session_endpoint_forbidden",
  "session_rule_exceeded",
  "session_total_exceeded",
  "separate_session_used_up",
  "session_forbidden",
  "session_scope_forbidden",
  "session_owner_forbidden",
  "session_request_forbidden",
]);

const ALLOWANCE_CODES = new Set([
  "allowance_unavailable",
  "allowance_disabled",
  "allowance_cancelled",
  "recurring_budget_exhausted",
  "allowance_too_small",
]);

const NO_FUNDS_MOVED_ROUTING = new Set([
  "route_unavailable",
  "route_uneconomical",
  "routing_cost_exceeded",
  "slippage_exceeded",
  "unsupported_asset",
  "merchant_unsupported",
]);

export function explainExecuteError(err: KpassError): PaymentOutcome {
  const env = err.envelope ?? {};
  const details = (env.details && typeof env.details === "object" ? env.details : {}) as Record<
    string,
    unknown
  >;
  const code = err.errorCode ?? "";
  const outcome = str(details.outcome);
  // Kite's own sentence for the person, when it gave one.
  const kite = err.userMessage ?? err.message;
  const paymentId = str(details.payment_id);
  const link =
    safeLink(details.topup_url) ??
    safeLink(details.dashboard_url) ??
    safeLink(details.allowance_url) ??
    safeLink(env.dashboard_url);

  const out = (o: Omit<PaymentOutcome, "paymentId" | "link"> & { link?: string | null }): PaymentOutcome => ({
    link: o.link === undefined ? link : o.link,
    paymentId,
    ...o,
  });

  // Exit 7 first, and `details.outcome` before `error_code`: a held payment
  // carries the same code as a plain pending one, but must never be resent.
  if (err.exitCode === KPASS_EXIT.conflict) {
    if (outcome === "merchant_failed_held") {
      const held = str(details.held_amount);
      const by = str(details.result_by);
      return out({
        status: "pending",
        funds: "held",
        retry: "never",
        note: `The merchant failed after Passport paid${held ? ` ${held}` : ""}, so nothing was delivered. Kite is holding the money until it decides${by ? ` (by ${by})` : ""}.`,
        nextStep: paymentId
          ? "Don't pay again. Use \"Check result\" to see whether Kite released or charged it."
          : "Don't pay again. Your Kite Passport activity will show whether it was released or charged.",
      });
    }
    if (code === "payment_not_settled") {
      return out({
        status: "failed",
        funds: "none",
        retry: "new_key",
        note: "The earlier attempt was not charged.",
        nextStep: "You can pay again; Brih will send it as a new payment.",
      });
    }
    return out({
      status: "pending",
      funds: "unknown",
      retry: "same_key",
      note: `Passport sent the payment but its result isn't known yet; it may have gone through. ${kite}`.trim(),
      nextStep:
        "Wait about a minute, then press Check and pay again: Brih resends the same payment, so it can't be charged twice.",
    });
  }

  if (code === "payment_settled_unfulfilled") {
    return out({
      status: "failed",
      funds: "charged",
      retry: "never",
      note: "Passport paid, but the merchant did not deliver.",
      nextStep: "Don't pay again. Report it to the merchant or to Kite with the Passport reference below.",
    });
  }

  if (code === "bridge_failed" || code === "swap_failed") {
    return out({
      status: "failed",
      funds: "unknown",
      retry: "never",
      note: "Kite's cross-chain route failed partway, so funds may have moved.",
      nextStep: "Check your Kite Passport activity before trying again.",
    });
  }

  if (CATALOG_CODES.has(code)) {
    return out({
      status: "failed",
      funds: "none",
      retry: "after_fix",
      note: "Kite Passport won't pay this merchant: only services in Kite's catalog can be paid. Nothing was charged.",
      nextStep: "Pick a merchant from Kite's service catalog, or ask this merchant to list itself with Kite.",
    });
  }

  if (code === "wallet_empty" || code === "insufficient_balance") {
    return out({
      status: "failed",
      funds: "none",
      retry: "after_fix",
      note: "Your Passport wallet doesn't have enough USDC for this payment. Nothing was charged.",
      nextStep: "Add funds to your Passport wallet, then pay again.",
    });
  }

  if (NEW_SESSION_CODES.has(code) || /no active session found/i.test(err.message)) {
    return out({
      status: "failed",
      funds: "none",
      retry: "after_fix",
      note: /no active session found/i.test(err.message)
        ? "Passport can't sign with this session from Brih (its key wasn't saved). Nothing was charged."
        : `Your Passport spending session doesn't allow this payment (${code}). Nothing was charged.`,
      nextStep: "Start a new spending session in Brih, approve it on Kite, then pay again.",
    });
  }

  if (ALLOWANCE_CODES.has(code)) {
    return out({
      status: "failed",
      funds: "none",
      retry: "after_fix",
      note: `Your Passport allowance can't pay this. ${kite}`.trim(),
      nextStep: "Start a spending session in Brih, or change the allowance on Kite.",
    });
  }

  if (code === "payment_cap_exceeded") {
    return out({
      status: "failed",
      funds: "none",
      retry: "after_fix",
      note: "This payment is over Kite's per-payment cap. Nothing was charged.",
      nextStep: "Choose a cheaper request.",
    });
  }

  if (code === "no_payment_requirement") {
    return out({
      status: "failed",
      funds: "none",
      retry: "after_fix",
      note: "The merchant didn't ask for an x402 payment at this URL. Nothing was charged.",
      nextStep: "Check the payment URL and HTTP method (GET vs POST) of the intent.",
    });
  }

  if (code === "payment_redirect_not_allowed") {
    return out({
      status: "failed",
      funds: "none",
      retry: "after_fix",
      note: "The merchant URL redirected, and Passport doesn't pay redirects. Nothing was charged.",
      nextStep: "Use the merchant's final URL.",
    });
  }

  if (NO_FUNDS_MOVED_ROUTING.has(code)) {
    return out({
      status: "failed",
      funds: "none",
      retry: "after_fix",
      note: `Kite can't route a payment to this merchant (${code}). Nothing was charged.`,
      nextStep: "Try a merchant that takes USDC on a chain Kite supports.",
    });
  }

  if (err.exitCode === KPASS_EXIT.auth) {
    return out({
      status: "failed",
      funds: "none",
      retry: "after_fix",
      note: "Your Kite Passport login isn't valid for Brih anymore. Nothing was charged.",
      nextStep: "Connect your Kite Passport again in Brih.",
    });
  }

  if (err.exitCode === KPASS_EXIT.rateLimited || code === "provider_unavailable") {
    return out({
      status: "failed",
      funds: "none",
      retry: "new_key",
      note: "Kite is busy right now. Nothing was charged.",
      nextStep: "Try again in a minute.",
    });
  }

  return out({
    status: "failed",
    funds: err.exitCode === KPASS_EXIT.usage || err.exitCode === KPASS_EXIT.policy ? "none" : "unknown",
    retry: err.exitCode === KPASS_EXIT.usage || err.exitCode === KPASS_EXIT.policy ? "after_fix" : "same_key",
    note: `Passport refused the payment: ${kite}`,
    nextStep: err.hint,
  });
}

/** Kite's results for earlier held payments, which can ride along on any execute reply. */
export function paymentUpdates(envelope: Record<string, unknown> | null | undefined): string[] {
  if (!envelope) return [];
  const details = envelope.details as Record<string, unknown> | undefined;
  const lists = [envelope.payment_updates, details?.payment_updates];
  const out: string[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const u of list) {
      const msg = u && typeof u === "object" ? str((u as Record<string, unknown>).user_message) : null;
      if (msg && !out.includes(msg)) out.push(msg);
    }
  }
  return out;
}

export type HeldPaymentResult = {
  /** decided: Kite has a final answer. still_held: not yet. */
  status: "decided" | "still_held";
  /** charged / not_charged_released / under_review, when Kite said. */
  outcome: string | null;
  /** Kite's own sentence(s) about the result. */
  messages: string[];
  txHash: string | null;
};

/**
 * Only Kite payment ids: letters, digits, `_` and `-`, starting with a letter
 * or digit so an id can never be read as a kpass flag. Anything else never reaches kpass.
 */
export function isPaymentId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/.test(id);
}

/**
 * Ask Kite for the result of a held or pending payment (`kpass session updates`).
 * Read-only: it never resends the payment.
 */
export async function checkHeldPayment(
  runner: KpassRunner,
  paymentId: string,
  opts: { waitSeconds?: number } = {},
): Promise<HeldPaymentResult> {
  if (!isPaymentId(paymentId)) throw new Error("Not a Kite payment id.");
  const waitMs = (opts.waitSeconds ?? 20) * 1000;
  try {
    const res = await kpass(runner, ["session", "updates", "--wait", "--payment-id", paymentId], {
      timeoutMs: waitMs,
    });
    const updates = (Array.isArray(res.updates) ? res.updates : []) as Record<string, unknown>[];
    const mine = updates.find((u) => u.payment_id === paymentId) ?? updates[0];
    const messages = [str(res.user_message), ...updates.map((u) => str(u.user_message))].filter(
      (m, i, all): m is string => !!m && all.indexOf(m) === i,
    );
    const outcome = str(mine?.outcome);
    return {
      // under_review is not final: the money is still held.
      status: outcome === "under_review" ? "still_held" : "decided",
      outcome,
      messages,
      txHash: str(mine?.tx_hash),
    };
  } catch (err) {
    if (err instanceof KpassError && err.exitCode === KPASS_EXIT.conflict) {
      return {
        status: "still_held",
        outcome: null,
        messages: [err.userMessage ?? "Kite hasn't decided yet. Check again later."],
        txHash: null,
      };
    }
    // kpass killed by our own wait limit: Kite simply hasn't answered yet.
    if (err instanceof KpassError && err.exitCode === KPASS_EXIT.network && !err.errorCode) {
      return {
        status: "still_held",
        outcome: null,
        messages: ["Kite hasn't decided yet. Check again later."],
        txHash: null,
      };
    }
    throw err;
  }
}
