import { NextResponse } from "next/server";
import { z } from "zod";
import { passportMode } from "@/lib/kite";
import { policyToDelegation } from "@/lib/passport/delegation";
import { requireApiUser } from "@/lib/auth/session";
import { withUserKpass } from "@/lib/passport/user-kpass";
import { checkSessionRequest, requestSessionFromPolicy } from "@/lib/passport/request";
import { PolicySchema } from "@/lib/types";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  policy: PolicySchema,
  /** false = preview only (nothing sent). true = create the passkey approval request. */
  send: z.boolean().default(false),
});

/** Turn the Brih policy into a Kite Passport session request. */
export async function POST(req: Request) {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  try {
    const body = BodySchema.parse(await req.json());
    if (passportMode() !== "live") {
      // Demo mode: show exactly what Brih would ask Passport for.
      return NextResponse.json({
        stage: "preview",
        delegation: policyToDelegation(body.policy),
        userMessage: "Demo mode: set KITE_PASSPORT_MODE=live to send this to Kite Passport for passkey approval.",
        approvalUrl: null,
        requestId: null,
        sessionId: null,
        errorCode: null,
      });
    }
    if (me.user.passport?.status !== "connected") {
      return NextResponse.json(
        { error: "Connect your Kite Passport first." },
        { status: 409 },
      );
    }
    const agentLabel = me.user.passport.agentId ?? process.env.KITE_AGENT_ID;
    const result = await withUserKpass(me.user.id, async (runner) => ({
      result: await requestSessionFromPolicy(runner, body.policy, {
        send: body.send,
        agentLabel,
      }),
    }));
    return NextResponse.json(result, { status: result.stage === "error" ? 502 : 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Session request failed" },
      { status: 400 },
    );
  }
}

/** Check whether the owner has approved a pending request: GET ?requestId=req_… */
export async function GET(req: Request) {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  const requestId = new URL(req.url).searchParams.get("requestId") ?? "";
  if (passportMode() !== "live") {
    return NextResponse.json({ error: "Passport is in demo mode." }, { status: 409 });
  }
  if (me.user.passport?.status !== "connected") {
    return NextResponse.json({ error: "Connect your Kite Passport first." }, { status: 409 });
  }
  const result = await withUserKpass(me.user.id, async (runner) => ({
    result: await checkSessionRequest(runner, requestId),
  }));
  return NextResponse.json(result, { status: result.stage === "error" ? 502 : 200 });
}
