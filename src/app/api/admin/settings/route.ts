import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiUser } from "@/lib/auth/session";
import { ADDRESS_RE, isAdmin, settingsStore, testMerchantPayTo } from "@/lib/store/settings";

export const dynamic = "force-dynamic";

const notFound = () => NextResponse.json({ error: "Not found." }, { status: 404 });

/** Owner only. Everyone else gets a plain 404, so the page doesn't reveal it exists. */
export async function GET() {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  if (!isAdmin(me.user)) return notFound();
  const s = await settingsStore().read();
  return NextResponse.json({ settings: s, effectiveTestMerchantPayTo: await testMerchantPayTo() });
}

const Body = z.object({
  testMerchantPayTo: z
    .string()
    .trim()
    .refine((v) => v === "" || ADDRESS_RE.test(v), "Enter a 0x wallet address (42 characters)."),
});

export async function POST(req: Request) {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  if (!isAdmin(me.user)) return notFound();
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }
  const s = await settingsStore().read();
  const next = {
    ...s,
    testMerchantPayTo: parsed.data.testMerchantPayTo || null,
    updatedAt: new Date().toISOString(),
    updatedBy: me.user.email,
  };
  await settingsStore().write(next);
  console.log(`[admin] test merchant wallet ${next.testMerchantPayTo ? "set" : "cleared"}`);
  return NextResponse.json({ settings: next, effectiveTestMerchantPayTo: await testMerchantPayTo() });
}
