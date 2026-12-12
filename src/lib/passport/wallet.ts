import { kpass, type KpassRunner } from "./kpass";

/** Pick the Base receive address out of `kpass wallet address` output. */
export function baseAddressFrom(out: Record<string, unknown>): string | null {
  const wallets = Array.isArray(out.wallets) ? (out.wallets as Record<string, unknown>[]) : [];
  const base = wallets.find((w) => String(w.chain ?? "").toLowerCase() === "base");
  const addr = typeof base?.address === "string" ? base.address : null;
  return addr && /^0x[0-9a-fA-F]{40}$/.test(addr) ? addr : null;
}

/** The user's own Passport receive address on Base. Read-only: never moves money. */
export async function readBaseAddress(runner: KpassRunner): Promise<string | null> {
  return baseAddressFrom(await kpass(runner, ["wallet", "address", "--chain", "base"]));
}
