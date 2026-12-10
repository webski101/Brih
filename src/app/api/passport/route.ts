import { NextResponse } from "next/server";
import { getPassportSession, passportMode, resetPassportSpend } from "@/lib/kite";
import { configuredGraphs } from "@/lib/graphs";
import { hasServKey } from "@/lib/serv";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    passport: await getPassportSession(),
    servConfigured: hasServKey(),
    graphs: configuredGraphs(),
  });
}

/** Resets the demo session's spend. A live Passport session's spend belongs to Kite and can't be reset here. */
export async function POST(req: Request) {
  if (passportMode() === "live") {
    return NextResponse.json(
      { error: "Live Kite Passport spend is tracked by Passport and can't be reset." },
      { status: 409 },
    );
  }
  try {
    const body = (await req.json().catch(() => ({}))) as { seed?: number };
    const passport = resetPassportSpend(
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
