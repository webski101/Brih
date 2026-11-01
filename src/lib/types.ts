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
  budgetUsdc: number;
  spentUsdc: number;
  remainingUsdc: number;
  maxPerTxUsdc: number;
  expiresAt: string;
  status: "active" | "exhausted" | "expired";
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
};
