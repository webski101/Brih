import { NextResponse } from "next/server";
import { getPassportSession, passportMode, resetPassportSpend } from "@/lib/kite";
import { configuredGraphs } from "@/lib/graphs";
import { hasServKey } from "@/lib/serv";
import { requireApiUser } from "@/lib/auth/session";
import { viewOf } from "@/lib/passport/connect";
import { isAdmin } from "@/lib/store/settings";

export const dynamic = "force-dynamic";

/** The signed-in user's own Passport session and connection. */
export async function GET() {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  return NextResponse.json({
    passport: await getPassportSession(me.user),
    connection: viewOf(me.user.passport),
    mode: passportMode(),
    email: me.user.email,
    isAdmin: isAdmin(me.user),
    servConfigured: hasServKey(),
    graphs: configuredGraphs(),
  });
}

/** Resets this user's demo session spend. A live Passport session's spend belongs to Kite and can't be reset here. */
export async function POST(req: Request) {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  if (passportMode() === "live") {
    return NextResponse.json(
      { error: "Live Kite Passport spend is tracked by Passport and can't be reset." },
      { status: 409 },
    );
  }
  try {
    const body = (await req.json().catch(() => ({}))) as { seed?: number };
    const passport = resetPassportSpend(
      me.user.id,
      typeof body.seed === "number" ? body.seed : 12.5,
    );
    return NextResponse.json({ passport, servConfigured: hasServKey() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Passport reset failed" },
      { status: 400 },
    );
  }
}
