import type { PassportSession, PaymentIntent, Settlement } from "../types";
import { kpass, KpassError, type KpassRunner } from "./kpass";
import { toPassportSession, usd } from "./session";
import type { MerchantPrice } from "./x402-preflight";

/**
 * The enforcement half of Brih: turn a verdict into (or away from) a real
 * Kite Passport payment.
 *
 *   DENY  -> Passport is never called.
 *   ALLOW -> pay through the agent's Passport session over x402.
 *   CAP   -> x402 prices are fixed by the merchant, so a payment can't be shrunk.
 *            Brih pays only when the merchant's real price fits under the cap,
 *            and blocks otherwise.
 *
 * Passport's own per-tx and total caps still apply underneath, so the two
 * layers fail closed independently.
 */

export type SettleInput = {
  verdict: "allow" | "cap" | "deny";
  approvedAmountUsdc: number | null;
  intent: PaymentIntent;
  session: PassportSession;
  /** Price from the merchant's x402 challenge (live mode). */
  merchantPrice: MerchantPrice | null;
  /** Why the merchant price could not be read, if it couldn't. */
  preflightError?: string | null;
  idempotencyKey: string;
  runner: KpassRunner;
  now?: () => number;
};

export type SettleOutput = { settlement: Settlement; session: PassportSession };

const EPS = 0.000_001;

function base(input: SettleInput): Settlement {
  return {
    status: "skipped",
    mode: input.session.mode,
    note: "",
    sessionId: input.session.sessionId ?? null,
    paidUsdc: null,
    asset: null,
    merchantPriceUsdc: input.merchantPrice?.priceUsdc ?? null,
    merchantPayTo: input.merchantPrice?.payTo ?? null,
    merchantNetwork: input.merchantPrice?.network ?? null,
    idempotencyKey: null,
    txHash: null,
    passportRef: null,
    chainId: null,
    merchantStatus: null,
    errorCode: null,
  };
}

function pick(obj: unknown, ...path: string[]): unknown {
  let cur: unknown = obj;
  for (const key of path) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function hostOf(url: string | undefined): string {
  try {
    return url ? new URL(url).host : "this merchant";
  } catch {
    return "this merchant";
  }
}

function firstString(...vals: unknown[]): string | null {
  for (const v of vals) if (typeof v === "string" && v.length > 0) return v;
  return null;
}

/** Decide whether this verdict may reach Passport at all, before any money moves. */
export function gate(input: Omit<SettleInput, "runner" | "idempotencyKey">): {
  pay: boolean;
  amountUsdc: number;
  note: string;
  /** When not paying: "blocked" means Brih or Passport refused; "skipped" means there was nothing to pay. */
  outcome: "pay" | "blocked" | "skipped";
} {
  const stop = (outcome: "blocked" | "skipped", note: string) => ({
    pay: false,
    amountUsdc: 0,
    note,
    outcome,
  });
  const { verdict, approvedAmountUsdc, session, merchantPrice } = input;
  if (verdict === "deny") {
    return stop("blocked", "DENY: Passport was never asked to sign.");
  }
  if (!approvedAmountUsdc || approvedAmountUsdc <= 0) {
    return stop("skipped", "No approved amount, so nothing was paid.");
  }
  if (session.status !== "active") {
    return stop(
      "blocked",
      `Passport session is ${session.status}${session.error ? `: ${session.error}` : "."}`,
    );
  }
  if (session.mode === "mock") {
    return { pay: true, amountUsdc: approvedAmountUsdc, note: "Paid from the demo Passport session.", outcome: "pay" };
  }
  if (!input.intent.paymentUrl) {
    return stop("skipped", "Cleared, but the intent has no x402 paymentUrl for Passport to pay.");
  }
  if (!merchantPrice) {
    return stop("blocked", `Blocked: could not verify the merchant's x402 price${input.preflightError ? ` (${input.preflightError})` : ""}.`);
  }
  const price = merchantPrice.priceUsdc;
  if (price > approvedAmountUsdc + EPS) {
    return stop(
      "blocked",
      verdict === "cap"
        ? `Blocked: CAP allows $${approvedAmountUsdc.toFixed(2)} but the merchant charges $${price.toFixed(2)}, and an x402 payment can't be part-paid.`
        : `Blocked: merchant charges $${price.toFixed(2)}, more than the $${approvedAmountUsdc.toFixed(2)} Brih cleared.`,
    );
  }
  if (price > session.maxPerTxUsdc + EPS || price > session.remainingUsdc + EPS) {
    return stop("blocked", `Blocked: $${price.toFixed(2)} is over the Passport session's limits ($${session.maxPerTxUsdc.toFixed(2)} per call, $${session.remainingUsdc.toFixed(2)} left).`);
  }
  return {
    pay: true,
    outcome: "pay",
    amountUsdc: price,
    note:
      verdict === "cap"
        ? `CAP honoured: merchant price $${price.toFixed(2)} fits under the $${approvedAmountUsdc.toFixed(2)} cap.`
        : `Paid $${price.toFixed(2)} through Kite Passport over x402.`,
  };
}

/** Find the on-chain hash for a payment Passport just made, from its activity feed. */
async function findActivity(
  runner: KpassRunner,
  sinceMs: number,
  amountUsdc: number,
): Promise<{ txHash: string | null; ref: string | null }> {
  try {
    const out = await kpass(runner, ["activity", "--kind", "x402_payment", "--limit", "5"]);
    const events = (Array.isArray(out.events) ? out.events : []) as Record<string, unknown>[];
    for (const e of events) {
      const at = Date.parse(String(e.occurred_at ?? e.created_at ?? ""));
      if (Number.isFinite(at) && at < sinceMs - 5_000) continue;
      const tx = pick(e, "details", "transaction") as Record<string, unknown> | undefined;
      const raw = Number(tx?.amount_raw);
      const decimals = Number(tx?.decimals ?? 6);
      if (Number.isFinite(raw) && Math.abs(raw / 10 ** decimals - amountUsdc) > 0.01) continue;
      return { txHash: firstString(tx?.tx_hash), ref: firstString(e.id) };
    }
  } catch {
    // Activity is best-effort; the payment itself already succeeded.
  }
  return { txHash: null, ref: null };
}

export async function settle(input: SettleInput): Promise<SettleOutput> {
  const out = base(input);
  const decision = gate(input);
  if (!decision.pay) {
    return {
      settlement: { ...out, status: decision.outcome === "skipped" ? "skipped" : "blocked", note: decision.note },
      session: input.session,
    };
  }

  if (input.session.mode === "mock") {
    const paid = decision.amountUsdc;
    const spent = Math.round((input.session.spentUsdc + paid) * 100) / 100;
    const remaining = Math.max(0, Math.round((input.session.budgetUsdc - spent) * 100) / 100);
    return {
      settlement: {
        ...out,
        status: "settled",
        note: decision.note,
        paidUsdc: paid,
        asset: "USDC",
        idempotencyKey: input.idempotencyKey,
        passportRef: `mock_${input.idempotencyKey}`,
      },
      session: {
        ...input.session,
        spentUsdc: spent,
        remainingUsdc: remaining,
        status: remaining <= 0 ? "exhausted" : "active",
      },
    };
  }

  const now = input.now ?? Date.now;
  const started = now();
  const args = [
    "session",
    "execute",
    "--url",
    input.intent.paymentUrl!,
    "--method",
    input.intent.paymentMethod ?? "GET",
    "--idempotency-key",
    input.idempotencyKey,
  ];
  if (input.session.sessionId) args.push("--session-id", input.session.sessionId);

  try {
    const res = await kpass(input.runner, args, { timeoutMs: 300_000 });
    const paid = usd(pick(res, "payment_requirement", "amount")) || decision.amountUsdc;
    let txHash = firstString(res.tx_hash, pick(res, "x402", "tx_hash"), pick(res, "payment", "tx_hash"));
    let ref = firstString(res.payment_id, pick(res, "payment", "id"));
    if (!txHash) {
      const found = await findActivity(input.runner, started, paid);
      txHash = found.txHash;
      ref = ref ?? found.ref;
    }
    const nextSession = res.usage
      ? toPassportSession(
          {
            id: firstString(res.session_id) ?? input.session.sessionId ?? undefined,
            status: firstString(res.session_status) ?? "active",
            expires_at: input.session.expiresAt,
            agent_id: input.session.agentId,
            delegation: (res.delegation as never) ?? {
              task: { summary: input.session.taskSummary ?? undefined },
              payment_policy: {
                max_amount_per_tx: input.session.maxPerTxUsdc,
                max_total_amount: input.session.budgetUsdc,
              },
            },
            usage: res.usage as never,
          },
          input.session.agentId,
          now(),
        )
      : input.session;
    const merchantStatus = Number(pick(res, "x402", "status_code"));
    const chainId = Number(pick(res, "x402", "chain_id"));
    return {
      settlement: {
        ...out,
        status: "settled",
        note: decision.note,
        sessionId: nextSession.sessionId ?? out.sessionId,
        paidUsdc: paid,
        asset: firstString(pick(res, "payment_requirement", "asset")) ?? "USDC",
        idempotencyKey: input.idempotencyKey,
        txHash,
        passportRef: ref,
        chainId: Number.isFinite(chainId) ? chainId : null,
        merchantStatus: Number.isFinite(merchantStatus) ? merchantStatus : null,
      },
      session: nextSession,
    };
  } catch (err) {
    if (err instanceof KpassError) {
      const details = (err.envelope?.details ?? {}) as Record<string, unknown>;
      return {
        settlement: {
          ...out,
          // Exit 7: Passport sent a signed payment whose result isn't known yet. Never retry with a new key.
          status: err.outcomeUnknown ? "pending" : "failed",
          note: err.outcomeUnknown
            ? `Payment outcome pending at Passport; it may have gone through. ${err.message}`
            : err.errorCode === "payment_target_forbidden" || /executable_catalog/i.test(err.message)
              ? `Kite only lets Passport pay merchants listed in its service catalog, and ${hostOf(input.intent.paymentUrl)} isn't listed yet. Nothing was charged.`
              : /no active session found/i.test(err.message)
              ? "Passport can't sign with this session from Brih (its key wasn't saved). Start a new spending session in Brih, approve it on Kite, then pay again. Nothing was charged."
              : `Passport refused the payment: ${err.message}`,
          idempotencyKey: input.idempotencyKey,
          txHash: firstString(details.tx_hash),
          passportRef: firstString(details.payment_id),
          errorCode: err.errorCode,
        },
        session: input.session,
      };
    }
    return {
      settlement: {
        ...out,
        status: "failed",
        note: err instanceof Error ? err.message : "Passport payment failed.",
        idempotencyKey: input.idempotencyKey,
      },
      session: input.session,
    };
  }
}
