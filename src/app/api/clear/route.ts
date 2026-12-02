import { NextResponse } from "next/server";
import { z } from "zod";
import { applyPassportSpend, getPassportSession } from "@/lib/kite";
import { clearWithServ, hasServKey } from "@/lib/serv";
import {
  PaymentIntentSchema,
  PolicySchema,
  type Receipt,
} from "@/lib/types";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  intent: PaymentIntentSchema,
  policy: PolicySchema,
  spentTodayUsdc: z.number().min(0).default(0),
  commitSpend: z.boolean().default(false),
});

export async function POST(req: Request) {
  try {
    const body = BodySchema.parse(await req.json());
    const passport = getPassportSession();

    const result = await clearWithServ({
      intent: body.intent,
      policy: body.policy,
      passport,
      spentTodayUsdc: body.spentTodayUsdc,
    });

    let nextPassport = passport;
    if (
      body.commitSpend &&
      (result.clearance.verdict === "allow" ||
        result.clearance.verdict === "cap") &&
      result.clearance.approvedAmountUsdc
    ) {
      nextPassport = applyPassportSpend(result.clearance.approvedAmountUsdc);
    }

    const receipt: Receipt = {
      id: `rcpt_${Date.now()}`,
      createdAt: new Date().toISOString(),
      intent: body.intent,
      policy: body.policy,
      clearance: result.clearance,
      source: result.source,
      shadowAgent: result.shadowAgent,
      passport: nextPassport,
      trace: result.trace,
      riskTier: result.riskTier,
      injectionSuspected: result.injectionSuspected,
    };

    return NextResponse.json({
      receipt,
      passport: nextPassport,
      servConfigured: hasServKey(),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Clearance failed" },
      { status: 400 },
    );
  }
}
