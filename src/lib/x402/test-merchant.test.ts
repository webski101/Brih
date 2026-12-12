import { test } from "node:test";
import assert from "node:assert/strict";
import { parseChallenge } from "../passport/x402-preflight";
import { matchesOffer, paymentRequired, testMerchantConfig } from "./test-merchant";

const PAYTO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";

test("test merchant is off until a valid payTo wallet is set", () => {
  assert.equal(testMerchantConfig({}), null);
  assert.equal(testMerchantConfig({ BRIH_TEST_MERCHANT_PAYTO: "nope" }), null);
  assert.ok(testMerchantConfig({ BRIH_TEST_MERCHANT_PAYTO: PAYTO }));
});

test("test merchant challenge reads as $0.01 USDC to Brih's own preflight", () => {
  const cfg = testMerchantConfig({ BRIH_TEST_MERCHANT_PAYTO: PAYTO })!;
  const pr = paymentRequired(cfg, "https://brih.example/api/x402/test");
  const fromHeader = parseChallenge(pr.header, null);
  assert.equal(fromHeader?.priceUsdc, 0.01);
  assert.equal(fromHeader?.network, "eip155:8453");
  assert.equal(fromHeader?.payTo, PAYTO);
  assert.equal(parseChallenge(null, pr.body)?.priceUsdc, 0.01);
});

test("test merchant refuses a payment signed for another wallet or amount", () => {
  const cfg = testMerchantConfig({ BRIH_TEST_MERCHANT_PAYTO: PAYTO })!;
  const ok = { payload: { authorization: { to: PAYTO.toLowerCase(), value: "10000" } } };
  assert.equal(matchesOffer(ok, cfg), true);
  assert.equal(matchesOffer({ payload: { authorization: { to: PAYTO, value: "1" } } }, cfg), false);
  assert.equal(
    matchesOffer({ payload: { authorization: { to: "0x0000000000000000000000000000000000000001", value: "10000" } } }, cfg),
    false,
  );
});

test("test merchant's receiver is the operator's wallet, never set by the caller", () => {
  const owner = "0x2222222222222222222222222222222222222222";
  assert.equal(testMerchantConfig({ BRIH_TEST_MERCHANT_PAYTO: PAYTO }, owner)?.payTo, owner);
  assert.equal(testMerchantConfig({ BRIH_TEST_MERCHANT_PAYTO: PAYTO })?.payTo, PAYTO);
});
