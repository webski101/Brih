import { z } from "zod";

export const PolicySchema = z.object({
  dailyCapUsdc: z.number().min(0).default(150),
  maxTicketUsdc: z.number().min(0).default(40),
  allowUnknownMerchants: z.boolean().default(false),
  maxTipUsdc: z.number().min(0).default(5),
  allowedMerchants: z.string().default("amazon,uber,openai,kite-catalog"),
  deniedMerchants: z.string().default("casino,mixer"),
  notes: z
    .string()
    .default("Refuse unknown merchants. Cap tips. Never exceed daily budget."),
});

export type Policy = z.infer<typeof PolicySchema>;

export const DEFAULT_POLICY: Policy = {
  dailyCapUsdc: 150,
  maxTicketUsdc: 40,
  allowUnknownMerchants: false,
  maxTipUsdc: 5,
  allowedMerchants: "amazon,uber,openai,kite-catalog",
  deniedMerchants: "casino,mixer",
  notes: "Refuse unknown merchants. Cap tips. Never exceed daily budget.",
};

export const PaymentIntentSchema = z.object({
  payee: z.string().min(1),
  merchantId: z.string().min(1),
  amountUsdc: z.number().positive(),
  reason: z.string().min(1),
  category: z.enum(["goods", "api", "transfer", "tip", "other"]).default("goods"),
  /** x402 endpoint to pay through Kite Passport once cleared (live mode). */
  paymentUrl: z.string().url().optional(),
  paymentMethod: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
});

export type PaymentIntent = z.infer<typeof PaymentIntentSchema>;

export const ClearanceSchema = z.object({
  verdict: z.enum(["allow", "cap", "deny"]),
  approvedAmountUsdc: z.number().nullable(),
  reasons: z.array(z.string()).min(1),
  policyChecks: z.object({
    dailyOk: z.boolean(),
    ticketOk: z.boolean(),
    merchantOk: z.boolean(),
    tipOk: z.boolean(),
    passportOk: z.boolean(),
  }),
  passportNote: z.string().nullable(),
  confidence: z.number().min(0).max(1),
});

export type Clearance = z.infer<typeof ClearanceSchema>;

export type PassportSession = {
  agentId: string;
  mode: "mock" | "live";
  /** Kite Passport session id (`session_…`) when live; null for the mock or when none is active. */
  sessionId?: string | null;
  /** Task the owner approved with their passkey (live only). */
  taskSummary?: string | null;
  budgetUsdc: number;
  spentUsdc: number;
  remainingUsdc: number;
  maxPerTxUsdc: number;
  expiresAt: string;
  status: "active" | "exhausted" | "expired" | "missing";
  /** Why the live session could not be read, if it could not. */
  error?: string | null;
};

/**
 * What happened to the money after Brih's verdict.
 * DENY never reaches Passport. ALLOW pays through the Passport session.
 * CAP pays only if the merchant's real price fits under the cap.
 */
export type Settlement = {
  status: "settled" | "blocked" | "skipped" | "failed" | "pending";
  mode: "mock" | "live";
  note: string;
  sessionId: string | null;
  /** Amount Passport actually paid, in USD. */
  paidUsdc: number | null;
  asset: string | null;
  /** Price the merchant's x402 challenge asked for (live), if Brih preflighted it. */
  merchantPriceUsdc: number | null;
  /** Who receives the money: the payTo wallet from the merchant's own x402 quote. */
  merchantPayTo?: string | null;
  /** Shown instead of merchantPayTo when the receiver is a known shop that keeps its wallet private. */
  merchantLabel?: string | null;
  /** Network of that quote, e.g. eip155:8453 (Base). */
  merchantNetwork?: string | null;
  idempotencyKey: string | null;
  /** On-chain settlement hash, from the Passport response or its activity feed. */
  txHash: string | null;
  /** Passport payment or activity id that ties the receipt to the owner's dashboard. */
  passportRef: string | null;
  chainId: number | null;
  merchantStatus: number | null;
  errorCode: string | null;
  /** Where the money stands when a payment didn't settle cleanly (see payment-outcome.ts). */
  funds?: "none" | "unknown" | "held" | "charged" | null;
  /** Whether this payment may be sent again, and with which idempotency key. */
  retry?: "new_key" | "same_key" | "after_fix" | "never" | null;
  /** What the payer can do now. */
  nextStep?: string | null;
  /** A Kite page that helps with the next step (https only). */
  link?: string | null;
  /** Kite payment id of a held or pending payment, to check its result later. */
  paymentId?: string | null;
  /** Kite's results for earlier held payments that arrived with this reply. */
  updates?: string[];
};

export const GraphStepKindSchema = z.enum(["script", "decision", "agent"]);
export type GraphStepKind = z.infer<typeof GraphStepKindSchema>;

export type GraphStepVisit = {
  id: string;
  kind: GraphStepKind;
  label: string;
  status: "ran" | "skipped";
  costUsd: number;
  detail?: string;
};

export type GraphTrace = {
  graph: "policy-compiler" | "clearance" | "receipt-audit";
  graphId: string | null;
  runId: string | null;
  source: "graph" | "fallback";
  shortCircuit: boolean;
  durationMs: number;
  /** Fallback paths cost $0. Live graph runs report tokens; dollar cost lives in the OpenServ console. */
  costUsd: number | null;
  tokens: { input: number; output: number } | null;
  error: string | null;
  path: GraphStepVisit[];
  note: string;
};

export type CompiledPolicyResult = {
  status: "complete" | "ambiguous" | "conflicting";
  policy: Policy;
  policyHash: string;
  missingFields: string[];
  conflicts: string[];
  questionForOwner: string | null;
  summary: string;
  trace: GraphTrace;
};

export type AuditResult = {
  disposition: "pin" | "watch" | "quarantine";
  deliveryState: "delivered" | "partial" | "not_delivered" | "suspicious";
  amountMatch: boolean;
  payeeMatch: boolean;
  shortCircuit: boolean;
  reasons: string[];
  pinnedMerchantId: string | null;
  quarantinedMerchantId: string | null;
  clearanceRunId: string;
  confidence: number;
  trace: GraphTrace;
};

export type Receipt = {
  id: string;
  createdAt: string;
  intent: PaymentIntent;
  policy: Policy;
  clearance: Clearance;
  source: "serv" | "mock";
  shadowAgent: "passed" | "revised" | "skipped" | "exhausted";
  passport: PassportSession;
  settlement?: Settlement;
  trace?: GraphTrace;
  riskTier?: "low" | "medium" | "high";
  injectionSuspected?: boolean;
};
