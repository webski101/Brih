import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth/session";
import { z } from "zod";
import { GraphPolicyOut, runGraph, visitsFromPath } from "@/lib/graph-runner";
import { configuredGraphs, getGraphId } from "@/lib/graphs";
import { hasServKey } from "@/lib/serv";
import { compilePolicyFallback } from "@/lib/policy-compiler";
import type { CompiledPolicyResult } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const BodySchema = z.object({
  policyText: z.string(),
  merchantsAllow: z.string().optional().default(""),
  merchantsDeny: z.string().optional().default(""),
  allowUnknownMerchantsHint: z.boolean().optional().default(false),
});

export async function POST(req: Request) {
  const me = await requireApiUser();
  if (me instanceof NextResponse) return me;
  try {
    const body = BodySchema.parse(await req.json());
    let compiled: CompiledPolicyResult;
    if (getGraphId("policy") && hasServKey()) {
      try {
        const live = await runGraph("policy", "policy-compiler", GraphPolicyOut, {
          policyText: body.policyText,
          merchantsAllow: body.merchantsAllow,
          merchantsDeny: body.merchantsDeny,
          allowUnknownMerchantsHint: body.allowUnknownMerchantsHint,
        });
        // This graph's output has no pathTaken, so the path is inferred from the Jev completeness branch.
        const base = [
          "validate_input", "extract_amounts", "parse_merchant_lists", "extract_unknown_merchant_rule",
          "detect_gaps_and_conflicts", "completeness",
        ];
        const ran =
          live.data.status === "complete"
            ? [...base, "emit_policy", "package_output"]
            : [...base, "resolve_ambiguity", "emit_policy", "write_summary", "package_output"];
        compiled = {
          ...live.data,
          trace: {
            ...live.trace,
            path: visitsFromPath("policy-compiler", ran),
            note: "Live OpenServ graph run. Step path inferred from the completeness branch. Dollar cost per step is in the console Heatmap.",
          },
        };
      } catch (err) {
        compiled = compilePolicyFallback(body);
        compiled.trace = {
          ...compiled.trace,
          error: err instanceof Error ? err.message : String(err),
          note: `Graph call failed, fallback covered it. ${compiled.trace.note}`,
        };
      }
    } else {
      compiled = compilePolicyFallback(body);
    }
    return NextResponse.json({ compiled, graphs: configuredGraphs() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Policy compilation failed" },
      { status: 400 },
    );
  }
}
