import { NextResponse } from "next/server";
import {
  decodePayment,
  fortune,
  matchesOffer,
  paymentRequired,
  requirementV1,
  requirementV2,
  testMerchantConfig,
} from "@/lib/x402/test-merchant";
import { testMerchantPayTo } from "@/lib/store/settings";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Public on purpose: Kite's backend calls it with no Brih login. */
async function handle(req: Request) {
  const url = new URL(req.url);
  const cfg = testMerchantConfig(process.env, await testMerchantPayTo());
  if (!cfg) {
    return NextResponse.json(
      { error: "The Brih test merchant has no receiving wallet yet (the site owner sets it in Brih)." },
      { status: 503 },
    );
  }
  const resourceUrl = `${url.origin}${url.pathname}`;
  const challenge = (error?: string) => {
    const pr = paymentRequired(cfg, resourceUrl, error);
    return NextResponse.json(pr.body, { status: 402, headers: { "PAYMENT-REQUIRED": pr.header } });
  };

  const v2Header = req.headers.get("payment-signature");
  const v1Header = req.headers.get("x-payment");
  const raw = v2Header ?? v1Header;
  if (!raw) return challenge();

  const payload = decodePayment(raw);
  if (!payload || !matchesOffer(payload, cfg)) return challenge("Payment does not match this offer.");

  const version = v2Header ? 2 : 1;
  const paymentRequirements = version === 2 ? requirementV2(cfg) : requirementV1(cfg, resourceUrl);
  const call = async (step: "verify" | "settle") => {
    const res = await fetch(`${cfg.facilitator}/${step}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ x402Version: version, paymentPayload: payload, paymentRequirements }),
      signal: AbortSignal.timeout(90_000),
    });
    return (await res.json().catch(() => ({}))) as Record<string, unknown>;
  };

  try {
    const verified = await call("verify");
    if (verified.isValid !== true) {
      console.log(`[x402-test] verify failed: ${String(verified.invalidReason ?? "unknown")}`);
      return challenge(`Payment invalid: ${String(verified.invalidReason ?? "unknown")}`);
    }
    const settled = await call("settle");
    if (settled.success !== true) {
      console.log(`[x402-test] settle failed: ${String(settled.errorReason ?? "unknown")}`);
      return challenge(`Settlement failed: ${String(settled.errorReason ?? "unknown")}`);
    }
    console.log(`[x402-test] settled tx=${String(settled.transaction ?? "")}`);
    const receipt = Buffer.from(JSON.stringify(settled)).toString("base64");
    return NextResponse.json(
      { fortune: fortune(), paidUsdc: 0.01, transaction: settled.transaction ?? null },
      { status: 200, headers: { "PAYMENT-RESPONSE": receipt, "X-PAYMENT-RESPONSE": receipt } },
    );
  } catch (err) {
    console.log(`[x402-test] facilitator error: ${(err as Error).message}`);
    return NextResponse.json({ error: "Payment facilitator is unreachable. Nothing was charged." }, { status: 502 });
  }
}

export const GET = handle;
export const POST = handle;
