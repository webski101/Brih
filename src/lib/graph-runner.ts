import { z } from "zod";
import { callGraph, getGraphId } from "@/lib/graphs";
import { buildTrace } from "@/lib/graph-util";
import { PolicySchema, type GraphStepKind, type GraphStepVisit, type GraphTrace } from "@/lib/types";

const DECISIONS = new Set([
  "completeness",
  "hard_refuse",
  "risk_tier",
  "needs_deep_review",
  "hard_quarantine",
  "delivery_state",
  "final_disposition",
]);
const AGENTS = new Set([
  "resolve_ambiguity",
  "write_summary",
  "match_reason_to_payee",
  "adversarial_review",
  "write_receipt",
  "review_suspicious_delivery",
  "write_audit_note",
]);

export const PLANNED: Record<"policy-compiler" | "clearance" | "receipt-audit", string[]> = {
  "policy-compiler": [
    "validate_input", "extract_amounts", "parse_merchant_lists", "extract_unknown_merchant_rule",
    "detect_gaps_and_conflicts", "completeness", "resolve_ambiguity", "emit_policy", "write_summary", "package_output",
  ],
  clearance: [
    "validate_required", "parse_merchant_lists", "hard_merchant_gate", "hard_tip_gate", "compute_caps",
    "scan_reason_heuristics", "hard_refuse", "emit_hard_deny", "risk_tier", "match_reason_to_payee",
    "needs_deep_review", "adversarial_review", "apply_verdict_rules", "write_receipt", "package_output",
  ],
  "receipt-audit": [
    "validate_input", "compare_amount", "compare_payee", "scan_reply_flags", "hard_mismatch_gate",
    "hard_quarantine", "emit_quarantine", "delivery_state", "emit_pin", "review_suspicious_delivery",
    "final_disposition", "write_audit_note", "package_output",
  ],
};

/** Kind is inferred from the step id (console shows the authoritative kind). */
export function kindOf(id: string): GraphStepKind {
  if (DECISIONS.has(id)) return "decision";
  if (AGENTS.has(id)) return "agent";
  return "script";
}

function label(id: string) {
  return id.replace(/_/g, " ");
}

export function visitsFromPath(
  graph: keyof typeof PLANNED,
  pathTaken: string[],
): GraphStepVisit[] {
  const ran: GraphStepVisit[] = pathTaken.map((id) => ({
    id, kind: kindOf(id), label: label(id), status: "ran", costUsd: 0,
  }));
  const seen = new Set(pathTaken);
  const skipped: GraphStepVisit[] = PLANNED[graph]
    .filter((id) => !seen.has(id))
    .map((id) => ({ id, kind: kindOf(id), label: label(id), status: "skipped", costUsd: 0 }));
  return [...ran, ...skipped];
}

const PathSchema = z.array(z.string()).default([]);

export const GraphClearanceOut = z.object({
  verdict: z.enum(["allow", "cap", "deny"]),
  approvedAmountUsdc: z.number().nullable(),
  reasons: z.array(z.string()).min(1),
  policyChecks: z.object({
    dailyOk: z.boolean(), ticketOk: z.boolean(), merchantOk: z.boolean(), tipOk: z.boolean(), passportOk: z.boolean(),
  }),
  passportNote: z.string().nullable(),
  confidence: z.number(),
  riskTier: z.enum(["low", "medium", "high"]),
  injectionSuspected: z.boolean(),
  shortCircuit: z.boolean(),
  pathTaken: PathSchema,
});

export const GraphPolicyOut = z.object({
  status: z.enum(["complete", "ambiguous", "conflicting"]),
  policy: PolicySchema,
  policyHash: z.string(),
  missingFields: z.array(z.string()),
  conflicts: z.array(z.string()),
  questionForOwner: z.string().nullable(),
  summary: z.string(),
});

export const GraphAuditOut = z.object({
  disposition: z.enum(["pin", "watch", "quarantine"]),
  deliveryState: z.enum(["delivered", "partial", "not_delivered", "suspicious"]),
  amountMatch: z.boolean(),
  payeeMatch: z.boolean(),
  shortCircuit: z.boolean(),
  reasons: z.array(z.string()).min(1),
  pinnedMerchantId: z.string().nullable(),
  quarantinedMerchantId: z.string().nullable(),
  clearanceRunId: z.string().nullable(),
  confidence: z.number(),
  pathTaken: PathSchema,
});

export type LiveRun<T> = {
  data: T;
  trace: GraphTrace;
  pathTaken: string[];
};

/** Runs a graph and validates its output. Throws on any failure so callers can fall back. */
export async function runGraph<S extends z.ZodTypeAny>(
  name: "policy" | "clearance" | "audit",
  graph: keyof typeof PLANNED,
  schema: S,
  input: Record<string, unknown>,
): Promise<LiveRun<z.infer<S>>> {
  const id = getGraphId(name);
  if (!id) throw new Error(`No gr_ id configured for ${name}.`);
  const res = await callGraph(id, input);
  const parsed = schema.safeParse(res.output);
  if (!parsed.success) {
    throw new Error(`Graph ${id} returned an unexpected shape: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  }
  const data = parsed.data as { pathTaken?: string[]; shortCircuit?: boolean; status?: string };
  const pathTaken = data.pathTaken ?? [];
  const path = pathTaken.length
    ? visitsFromPath(graph, pathTaken)
    : [];
  return {
    data: parsed.data,
    pathTaken,
    trace: buildTrace({
      graph,
      graphId: id,
      runId: res.runId,
      source: "graph",
      shortCircuit: Boolean(data.shortCircuit) || (graph === "policy-compiler" && data.status === "complete"),
      durationMs: res.durationMs,
      path,
      costUsd: null,
      tokens: res.tokens,
      note: "Live OpenServ graph run. Dollar cost per step is in the console Heatmap.",
    }),
  };
}
