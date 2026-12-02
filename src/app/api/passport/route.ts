import { NextResponse } from "next/server";
import { getPassportSession, resetPassportSpend } from "@/lib/kite";
import { configuredGraphs } from "@/lib/graphs";
import { hasServKey } from "@/lib/serv";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    passport: getPassportSession(),
    servConfigured: hasServKey(),
    graphs: configuredGraphs(),
  });
}

export async function POST(req: Request) {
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
