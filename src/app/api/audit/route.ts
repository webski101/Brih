import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth/session";
import { z } from "zod";
import { GraphAuditOut, runGraph } from "@/lib/graph-runner";
import { configuredGraphs, getGraphId } from "@/lib/graphs";
import { auditReceiptFallback } from "@/lib/receipt-audit";
import { applyAuditReplyGuard } from "@/lib/seller-reply-guard";
import { hasServKey } from "@/lib/serv";
import type { AuditResult } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const BodySchema = z.object({
  clearance: z.object({
    verdict: z.enum(["allow", "cap", "deny"]),
    approvedAmountUsdc: z.number().nullable(),
    payee: z.string(),
    merchantId: z.string(),
    requestedAmountUsdc: z.number(),
    runId: z.string(),
  }),
  payment: z.object({
    paidAmountUsdc: z.number(),
    paidPayee: z.string(),
    paidMerchantId: z.string(),
    txRef: z.string().default("demo-tx"),
  }),
  delivery: z.object({
    sellerReply: z.string(),
    claimedState: z.enum(["delivered", "partial", "not_delivered", "unknown"]).default("delivered"),
  }),
});

export async function POST(req: Request) {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  try {
    const body = BodySchema.parse(await req.json());
    let audit: AuditResult;
    if (getGraphId("audit") && hasServKey()) {
      try {
        const live = await runGraph("audit", "receipt-audit", GraphAuditOut, body);
        audit = {
          ...live.data,
          clearanceRunId: live.data.clearanceRunId ?? body.clearance.runId,
          trace: live.trace,
        };
      } catch (err) {
        audit = auditReceiptFallback(body);
        audit.trace = {
          ...audit.trace,
          error: err instanceof Error ? err.message : String(err),
          note: `Graph call failed, fallback covered it. ${audit.trace.note}`,
        };
      }
    } else {
      audit = auditReceiptFallback(body);
    }
    audit = applyAuditReplyGuard(audit, {
      sellerReply: body.delivery.sellerReply,
      merchantId: body.clearance.merchantId,
    });
    return NextResponse.json({ audit, graphs: configuredGraphs() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Audit failed" },
      { status: 400 },
    );
  }
}
