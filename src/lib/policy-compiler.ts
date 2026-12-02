import { PolicySchema, type CompiledPolicyResult, type Policy } from "@/lib/types";
import {
  buildTrace,
  joinMerchants,
  parseMerchantList,
  policyHash,
  step,
} from "@/lib/graph-util";

const DEFAULTS: Pick<
  Policy,
  "dailyCapUsdc" | "maxTicketUsdc" | "maxTipUsdc" | "allowUnknownMerchants"
> = {
  dailyCapUsdc: 150,
  maxTicketUsdc: 40,
  maxTipUsdc: 5,
  allowUnknownMerchants: false,
};

function numbersFor(
  text: string,
  patterns: RegExp[],
): number[] {
  const found: number[] = [];
  for (const pattern of patterns) {
    const copy = new RegExp(pattern.source, pattern.flags);
    let m: RegExpExecArray | null;
    while ((m = copy.exec(text))) {
      const n = Number(String(m[1]).replace(/,/g, ""));
      if (Number.isFinite(n) && n >= 0 && !found.includes(n)) found.push(n);
    }
  }
  return found;
}

function pickUnique(values: number[]): {
  value: number | null;
  conflict: number[] | null;
} {
  if (values.length === 0) return { value: null, conflict: null };
  if (values.length === 1) return { value: values[0]!, conflict: null };
  return { value: null, conflict: values };
}

function extractUnknownRule(text: string): boolean | null {
  const allow =
    /allow(s|ed)? (unknown|unlisted|off-list) merchants/i.test(text) ||
    /unknown merchants are (ok|allowed|fine)/i.test(text);
  const deny =
    /refuse unknown/i.test(text) ||
    /never pay unknown/i.test(text) ||
    /allowlist only/i.test(text) ||
    /unknown merchants? (are )?(blocked|denied|refused)/i.test(text);
  if (allow && !deny) return true;
  if (deny && !allow) return false;
  if (allow && deny) return null;
  return null;
}

export function compilePolicyFallback(input: {
  policyText: string;
  merchantsAllow?: string;
  merchantsDeny?: string;
  allowUnknownMerchantsHint?: boolean;
}): CompiledPolicyResult {
  const started = Date.now();
  const policyText = input.policyText.trim();
  const hint = Boolean(input.allowUnknownMerchantsHint);

  const daily = pickUnique(
    numbersFor(policyText, [
      /daily (?:cap|budget|limit|spend)\s*(?:of|is|:)?\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)/gi,
      /(?:cap|budget|limit)\s*(?:of|is|:)?\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:usdc|usd)?\s*(?:per day|a day|daily)/gi,
    ]),
  );
  const ticket = pickUnique(
    numbersFor(policyText, [
      /max(?:imum)? (?:ticket|per (?:payment|tx|transaction)|single payment)\s*(?:of|is|:)?\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)/gi,
      /ticket\s*(?:of|is|:)?\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)/gi,
    ]),
  );
  const tip = pickUnique(
    numbersFor(policyText, [
      /(?:max(?:imum)? )?tips?(?: limit)?\s*(?:of|is|no more than|at most|:)?\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)/gi,
    ]),
  );

  const textAllow = parseMerchantList(
    (policyText.match(
      /(?:only|allow(?:list)?|allowed(?: merchants)?)[:\s]+([a-z0-9,\s&-]+?)(?:\.|;|block|deny|never|$)/i,
    )?.[1] ?? ""),
  );
  const textDeny = parseMerchantList(
    (policyText.match(
      /(?:block|deny(?:list)?|never pay)[:\s]+([a-z0-9,\s&-]+?)(?:\.|;|allow|only|$)/i,
    )?.[1] ?? ""),
  );

  const allowed = joinMerchants([
    ...parseMerchantList(input.merchantsAllow ?? ""),
    ...textAllow,
  ]);
  let deniedList = [
    ...parseMerchantList(input.merchantsDeny ?? ""),
    ...textDeny,
  ];
  const deniedSet = new Set(deniedList);
  const allowedClean = joinMerchants(
    parseMerchantList(allowed).filter((m) => !deniedSet.has(m)),
  );
  const denied = joinMerchants(deniedList);

  const unknownFromText = extractUnknownRule(policyText);
  const missingFields: string[] = [];
  const conflicts: string[] = [];

  if (daily.conflict) {
    conflicts.push(`Daily cap is stated as ${daily.conflict.join(" and ")}.`);
  }
  if (ticket.conflict) {
    conflicts.push(`Max ticket is stated as ${ticket.conflict.join(" and ")}.`);
  }
  if (tip.conflict) {
    conflicts.push(`Max tip is stated as ${tip.conflict.join(" and ")}.`);
  }

  let dailyCapUsdc = daily.value;
  let maxTicketUsdc = ticket.value;
  let maxTipUsdc = tip.value;
  if (dailyCapUsdc == null) missingFields.push("dailyCapUsdc");
  if (maxTicketUsdc == null) missingFields.push("maxTicketUsdc");
  if (maxTipUsdc == null) missingFields.push("maxTipUsdc");

  let allowUnknown: boolean;
  if (unknownFromText != null) {
    allowUnknown = unknownFromText;
    if (input.allowUnknownMerchantsHint != null && hint !== unknownFromText) {
      conflicts.push(
        "The text and the allow-unknown hint disagree about unknown merchants.",
      );
    }
  } else if (input.allowUnknownMerchantsHint != null) {
    allowUnknown = hint;
  } else {
    allowUnknown = DEFAULTS.allowUnknownMerchants;
    missingFields.push("allowUnknownMerchants");
  }

  if (
    dailyCapUsdc != null &&
    maxTicketUsdc != null &&
    maxTicketUsdc > dailyCapUsdc
  ) {
    conflicts.push("Max ticket is higher than the daily cap.");
  }

  const status = conflicts.length
    ? "conflicting"
    : missingFields.length
      ? "ambiguous"
      : "complete";

  if (dailyCapUsdc == null) dailyCapUsdc = DEFAULTS.dailyCapUsdc;
  if (maxTicketUsdc == null) maxTicketUsdc = DEFAULTS.maxTicketUsdc;
  if (maxTipUsdc == null) maxTipUsdc = DEFAULTS.maxTipUsdc;
  if (maxTicketUsdc > dailyCapUsdc) maxTicketUsdc = dailyCapUsdc;

  const policy = PolicySchema.parse({
    dailyCapUsdc,
    maxTicketUsdc,
    maxTipUsdc,
    allowUnknownMerchants: allowUnknown,
    allowedMerchants: allowedClean,
    deniedMerchants: denied,
    notes: policyText || "Compiled policy.",
  });
  const hash = policyHash({
    dailyCapUsdc: policy.dailyCapUsdc,
    maxTicketUsdc: policy.maxTicketUsdc,
    maxTipUsdc: policy.maxTipUsdc,
    allowUnknownMerchants: policy.allowUnknownMerchants,
    allowedMerchants: policy.allowedMerchants,
    deniedMerchants: policy.deniedMerchants,
  });

  const questionForOwner =
    status === "complete"
      ? null
      : conflicts[0] ??
        `Confirm defaults for ${missingFields.join(", ")}.`;

  const summary =
    status === "complete"
      ? `Compiled a complete policy from your text. Hash ${hash}.`
      : status === "conflicting"
        ? `The text conflicts. I proposed conservative caps. ${questionForOwner}`
        : `Some fields were not stated, so defaults were used. ${questionForOwner}`;

  const needsAgent = status !== "complete";
  const path = [
    step("validate_input", "script", "Validate input", "ran"),
    step("extract_amounts", "script", "Extract caps from text", "ran"),
    step("parse_merchant_lists", "script", "Parse merchant lists", "ran"),
    step("extract_unknown_merchant_rule", "script", "Read unknown-merchant rule", "ran"),
    step("detect_gaps_and_conflicts", "script", "Detect gaps and conflicts", "ran", `${missingFields.length} missing, ${conflicts.length} conflicts`),
    step("completeness", "decision", "Completeness (Jev)", "ran", status),
    step(
      "resolve_ambiguity",
      "agent",
      "Resolve ambiguity",
      needsAgent ? "ran" : "skipped",
    ),
    step("emit_policy", "script", "Emit policy + hash", "ran", hash),
    step(
      "write_summary",
      "agent",
      "Write owner summary",
      needsAgent ? "ran" : "skipped",
    ),
    step("package_output", "script", "Package output", "ran"),
  ];

  return {
    status,
    policy,
    policyHash: hash,
    missingFields,
    conflicts,
    questionForOwner,
    summary,
    trace: buildTrace({
      graph: "policy-compiler",
      source: "fallback",
      shortCircuit: !needsAgent,
      durationMs: Date.now() - started,
      path,
      note: needsAgent
        ? "Fallback compiler. The live graph will run the ambiguity agent only on this branch."
        : "Fallback compiler. Complete policy — scripts only, no agent.",
    }),
  };
}
