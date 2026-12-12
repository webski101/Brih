import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { applyMockSpend, getPassportSession, passportMode } from "@/lib/kite";
import { requireApiUser } from "@/lib/auth/session";
import { withUserKpass } from "@/lib/passport/user-kpass";
import { settle } from "@/lib/passport/settle";
import { preflightX402, type MerchantPrice } from "@/lib/passport/x402-preflight";
import { clearWithServ, hasServKey } from "@/lib/serv";
import { testMerchantPayTo } from "@/lib/store/settings";
import {
  PaymentIntentSchema,
  PolicySchema,
  type Receipt,
  type Settlement,
} from "@/lib/types";

export const dynamic = "force-dynamic";
// A live x402 payment can take up to ~2 minutes to settle on chain.
export const maxDuration = 300;

const BodySchema = z.object({
  intent: PaymentIntentSchema,
  policy: PolicySchema,
  spentTodayUsdc: z.number().min(0).default(0),
  commitSpend: z.boolean().default(false),
  /** Reuse on a retry so Passport never pays the same intent twice. */
  idempotencyKey: z.string().min(8).max(128).optional(),
});

export async function POST(req: Request) {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  const uid = me.user.id;
  try {
    const body = BodySchema.parse(await req.json());
    const mode = passportMode();
    // Always this user's own session: their own Passport when live, their own demo session otherwise.
    const passport = await getPassportSession(me.user);

    // Live: the merchant's x402 challenge, not the agent's claim, sets the amount SERV clears.
    let intent = body.intent;
    let merchantPrice: MerchantPrice | null = null;
    let preflightError: string | null = null;
    let priceNote: string | null = null;
    if (mode === "live" && intent.paymentUrl) {
      const pre = await preflightX402(intent.paymentUrl, intent.paymentMethod ?? "GET");
      if (pre.ok) {
        merchantPrice = pre.price;
        if (Math.abs(pre.price.priceUsdc - intent.amountUsdc) > 0.005) {
          priceNote = `Merchant's x402 price is $${pre.price.priceUsdc.toFixed(2)}, not the $${intent.amountUsdc.toFixed(2)} the agent claimed. Cleared the real price.`;
          intent = { ...intent, amountUsdc: pre.price.priceUsdc };
        }
      } else {
        preflightError = pre.reason;
      }
    }

    const result = await clearWithServ({
      intent,
      policy: body.policy,
      passport,
      spentTodayUsdc: body.spentTodayUsdc,
    });
    if (priceNote) {
      result.clearance = {
        ...result.clearance,
        reasons: [priceNote, ...result.clearance.reasons],
      };
    }

    let nextPassport = passport;
    let settlement: Settlement;
    if (!body.commitSpend) {
      settlement = {
        status: "skipped",
        mode,
        note: "Preview only: nothing was sent to Passport.",
        sessionId: passport.sessionId ?? null,
        paidUsdc: null,
        asset: null,
        merchantPriceUsdc: merchantPrice?.priceUsdc ?? null,
        merchantPayTo: merchantPrice?.payTo ?? null,
        merchantNetwork: merchantPrice?.network ?? null,
        idempotencyKey: null,
        txHash: null,
        passportRef: null,
        chainId: null,
        merchantStatus: null,
        errorCode: null,
      };
    } else {
      const settleWith = (runner: Parameters<typeof settle>[0]["runner"]) =>
        settle({
          verdict: result.clearance.verdict,
          approvedAmountUsdc: result.clearance.approvedAmountUsdc,
          intent,
          session: passport,
          merchantPrice,
          preflightError,
          idempotencyKey: body.idempotencyKey ?? randomUUID(),
          runner,
        });
      // Live: pay only with this user's own kpass login. Demo: no kpass is touched.
      const out =
        mode === "live" && me.user.passport?.status === "connected"
          ? await withUserKpass(uid, async (runner) => ({ result: await settleWith(runner) }))
          : await settleWith(async () => ({
              exitCode: 3,
              json: { error: "No Kite Passport connected for this account." },
              stderr: "",
            }));
      settlement = out.settlement;
      nextPassport =
        mode === "mock" && settlement.status === "settled" && settlement.paidUsdc
          ? applyMockSpend(uid, settlement.paidUsdc)
          : out.session;
    }

    // Brih's own test shop keeps its wallet off receipts; real merchants' receivers stay visible.
    const shopWallet = settlement.merchantPayTo ? await testMerchantPayTo() : null;
    if (shopWallet && settlement.merchantPayTo?.toLowerCase() === shopWallet.toLowerCase()) {
      settlement = { ...settlement, merchantPayTo: null, merchantLabel: "Brih test shop" };
    }

    const receipt: Receipt = {
      id: `rcpt_${Date.now()}`,
      createdAt: new Date().toISOString(),
      intent,
      policy: body.policy,
      clearance: result.clearance,
      source: result.source,
      shadowAgent: result.shadowAgent,
      passport: nextPassport,
      settlement,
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
