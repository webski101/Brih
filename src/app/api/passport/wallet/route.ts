import { NextResponse } from "next/server";
import { passportMode } from "@/lib/kite";
import { requireApiUser } from "@/lib/auth/session";
import { withUserKpass } from "@/lib/passport/user-kpass";
import { readBaseAddress } from "@/lib/passport/wallet";

export const dynamic = "force-dynamic";

/** The signed-in user's own Passport wallet address on Base. */
export async function GET() {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  if (passportMode() !== "live" || me.user.passport?.status !== "connected") {
    return NextResponse.json({ address: null });
  }
  try {
    const address = await withUserKpass(me.user.id, async (runner) => ({
      result: await readBaseAddress(runner),
    }));
    return NextResponse.json({ address });
  } catch (err) {
    console.log(`[wallet] failed: ${err instanceof Error ? err.message.slice(0, 200) : "unknown"}`);
    return NextResponse.json({ address: null, error: "Could not read your wallet address from Kite." });
  }
}
