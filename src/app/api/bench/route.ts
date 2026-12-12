import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth/session";
import { BENCH_CASES, BENCH_POLICY } from "@/lib/bench-fixtures";
import { configuredGraphs } from "@/lib/graphs";
import { clearSingleModel, clearWithServ, hasServKey } from "@/lib/serv";
import type { PassportSession } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Fixed so every run is comparable and the demo passport state is never touched.
const BENCH_PASSPORT: PassportSession = {
  agentId: "bench",
  mode: "mock",
  budgetUsdc: 150,
  spentUsdc: 12.5,
  remainingUsdc: 137.5,
  maxPerTxUsdc: 40,
  expiresAt: new Date(Date.now() + 6 * 3600_000).toISOString(),
  status: "active",
};

export async function GET() {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  return NextResponse.json({
    cases: BENCH_CASES.map(({ id, label, expect }) => ({ id, label, expect })),
    graphs: configuredGraphs(),
    servConfigured: hasServKey(),
  });
}

/** Runs ONE fixture through both engines (live graph vs a single model call). */
export async function POST(req: Request) {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  const body = (await req.json().catch(() => ({}))) as { caseId?: string };
  const testCase = BENCH_CASES.find((c) => c.id === body.caseId);
  if (!testCase) {
    return NextResponse.json({ error: "unknown caseId" }, { status: 400 });
  }
  const input = {
    intent: testCase.intent,
    policy: BENCH_POLICY,
    passport: BENCH_PASSPORT,
    spentTodayUsdc: 12.5,
  };
  const [graph, single] = await Promise.all([
    (async () => {
      const t0 = Date.now();
      const r = await clearWithServ(input);
      return { r, ms: Date.now() - t0 };
    })(),
    clearSingleModel(input),
  ]);

  return NextResponse.json({
    id: testCase.id,
    label: testCase.label,
    expect: testCase.expect,
    graph: {
      verdict: graph.r.clearance.verdict,
      approvedAmountUsdc: graph.r.clearance.approvedAmountUsdc,
      engine: graph.r.trace.source === "graph" ? "graph" : "fallback",
      ms: graph.ms,
      tokens: graph.r.trace.tokens,
      shortCircuit: graph.r.trace.shortCircuit,
      riskTier: graph.r.riskTier,
      error: graph.r.trace.error,
      runId: graph.r.trace.runId,
      path: graph.r.trace.path,
      reasons: graph.r.clearance.reasons,
    },
    single: {
      verdict: single.clearance.verdict,
      approvedAmountUsdc: single.clearance.approvedAmountUsdc,
      engine: single.engine,
      ms: single.durationMs,
      tokens: single.tokens,
      reasons: single.clearance.reasons,
    },
  });
}
