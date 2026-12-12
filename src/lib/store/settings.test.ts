import { test } from "node:test";
import assert from "node:assert/strict";
import { isAdmin, MemorySettingsStore, setSettingsStore, testMerchantPayTo } from "./settings";
import type { UserRecord } from "./users";

const user = (email: string, emailVerified?: boolean): UserRecord => ({
  v: 1,
  id: "u1",
  email,
  passwordHash: "",
  createdAt: "",
  passport: null,
  emailVerified,
});

test("only a verified owner email is admin", () => {
  const env = { BRIH_ADMIN_EMAILS: "Owner@Example.com, other@example.com" };
  assert.equal(isAdmin(user("owner@example.com", true), env), true);
  assert.equal(isAdmin(user("owner@example.com", false), env), false, "password signup can't claim the owner email");
  assert.equal(isAdmin(user("someone@example.com", true), env), false);
  assert.equal(isAdmin(user("owner@example.com", true), {}), false);
});

test("owner's saved wallet wins over the env var", async () => {
  const mem = new MemorySettingsStore();
  setSettingsStore(mem);
  const envAddr = "0x1111111111111111111111111111111111111111";
  const ownerAddr = "0x3333333333333333333333333333333333333333";
  assert.equal(await testMerchantPayTo({ BRIH_TEST_MERCHANT_PAYTO: envAddr }), envAddr);
  await mem.write({ testMerchantPayTo: ownerAddr, updatedAt: null, updatedBy: null });
  assert.equal(await testMerchantPayTo({ BRIH_TEST_MERCHANT_PAYTO: envAddr }), ownerAddr);
  setSettingsStore(null);
});
