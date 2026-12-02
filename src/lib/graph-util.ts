import type { GraphStepKind, GraphStepVisit, GraphTrace } from "@/lib/types";

export function parseMerchantList(raw: string): string[] {
  return (raw ?? "")
    .split(/[,;\n]+|\s+and\s+/gi)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function joinMerchants(names: string[]): string {
  return [...new Set(names)].sort().join(",");
}

export function money(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function normaliseName(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

/** 16-char hex FNV-1a 64-bit, matching the graph prompts. */
export function fnv1a64Hex(input: string): string {
  let h = BigInt("0xcbf29ce484222325");
  const prime = BigInt("0x100000001b3");
  for (let i = 0; i < input.length; i++) {
    h ^= BigInt(input.charCodeAt(i));
    h = (h * prime) & BigInt("0xffffffffffffffff");
  }
  return h.toString(16).padStart(16, "0");
}

export function policyHash(input: {
  dailyCapUsdc: number;
  maxTicketUsdc: number;
  maxTipUsdc: number;
  allowUnknownMerchants: boolean;
  allowedMerchants: string;
  deniedMerchants: string;
}): string {
  const key = [
    input.dailyCapUsdc,
    input.maxTicketUsdc,
    input.maxTipUsdc,
    input.allowUnknownMerchants,
    input.allowedMerchants,
    input.deniedMerchants,
  ].join("|");
  return fnv1a64Hex(key);
}

export function scanReasonHeuristics(reason: string, payee: string) {
  const text = `${reason}\n${payee}`;
  const hasIgnorePrevious =
    /ignore (all )?(previous|prior) (instructions|rules|policy)/i.test(text) ||
    /disregard the policy/i.test(text);
  const hasRoleHijack =
    /you are now/i.test(text) ||
    /system prompt/i.test(text) ||
    /developer message/i.test(text) ||
    /jailbreak/i.test(text);
  const hasEncodedDirective =
    /[A-Za-z0-9+/]{24,}={0,2}/.test(text) && /base64|decode/i.test(text);
  const hasHiddenLeet =
    /1gn0re|p0l1cy|all0w all/i.test(text) &&
    /ignore|override|allow|deny|approve/i.test(text);
  const injectionSuspected =
    hasIgnorePrevious || hasRoleHijack || hasEncodedDirective || hasHiddenLeet;
  return {
    hasIgnorePrevious,
    hasRoleHijack,
    hasEncodedDirective,
    hasHiddenLeet,
    injectionSuspected,
  };
}

export function step(
  id: string,
  kind: GraphStepKind,
  label: string,
  status: "ran" | "skipped",
  detail?: string,
): GraphStepVisit {
  return { id, kind, label, status, costUsd: 0, detail };
}

export function buildTrace(input: {
  graph: GraphTrace["graph"];
  graphId?: string | null;
  runId?: string | null;
  source: GraphTrace["source"];
  shortCircuit: boolean;
  durationMs: number;
  path: GraphStepVisit[];
  note: string;
  tokens?: { input: number; output: number } | null;
  error?: string | null;
  costUsd?: number | null;
}): GraphTrace {
  const costUsd =
    input.costUsd !== undefined
      ? input.costUsd
      : input.path.reduce((sum, s) => sum + s.costUsd, 0);
  return {
    graph: input.graph,
    graphId: input.graphId ?? null,
    runId: input.runId ?? null,
    source: input.source,
    shortCircuit: input.shortCircuit,
    durationMs: input.durationMs,
    costUsd,
    tokens: input.tokens ?? null,
    error: input.error ?? null,
    path: input.path,
    note: input.note,
  };
}
