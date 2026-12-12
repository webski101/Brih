/**
 * Brih's own tiny x402 merchant, so a user can try "Check and pay" with a
 * real payment of $0.01 USDC on Base without hunting for a paid API.
 *
 * Money goes to BRIH_TEST_MERCHANT_PAYTO (a wallet the site owner sets). The
 * facilitator verifies the signed USDC authorization and settles it on chain;
 * Brih never holds keys and never touches the payer's funds itself.
 */

export const TEST_PRICE_ATOMIC = "10000"; // 0.01 USDC (6 decimals)
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const DEFAULT_FACILITATOR = "https://facilitator.payai.network";
const DESCRIPTION = "Brih test merchant: one fortune for $0.01";

export type TestMerchantConfig = { payTo: string; facilitator: string };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * `to` lets a user pay the test cent to their own wallet (the app passes
 * their Passport address), so no money leaves them. Otherwise the site's
 * BRIH_TEST_MERCHANT_PAYTO wallet receives it.
 */
export function testMerchantConfig(
  env: Record<string, string | undefined> = process.env,
  to?: string | null,
): TestMerchantConfig | null {
  const payTo = to && ADDRESS.test(to.trim()) ? to.trim() : env.BRIH_TEST_MERCHANT_PAYTO?.trim();
  if (!payTo || !ADDRESS.test(payTo)) return null;
  const facilitator = (env.X402_FACILITATOR_URL?.trim() || DEFAULT_FACILITATOR).replace(/\/+$/, "");
  return { payTo, facilitator };
}

const EXTRA = { name: "USD Coin", version: "2" };

/** x402 v2 requirement (PAYMENT-REQUIRED header, CAIP-2 network). */
export function requirementV2(cfg: TestMerchantConfig) {
  return {
    scheme: "exact",
    network: "eip155:8453",
    amount: TEST_PRICE_ATOMIC,
    asset: BASE_USDC,
    payTo: cfg.payTo,
    maxTimeoutSeconds: 120,
    extra: EXTRA,
  };
}

/** x402 v1 requirement (JSON body, named network). */
export function requirementV1(cfg: TestMerchantConfig, resourceUrl: string) {
  return {
    scheme: "exact",
    network: "base",
    maxAmountRequired: TEST_PRICE_ATOMIC,
    resource: resourceUrl,
    description: DESCRIPTION,
    mimeType: "application/json",
    payTo: cfg.payTo,
    maxTimeoutSeconds: 120,
    asset: BASE_USDC,
    extra: EXTRA,
  };
}

export function paymentRequired(cfg: TestMerchantConfig, resourceUrl: string, error = "Payment required") {
  const v2 = {
    x402Version: 2,
    error,
    resource: { url: resourceUrl, description: DESCRIPTION, mimeType: "application/json" },
    accepts: [requirementV2(cfg)],
  };
  const v1 = { x402Version: 1, error, accepts: [requirementV1(cfg, resourceUrl)] };
  return {
    header: Buffer.from(JSON.stringify(v2)).toString("base64"),
    body: v1,
  };
}

export function decodePayment(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64").toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Check the payer signed for exactly our price, asset and wallet before asking the facilitator. */
export function matchesOffer(payload: Record<string, unknown>, cfg: TestMerchantConfig): boolean {
  const accepted = (payload.accepted ?? {}) as Record<string, unknown>;
  const auth = ((payload.payload ?? {}) as Record<string, unknown>).authorization as
    | Record<string, unknown>
    | undefined;
  const to = String(auth?.to ?? accepted.payTo ?? "").toLowerCase();
  const value = String(auth?.value ?? accepted.amount ?? "");
  return to === cfg.payTo.toLowerCase() && value === TEST_PRICE_ATOMIC;
}

const FORTUNES = [
  "A careful agent spends less than it is allowed to.",
  "The cheapest payment is the one you refused.",
  "Your next merchant will quote the true price.",
  "Small caps, big trust.",
];

export function fortune(): string {
  return FORTUNES[Math.floor(Math.random() * FORTUNES.length)];
}
