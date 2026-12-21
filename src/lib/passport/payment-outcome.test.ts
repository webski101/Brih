import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PaymentIntent, Settlement } from "../types";
import { KpassError, type KpassResult, type KpassRunner } from "./kpass";
import {
  checkHeldPayment,
  explainExecuteError,
  isPaymentId,
  paymentUpdates,
  safeLink,
} from "./payment-outcome";
import { intentFingerprint, nextPayAttempt, rememberOutcome } from "./retry-guard";

const kerr = (exitCode: number, json: Record<string, unknown>) =>
  new KpassError({ exitCode, json, stderr: "" }, "session execute");

describe("explainExecuteError: what a Kite refusal means for the payer", () => {
  it("a held payment (merchant failed after paying) is never resent, even with the pending code", () => {
    const o = explainExecuteError(
      kerr(7, {
        error_code: "payment_outcome_pending",
        details: {
          outcome: "merchant_failed_held",
          payment_id: "pay_held1",
          held_amount: "0.01 USDC",
          result_by: "2026-12-22T10:00:00Z",
        },
      }),
    );
    assert.equal(o.status, "pending");
    assert.equal(o.funds, "held");
    assert.equal(o.retry, "never");
    assert.equal(o.paymentId, "pay_held1");
    assert.match(o.note, /0\.01 USDC/);
  });

  it("a plain unknown outcome may only be resent with the same key", () => {
    const o = explainExecuteError(kerr(7, { error_code: "recurring_payment_unknown", details: {} }));
    assert.equal(o.funds, "unknown");
    assert.equal(o.retry, "same_key");
  });

  it("payment_not_settled means nothing was charged and a new payment is fine", () => {
    const o = explainExecuteError(kerr(7, { error_code: "payment_not_settled" }));
    assert.equal(o.status, "failed");
    assert.equal(o.funds, "none");
    assert.equal(o.retry, "new_key");
  });

  it("explains merchants outside Kite's executable catalog", () => {
    for (const code of ["payment_target_forbidden", "host_not_in_executable_catalog", "merchant_not_allowed"]) {
      const o = explainExecuteError(kerr(6, { error_code: code, error: "forbidden" }));
      assert.equal(o.funds, "none", code);
      assert.equal(o.retry, "after_fix", code);
      assert.match(o.note, /catalog/, code);
    }
  });

  it("an empty wallet links to Kite's top-up page, https only", () => {
    const o = explainExecuteError(
      kerr(6, { error_code: "wallet_empty", details: { topup_url: "https://passport.gokite.ai/topup" } }),
    );
    assert.equal(o.retry, "after_fix");
    assert.equal(o.link, "https://passport.gokite.ai/topup");
    const bad = explainExecuteError(
      kerr(6, { error_code: "wallet_empty", details: { topup_url: "javascript:alert(1)" } }),
    );
    assert.equal(bad.link, null);
  });

  it("session policy refusals ask for a new spending session", () => {
    const o = explainExecuteError(kerr(6, { error_code: "session_total_exceeded" }));
    assert.equal(o.funds, "none");
    assert.match(o.nextStep ?? "", /new spending session/);
    const lost = explainExecuteError(kerr(3, { error: "No active session found" }));
    assert.match(lost.note, /key wasn't saved/);
  });

  it("charged but unfulfilled, or a broken cross-chain route, must not be retried", () => {
    assert.equal(explainExecuteError(kerr(1, { error_code: "payment_settled_unfulfilled" })).retry, "never");
    assert.equal(explainExecuteError(kerr(1, { error_code: "payment_settled_unfulfilled" })).funds, "charged");
    assert.equal(explainExecuteError(kerr(1, { error_code: "bridge_failed" })).funds, "unknown");
    assert.equal(explainExecuteError(kerr(1, { error_code: "bridge_failed" })).retry, "never");
  });

  it("busy Kite is safe to retry; an expired login asks to reconnect", () => {
    assert.equal(explainExecuteError(kerr(5, { error: "rate limit" })).retry, "new_key");
    assert.equal(explainExecuteError(kerr(1, { error_code: "provider_unavailable" })).funds, "none");
    assert.match(explainExecuteError(kerr(3, { error: "Agent not registered" })).nextStep ?? "", /Connect/);
  });

  it("an unrecognised network failure keeps the same key", () => {
    const o = explainExecuteError(kerr(1, { error: "socket hang up" }));
    assert.equal(o.funds, "unknown");
    assert.equal(o.retry, "same_key");
  });
});

describe("payment updates and links", () => {
  it("collects Kite's results for earlier held payments from data and details", () => {
    assert.deepEqual(
      paymentUpdates({
        payment_updates: [{ user_message: "Released: $0.01 is back." }],
        details: { payment_updates: [{ user_message: "Released: $0.01 is back." }, { user_message: "Charged." }] },
      }),
      ["Released: $0.01 is back.", "Charged."],
    );
    assert.deepEqual(paymentUpdates(null), []);
  });

  it("safeLink keeps https only", () => {
    assert.equal(safeLink("http://x.example"), null);
    assert.equal(safeLink("nope"), null);
    assert.equal(safeLink("https://x.example/a"), "https://x.example/a");
  });
});

describe("checkHeldPayment: following up a held payment", () => {
  const runner = (r: KpassResult, calls: string[][] = []): KpassRunner => async (args) => {
    calls.push(args);
    return r;
  };

  it("rejects anything that isn't a payment id before kpass runs", async () => {
    assert.equal(isPaymentId("pay_123-x"), true);
    assert.equal(isPaymentId("--base-url"), false);
    assert.equal(isPaymentId("pay 1;rm"), false);
    await assert.rejects(checkHeldPayment(runner({ exitCode: 0, json: {}, stderr: "" }), "a b"));
  });

  it("reads a decided result", async () => {
    const calls: string[][] = [];
    const r = await checkHeldPayment(
      runner(
        {
          exitCode: 0,
          json: {
            status: "decided",
            user_message: "Kite decided.",
            updates: [{ payment_id: "pay_1", outcome: "not_charged_released", tx_hash: "0xabc", user_message: "Released." }],
          },
          stderr: "",
        },
        calls,
      ),
      "pay_1",
    );
    assert.equal(r.status, "decided");
    assert.equal(r.outcome, "not_charged_released");
    assert.equal(r.txHash, "0xabc");
    assert.deepEqual(r.messages, ["Kite decided.", "Released."]);
    assert.deepEqual(calls[0].slice(0, 5), ["session", "updates", "--wait", "--payment-id", "pay_1"]);
  });

  it("still held (exit 7) and under review are not final", async () => {
    const held = await checkHeldPayment(
      runner({ exitCode: 7, json: { error_code: "payment_result_pending", user_message: "Still held." }, stderr: "" }),
      "pay_1",
    );
    assert.equal(held.status, "still_held");
    const review = await checkHeldPayment(
      runner({ exitCode: 0, json: { updates: [{ payment_id: "pay_1", outcome: "under_review" }] }, stderr: "" }),
      "pay_1",
    );
    assert.equal(review.status, "still_held");
  });
});

describe("retry guard: pressing Check and pay again is always safe", () => {
  const INTENT: PaymentIntent = {
    payee: "Shop",
    merchantId: "shop",
    amountUsdc: 0.01,
    reason: "test",
    category: "api",
    paymentUrl: "https://shop.example/pay",
    paymentMethod: "GET",
  };
  const settlement = (s: Partial<Settlement>): Settlement => ({
    status: "failed",
    mode: "live",
    note: "n",
    sessionId: null,
    paidUsdc: null,
    asset: null,
    merchantPriceUsdc: null,
    idempotencyKey: "key-12345678",
    txHash: null,
    passportRef: null,
    chainId: null,
    merchantStatus: null,
    errorCode: null,
    ...s,
  });

  it("reuses the same key after an unknown outcome, until it settles", () => {
    let mem = rememberOutcome({}, INTENT, settlement({ status: "pending", retry: "same_key" }));
    assert.deepEqual(nextPayAttempt(mem, INTENT), { ok: true, idempotencyKey: "key-12345678", resend: true });
    // A Brih-side block never reached Kite: keep the key.
    mem = rememberOutcome(mem, INTENT, settlement({ status: "blocked", retry: null, idempotencyKey: null }));
    assert.deepEqual(nextPayAttempt(mem, INTENT), { ok: true, idempotencyKey: "key-12345678", resend: true });
    mem = rememberOutcome(mem, INTENT, settlement({ status: "settled" }));
    assert.deepEqual(nextPayAttempt(mem, INTENT), { ok: true, idempotencyKey: undefined, resend: false });
  });

  it("refuses to pay a held payment again", () => {
    const mem = rememberOutcome({}, INTENT, settlement({ status: "pending", funds: "held", retry: "never", nextStep: "Don't pay again." }));
    const next = nextPayAttempt(mem, INTENT);
    assert.equal(next.ok, false);
    // A different intent is unaffected.
    assert.equal(nextPayAttempt(mem, { ...INTENT, amountUsdc: 0.02 }).ok, true);
  });

  it("forgets the intent once Kite says nothing was charged", () => {
    let mem = rememberOutcome({}, INTENT, settlement({ status: "pending", retry: "same_key" }));
    mem = rememberOutcome(mem, INTENT, settlement({ status: "failed", retry: "new_key" }));
    assert.equal(mem[intentFingerprint(INTENT)], undefined);
  });
});
