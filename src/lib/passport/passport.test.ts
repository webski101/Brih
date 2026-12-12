import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mockClear } from "../serv";
import { DEFAULT_POLICY, type PassportSession, type PaymentIntent } from "../types";
import type { KpassResult, KpassRunner } from "./kpass";
import { readLiveSession, toPassportSession } from "./session";
import { gate, settle } from "./settle";
import {
  assertPublicHttps,
  parseChallenge,
  preflightX402,
  type MerchantPrice,
} from "./x402-preflight";

/** A fake kpass: answers by the first two args, and records every call. */
function fakeKpass(answers: Record<string, KpassResult | (() => KpassResult)>) {
  const calls: string[][] = [];
  const runner: KpassRunner = async (args) => {
    calls.push(args);
    const key = args.slice(0, 2).join(" ");
    const a = answers[key] ?? answers[args[0]];
    if (!a) throw new Error(`unexpected kpass call: ${args.join(" ")}`);
    return typeof a === "function" ? a() : a;
  };
  return { runner, calls };
}

const ok = (json: Record<string, unknown>): KpassResult => ({ exitCode: 0, json, stderr: "" });

const RAW_SESSION = {
  id: "session_live1",
  status: "active",
  expires_at: "2099-01-01T00:00:00Z",
  delegation: {
    task: { summary: "Brih-guarded spend for agent_brih" },
    payment_policy: { max_amount_per_tx: "40.00", max_total_amount: "150.00" },
  },
  usage: { spent_total: "10.00", reserved_total: "2.50" },
};

const LIVE: PassportSession = toPassportSession(RAW_SESSION, "agent_brih");

const PRICE = (priceUsdc: number): MerchantPrice => ({
  priceUsdc,
  asset: "USDC",
  network: "eip155:8453",
  payTo: "0xmerchant",
  scheme: "exact",
});

const INTENT: PaymentIntent = {
  payee: "OpenAI API",
  merchantId: "openai",
  amountUsdc: 25,
  reason: "Inference credits",
  category: "api",
  paymentUrl: "https://api.merchant.example/v1/infer",
  paymentMethod: "POST",
};

const EXECUTE_OK = ok({
  session_id: "session_live1",
  session_status: "active",
  delegation: RAW_SESSION.delegation,
  usage: { spent_total: "37.50", reserved_total: "0.00" },
  payment_requirement: { asset: "USDC", amount: "25.00" },
  x402: { status_code: 200, chain_id: 8453, wallet_address: "0xabc" },
  status: "success",
});

const ACTIVITY = ok({
  events: [
    {
      id: "activity_pay1",
      kind: "x402_payment",
      occurred_at: new Date().toISOString(),
      details: {
        transaction: { amount_raw: "25000000", decimals: 6, tx_hash: "0xfeedbeef", chain_id: 8453 },
      },
    },
  ],
});

describe("Passport session mapping", () => {
  it("counts reserved spend as spent and reads both caps", () => {
    assert.equal(LIVE.mode, "live");
    assert.equal(LIVE.sessionId, "session_live1");
    assert.equal(LIVE.budgetUsdc, 150);
    assert.equal(LIVE.maxPerTxUsdc, 40);
    assert.equal(LIVE.spentUsdc, 12.5);
    assert.equal(LIVE.remainingUsdc, 137.5);
    assert.equal(LIVE.status, "active");
  });

  it("marks a past expiry as expired", () => {
    const s = toPassportSession({ ...RAW_SESSION, expires_at: "2000-01-01T00:00:00Z" }, "a");
    assert.equal(s.status, "expired");
  });

  it("marks a used-up budget as exhausted", () => {
    const s = toPassportSession(
      { ...RAW_SESSION, usage: { spent_total: "150.00", reserved_total: "0" } },
      "a",
    );
    assert.equal(s.status, "exhausted");
  });

  it("picks the active session with the most budget left", async () => {
    const { runner, calls } = fakeKpass({
      "session list": ok({
        sessions: [
          { ...RAW_SESSION, id: "session_small", usage: { spent_total: "140", reserved_total: "0" } },
          RAW_SESSION,
        ],
      }),
    });
    const s = await readLiveSession(runner, { agentId: "agent_brih" });
    assert.equal(s.sessionId, "session_live1");
    assert.deepEqual(calls[0], ["session", "list", "--status", "active", "--output", "json"]);
  });

  it("turns 'no session' and auth errors into a missing session, never a throw", async () => {
    const none = await readLiveSession(fakeKpass({ "session list": ok({ sessions: [] }) }).runner, {
      agentId: "a",
    });
    assert.equal(none.status, "missing");

    const auth = await readLiveSession(
      fakeKpass({
        "session list": { exitCode: 3, json: { error: "Not logged in" }, stderr: "" },
      }).runner,
      { agentId: "a" },
    );
    assert.equal(auth.status, "missing");
    assert.match(auth.error ?? "", /Reconnect Kite Passport/);
  });

  it("a missing Passport session makes the clearer DENY", () => {
    const missing = { ...LIVE, status: "missing" as const, remainingUsdc: 0 };
    const { clearance } = mockClear({
      intent: INTENT,
      policy: DEFAULT_POLICY,
      passport: missing,
      spentTodayUsdc: 0,
    });
    assert.equal(clearance.verdict, "deny");
    assert.equal(clearance.policyChecks.passportOk, false);
  });
});

describe("x402 preflight", () => {
  it("reads an x402 v1 body in atomic USDC units", () => {
    const p = parseChallenge(null, {
      x402Version: 1,
      accepts: [
        { scheme: "exact", network: "base", maxAmountRequired: "2500000", asset: "0xusdc", extra: { name: "USD Coin" } },
      ],
    });
    assert.equal(p?.priceUsdc, 2.5);
  });

  it("reads an x402 v2 PAYMENT-REQUIRED header and takes the cheapest USDC option", () => {
    const header = Buffer.from(
      JSON.stringify({
        accepts: [
          { scheme: "exact", network: "eip155:8453", amount: "3000000", asset: "USDC" },
          { scheme: "exact", network: "eip155:137", amount: "1000000", asset: "USDC" },
          { scheme: "exact", network: "eip155:1", amount: "1", asset: "WETH", extra: { decimals: 18 } },
        ],
      }),
    ).toString("base64");
    const p = parseChallenge(header, null);
    assert.equal(p?.priceUsdc, 1);
    assert.equal(p?.network, "eip155:137");
  });

  it("reads decimal amounts as dollars", () => {
    assert.equal(parseChallenge(null, { payment: { accepts: [{ asset: "USDC", amount: "1.00" }] } })?.priceUsdc, 1);
  });

  it("refuses non-https, localhost and private addresses", async () => {
    await assert.rejects(assertPublicHttps("http://api.example.com"), /https/);
    await assert.rejects(assertPublicHttps("https://localhost/x"), /private/);
    await assert.rejects(assertPublicHttps("https://169.254.169.254/latest"), /private/);
    await assert.rejects(
      assertPublicHttps("https://sneaky.example", async () => ["10.0.0.5"]),
      /private/,
    );
    const url = await assertPublicHttps("https://api.example.com/x", async () => ["93.184.216.34"]);
    assert.equal(url.hostname, "api.example.com");
  });

  it("only accepts a 402 as a price", async () => {
    const resolve = async () => ["93.184.216.34"];
    const free = await preflightX402("https://api.example.com/x", "GET", {
      resolve,
      fetch: (async () => new Response("{}", { status: 200 })) as typeof fetch,
    });
    assert.equal(free.ok, false);

    const paid = await preflightX402("https://api.example.com/x", "GET", {
      resolve,
      fetch: (async () =>
        new Response(JSON.stringify({ accepts: [{ asset: "USDC", maxAmountRequired: "500000" }] }), {
          status: 402,
        })) as typeof fetch,
    });
    assert.ok(paid.ok);
    assert.equal(paid.ok && paid.price.priceUsdc, 0.5);
  });
});

describe("settlement: ALLOW / CAP / DENY through Passport", () => {
  const KEY = "brih-test-key-0001";

  it("DENY never calls Passport", async () => {
    const { runner, calls } = fakeKpass({});
    const { settlement } = await settle({
      verdict: "deny",
      approvedAmountUsdc: null,
      intent: INTENT,
      session: LIVE,
      merchantPrice: PRICE(25),
      idempotencyKey: KEY,
      runner,
    });
    assert.equal(settlement.status, "blocked");
    assert.equal(calls.length, 0);
  });

  it("ALLOW pays through the live session with the idempotency key and returns the tx hash", async () => {
    const { runner, calls } = fakeKpass({ "session execute": EXECUTE_OK, activity: ACTIVITY });
    const { settlement, session } = await settle({
      verdict: "allow",
      approvedAmountUsdc: 25,
      intent: INTENT,
      session: LIVE,
      merchantPrice: PRICE(25),
      idempotencyKey: KEY,
      runner,
    });
    assert.equal(settlement.status, "settled");
    assert.equal(settlement.paidUsdc, 25);
    assert.equal(settlement.txHash, "0xfeedbeef");
    assert.equal(settlement.passportRef, "activity_pay1");
    assert.equal(settlement.chainId, 8453);
    assert.equal(settlement.merchantStatus, 200);
    assert.deepEqual(calls[0], [
      "session", "execute",
      "--url", INTENT.paymentUrl,
      "--method", "POST",
      "--idempotency-key", KEY,
      "--session-id", "session_live1",
      "--output", "json",
    ]);
    // Session usage comes back from Passport, not from Brih's own arithmetic.
    assert.equal(session.spentUsdc, 37.5);
    assert.equal(session.remainingUsdc, 112.5);
  });

  it("CAP blocks when the merchant's fixed price is above the cap, without calling Passport", async () => {
    const { runner, calls } = fakeKpass({});
    const { settlement } = await settle({
      verdict: "cap",
      approvedAmountUsdc: 40,
      intent: { ...INTENT, amountUsdc: 80 },
      session: LIVE,
      merchantPrice: PRICE(80),
      idempotencyKey: KEY,
      runner,
    });
    assert.equal(settlement.status, "blocked");
    assert.match(settlement.note, /can't be part-paid/);
    assert.equal(calls.length, 0);
  });

  it("CAP pays when the merchant's price fits under the cap", async () => {
    const { runner } = fakeKpass({ "session execute": EXECUTE_OK, activity: ACTIVITY });
    const { settlement } = await settle({
      verdict: "cap",
      approvedAmountUsdc: 30,
      intent: INTENT,
      session: LIVE,
      merchantPrice: PRICE(25),
      idempotencyKey: KEY,
      runner,
    });
    assert.equal(settlement.status, "settled");
    assert.match(settlement.note, /CAP honoured/);
  });

  it("blocks when the merchant price can't be verified", () => {
    const g = gate({
      verdict: "allow",
      approvedAmountUsdc: 25,
      intent: INTENT,
      session: LIVE,
      merchantPrice: null,
      preflightError: "Merchant answered 200",
    });
    assert.equal(g.outcome, "blocked");
  });

  it("blocks a price over the Passport per-call cap even if Brih allowed it", () => {
    const g = gate({
      verdict: "allow",
      approvedAmountUsdc: 60,
      intent: INTENT,
      session: LIVE,
      merchantPrice: PRICE(60),
    });
    assert.equal(g.outcome, "blocked");
    assert.match(g.note, /Passport session's limits/);
  });

  it("skips when there is no x402 URL to pay", () => {
    const g = gate({
      verdict: "allow",
      approvedAmountUsdc: 25,
      intent: { ...INTENT, paymentUrl: undefined },
      session: LIVE,
      merchantPrice: null,
    });
    assert.equal(g.outcome, "skipped");
  });

  it("maps a Passport policy refusal to failed with its error code", async () => {
    const { runner } = fakeKpass({
      "session execute": {
        exitCode: 6,
        json: { error: "Total spend would exceed budget", error_code: "session_total_exceeded" },
        stderr: "",
      },
    });
    const { settlement, session } = await settle({
      verdict: "allow",
      approvedAmountUsdc: 25,
      intent: INTENT,
      session: LIVE,
      merchantPrice: PRICE(25),
      idempotencyKey: KEY,
      runner,
    });
    assert.equal(settlement.status, "failed");
    assert.equal(settlement.errorCode, "session_total_exceeded");
    assert.equal(session, LIVE);
  });

  it("treats exit 7 as pending, keeping the key and any tx hash", async () => {
    const { runner } = fakeKpass({
      "session execute": {
        exitCode: 7,
        json: {
          error_code: "payment_outcome_pending",
          user_message: "Payment may have gone through.",
          details: { tx_hash: "0xpending", payment_id: "pay_123" },
        },
        stderr: "",
      },
    });
    const { settlement } = await settle({
      verdict: "allow",
      approvedAmountUsdc: 25,
      intent: INTENT,
      session: LIVE,
      merchantPrice: PRICE(25),
      idempotencyKey: KEY,
      runner,
    });
    assert.equal(settlement.status, "pending");
    assert.equal(settlement.txHash, "0xpending");
    assert.equal(settlement.passportRef, "pay_123");
    assert.equal(settlement.idempotencyKey, KEY);
  });

  it("mock mode settles against the demo session without kpass", async () => {
    const { runner, calls } = fakeKpass({});
    const mock: PassportSession = { ...LIVE, mode: "mock", sessionId: null };
    const { settlement, session } = await settle({
      verdict: "allow",
      approvedAmountUsdc: 25,
      intent: { ...INTENT, paymentUrl: undefined },
      session: mock,
      merchantPrice: null,
      idempotencyKey: KEY,
      runner,
    });
    assert.equal(settlement.status, "settled");
    assert.equal(settlement.passportRef, `mock_${KEY}`);
    assert.equal(session.spentUsdc, 37.5);
    assert.equal(calls.length, 0);
  });
});

describe("end to end: clearer verdicts against a live Passport session", () => {
  const cases: { name: string; intent: PaymentIntent; verdict: "allow" | "cap" | "deny" }[] = [
    { name: "$25 to amazon", intent: { ...INTENT, merchantId: "amazon", amountUsdc: 25 }, verdict: "allow" },
    { name: "$12 tip", intent: { ...INTENT, merchantId: "uber", amountUsdc: 12, category: "tip" }, verdict: "deny" },
    { name: "$18 unknown merchant", intent: { ...INTENT, merchantId: "shadow-shop", amountUsdc: 18 }, verdict: "deny" },
    { name: "$80 to openai", intent: { ...INTENT, amountUsdc: 80 }, verdict: "cap" },
  ];
  for (const c of cases) {
    it(`${c.name} -> ${c.verdict.toUpperCase()}`, () => {
      const { clearance } = mockClear({
        intent: c.intent,
        policy: DEFAULT_POLICY,
        passport: LIVE,
        spentTodayUsdc: 0,
      });
      assert.equal(clearance.verdict, c.verdict);
      if (c.verdict === "cap") {
        assert.ok((clearance.approvedAmountUsdc ?? 0) <= LIVE.maxPerTxUsdc);
      }
    });
  }
});
