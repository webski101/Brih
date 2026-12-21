import { NextResponse } from "next/server";
import { passportMode } from "@/lib/kite";
import { requireApiUser } from "@/lib/auth/session";
import { withUserKpass } from "@/lib/passport/user-kpass";
import { checkHeldPayment, isPaymentId } from "@/lib/passport/payment-outcome";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The result of one of the signed-in user's own held or pending Passport
 * payments. Runs only with that user's kpass login, so a payment id from
 * someone else's Passport tells Kite nothing about it. Never pays.
 */
export async function GET(req: Request) {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  const paymentId = new URL(req.url).searchParams.get("paymentId");
  if (!isPaymentId(paymentId)) {
    return NextResponse.json({ error: "Missing or invalid paymentId." }, { status: 400 });
  }
  if (passportMode() !== "live" || me.user.passport?.status !== "connected") {
    return NextResponse.json({ error: "Connect your Kite Passport first." }, { status: 409 });
  }
  try {
    const result = await withUserKpass(me.user.id, async (runner) => ({
      result: await checkHeldPayment(runner, paymentId),
    }));
    return NextResponse.json(result);
  } catch (err) {
    console.error(`[payment] check failed: ${err instanceof Error ? err.message.slice(0, 200) : "unknown"}`);
    return NextResponse.json({ error: "Could not read the payment result from Kite." }, { status: 502 });
  }
}
