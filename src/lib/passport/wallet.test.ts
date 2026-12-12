import { test } from "node:test";
import assert from "node:assert/strict";
import { baseAddressFrom } from "./wallet";

test("reads the Base receive address from kpass wallet output", () => {
  const addr = "0x1234567890abcdef1234567890abcdef12345678";
  assert.equal(
    baseAddressFrom({ wallets: [{ chain: "solana", address: "9xQe" }, { chain: "base", vm_family: "evm", address: addr }] }),
    addr,
  );
  assert.equal(baseAddressFrom({ wallets: [{ chain: "base", address: "0x12" }] }), null);
  assert.equal(baseAddressFrom({}), null);
});
