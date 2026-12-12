import { NextResponse } from "next/server";
import { z } from "zod";
import { passportMode } from "@/lib/kite";
import { requireApiUser } from "@/lib/auth/session";
import {
  checkConnect,
  disconnect,
  pairConnect,
  startConnect,
  viewOf,
} from "@/lib/passport/connect";
import { withUserKpass } from "@/lib/passport/user-kpass";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BodySchema = z.discriminatedUnion("step", [
  z.object({ step: z.literal("start") }),
  z.object({ step: z.literal("pair"), code: z.string().max(64) }),
  z.object({ step: z.literal("check") }),
  z.object({ step: z.literal("disconnect") }),
]);

/**
 * Connect the signed-in user's own Kite Passport to their Brih account.
 * Every step runs kpass with only this user's saved login.
 */
export async function POST(req: Request) {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  const uid = me.user.id;
  try {
    const body = BodySchema.parse(await req.json());
    if (passportMode() !== "live" && body.step !== "disconnect") {
      return NextResponse.json(
        {
          error:
            "Demo mode: this site runs a demo Passport session for each account. Connecting a real Kite Passport is turned on when the site runs with KITE_PASSPORT_MODE=live.",
          connection: viewOf(me.user.passport),
        },
        { status: 409 },
      );
    }
    const connection =
      body.step === "start"
        ? await withUserKpass(uid, startConnect, { fresh: true })
        : body.step === "pair"
          ? await withUserKpass(uid, pairConnect(body.code))
          : body.step === "check"
            ? await withUserKpass(uid, checkConnect)
            : passportMode() === "live"
              ? await withUserKpass(uid, disconnect)
              : await withUserKpass(uid, async () => ({ result: viewOf(null), link: null }));
    return NextResponse.json({ connection });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Kite Passport connect failed" },
      { status: 400 },
    );
  }
}
