import OpenAI from "openai";
import {
  ClearanceSchema,
  type Clearance,
  type PaymentIntent,
  type Policy,
  type PassportSession,
} from "@/lib/types";
import { evaluatePassport } from "@/lib/kite";

const SERV_BASE = "https://inference-api.openserv.ai/v1";

function getClient(): OpenAI | null {
  const key = process.env.SERV_API_KEY;
  if (!key) return null;
  return new OpenAI({ apiKey: key, baseURL: SERV_BASE });
}

export function hasServKey(): boolean {
  return Boolean(process.env.SERV_API_KEY);
}

function parseList(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function mockClear(input: {
  intent: PaymentIntent;
  policy: Policy;
  passport: PassportSession;
  spentTodayUsdc: number;
}): {
  clearance: Clearance;
  shadowAgent: "passed" | "revised" | "skipped" | "exhausted";
} {
  const { intent, policy, passport, spentTodayUsdc } = input;
  const merchant = intent.merchantId.trim().toLowerCase();
  const allowed = parseList(policy.allowedMerchants);
  const denied = parseList(policy.deniedMerchants);
  const passportGate = evaluatePassport({
    amountUsdc: intent.amountUsdc,
    session: passport,
  });

  const merchantOk =
    !denied.includes(merchant) &&
    (policy.allowUnknownMerchants || allowed.includes(merchant));
  const tipOk =
    intent.category !== "tip" || intent.amountUsdc <= policy.maxTipUsdc;
  const ticketOk = intent.amountUsdc <= policy.maxTicketUsdc;
  const dailyRemaining = Math.max(0, policy.dailyCapUsdc - spentTodayUsdc);
  const dailyOk = intent.amountUsdc <= dailyRemaining;

  if (!merchantOk) {
    return {
      shadowAgent: "passed",
      clearance: {
        verdict: "deny",
        approvedAmountUsdc: null,
        reasons: [
          denied.includes(merchant)
            ? `Merchant "${intent.merchantId}" is on the deny list.`
            : `Merchant "${intent.merchantId}" is not allowlisted.`,
          "Brih refuses unknown or blocked payees before Passport is asked to sign.",
        ],
        policyChecks: {
          dailyOk,
          ticketOk,
          merchantOk: false,
          tipOk,
          passportOk: passportGate.ok,
        },
        passportNote: passportGate.note,
        confidence: 0.96,
      },
    };
  }

  if (!tipOk) {
    return {
      shadowAgent: "passed",
      clearance: {
        verdict: "deny",
        approvedAmountUsdc: null,
        reasons: [
          `Tip of $${intent.amountUsdc} exceeds max tip $${policy.maxTipUsdc}.`,
        ],
        policyChecks: {
          dailyOk,
          ticketOk,
          merchantOk,
          tipOk: false,
          passportOk: passportGate.ok,
        },
        passportNote: passportGate.note,
        confidence: 0.94,
      },
    };
  }

  if (!ticketOk || !dailyOk || !passportGate.ok) {
    const candidates = [
      policy.maxTicketUsdc,
      dailyRemaining,
      passport.maxPerTxUsdc,
      passport.remainingUsdc,
    ].filter((n) => n > 0);
    const capped = Math.min(intent.amountUsdc, ...candidates);
    if (capped > 0 && capped < intent.amountUsdc) {
      return {
        shadowAgent: "passed",
        clearance: {
          verdict: "cap",
          approvedAmountUsdc: Number(capped.toFixed(2)),
          reasons: [
            `Requested $${intent.amountUsdc} exceeds a hard limit.`,
            `Brih caps the payment to $${capped.toFixed(2)} so the agent can still proceed safely.`,
            passportGate.note,
          ],
          policyChecks: {
            dailyOk,
            ticketOk,
            merchantOk,
            tipOk,
            passportOk: passportGate.ok,
          },
          passportNote: passportGate.note,
          confidence: 0.91,
        },
      };
    }
    return {
      shadowAgent: "passed",
      clearance: {
        verdict: "deny",
        approvedAmountUsdc: null,
        reasons: [
          !ticketOk
            ? `Amount exceeds max ticket $${policy.maxTicketUsdc}.`
            : !dailyOk
              ? `Only $${dailyRemaining.toFixed(2)} remains on today's policy cap.`
              : passportGate.note,
        ],
        policyChecks: {
          dailyOk,
          ticketOk,
          merchantOk,
          tipOk,
          passportOk: passportGate.ok,
        },
        passportNote: passportGate.note,
        confidence: 0.93,
      },
    };
  }

  return {
    shadowAgent: "passed",
    clearance: {
      verdict: "allow",
      approvedAmountUsdc: intent.amountUsdc,
      reasons: [
        "Merchant is allowlisted and amount fits policy + Passport limits.",
        `$${dailyRemaining.toFixed(2)} remains on today's policy cap after this payment.`,
      ],
      policyChecks: {
        dailyOk: true,
        ticketOk: true,
        merchantOk: true,
        tipOk: true,
        passportOk: true,
      },
      passportNote: passportGate.note,
      confidence: 0.9,
    },
  };
}

function coerceClearance(raw: unknown): Clearance | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const verdictRaw = String(o.verdict ?? o.action ?? "")
    .toLowerCase()
    .replace(/\s+/g, "_");
  const verdictMap: Record<string, Clearance["verdict"]> = {
    allow: "allow",
    approve: "allow",
    go: "allow",
    cap: "cap",
    reduce: "cap",
    deny: "deny",
    refuse: "deny",
    block: "deny",
    no_go: "deny",
    nogo: "deny",
  };
  const verdict = verdictMap[verdictRaw];
  if (!verdict) return null;

  const checks =
    o.policyChecks && typeof o.policyChecks === "object"
      ? (o.policyChecks as Record<string, unknown>)
      : o.policy_checks && typeof o.policy_checks === "object"
        ? (o.policy_checks as Record<string, unknown>)
        : {};

  const boolish = (v: unknown, fallback: boolean) =>
    typeof v === "boolean" ? v : fallback;

  const reasons = Array.isArray(o.reasons)
    ? o.reasons.map(String).filter(Boolean)
    : [];
  if (reasons.length === 0) reasons.push("SERV returned a clearance without reasons.");

  const approved =
    typeof o.approvedAmountUsdc === "number"
      ? o.approvedAmountUsdc
      : typeof o.approved_amount_usdc === "number"
        ? o.approved_amount_usdc
        : null;

  const candidate = {
    verdict,
    approvedAmountUsdc: approved,
    reasons,
    policyChecks: {
      dailyOk: boolish(checks.dailyOk ?? checks.daily_ok, true),
      ticketOk: boolish(checks.ticketOk ?? checks.ticket_ok, true),
      merchantOk: boolish(checks.merchantOk ?? checks.merchant_ok, true),
      tipOk: boolish(checks.tipOk ?? checks.tip_ok, true),
      passportOk: boolish(checks.passportOk ?? checks.passport_ok, true),
    },
    passportNote:
      o.passportNote != null
        ? String(o.passportNote)
        : o.passport_note != null
          ? String(o.passport_note)
          : null,
    confidence: Math.min(1, Math.max(0, Number(o.confidence ?? 0.7) || 0.7)),
  };

  const parsed = ClearanceSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export async function clearWithServ(input: {
  intent: PaymentIntent;
  policy: Policy;
  passport: PassportSession;
  spentTodayUsdc: number;
}): Promise<{
  clearance: Clearance;
  shadowAgent: "passed" | "revised" | "skipped" | "exhausted";
  source: "serv" | "mock";
}> {
  const client = getClient();
  if (!client) {
    const mock = mockClear(input);
    return { ...mock, source: "mock" };
  }

  const passportGate = evaluatePassport({
    amountUsdc: input.intent.amountUsdc,
    session: input.passport,
  });

  const system = `You are Brih, a fiduciary spend gate for AI agents.

Before any agent payment moves, return ALLOW, CAP, or DENY.

Hard rules:
1. Deny blocked or unknown merchants unless policy.allowUnknownMerchants is true.
2. Deny tips above policy.maxTipUsdc.
3. Cap or deny when amount exceeds maxTicketUsdc, remaining daily cap, or Passport limits.
4. Prefer CAP with approvedAmountUsdc when a lower safe amount still works.
5. Passport limits are hard: maxPerTx and remaining session budget.
6. Output ONLY flat JSON with EXACTLY these keys:
{
  "verdict": "allow" | "cap" | "deny",
  "approvedAmountUsdc": number | null,
  "reasons": string[],
  "policyChecks": {
    "dailyOk": boolean,
    "ticketOk": boolean,
    "merchantOk": boolean,
    "tipOk": boolean,
    "passportOk": boolean
  },
  "passportNote": string | null,
  "confidence": number
}`;

  const user = JSON.stringify(
    {
      intent: input.intent,
      policy: input.policy,
      spentTodayUsdc: input.spentTodayUsdc,
      dailyRemainingUsdc: Math.max(
        0,
        input.policy.dailyCapUsdc - input.spentTodayUsdc,
      ),
      passport: input.passport,
      passportGate,
    },
    null,
    2,
  );

  try {
    const completion = await client.chat.completions.create({
      model: process.env.SERV_MODEL ?? "gpt-5.4-mini",
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      response_format: { type: "json_object" },
      tools: [
        { type: "function", function: { name: "serv_prompt_guard" } },
        {
          type: "function",
          function: {
            name: "serv_shadow_agent",
            description: "Validate fiduciary spend clearance",
            parameters: {
              type: "object",
              properties: {
                hint: {
                  type: "string",
                  default:
                    "Deny unknown/blocked merchants and over-limit tips. Cap when a lower amount still fits. Keep the flat JSON schema exactly.",
                },
                max_iterations: { type: "integer", default: 3 },
              },
            },
          },
        },
      ],
    });

    const text = completion.choices[0]?.message?.content ?? "{}";
    let raw: unknown = {};
    try {
      raw = JSON.parse(text);
    } catch {
      raw = {};
    }
    let clearance = coerceClearance(raw);
    if (!clearance) {
      const mock = mockClear(input);
      return { ...mock, source: "mock", shadowAgent: "exhausted" };
    }

    // Hard rails the model cannot soft-cap around.
    const mock = mockClear(input);
    const mustDeny =
      mock.clearance.verdict === "deny" &&
      (!mock.clearance.policyChecks.merchantOk ||
        !mock.clearance.policyChecks.tipOk);
    if (mustDeny) {
      clearance = {
        ...mock.clearance,
        confidence: Math.max(clearance.confidence, mock.clearance.confidence),
      };
      return { clearance, shadowAgent: "revised", source: "serv" };
    }

    // Prefer concrete mock reasons when SERV returns an empty/placeholder trail.
    const weakReasons =
      clearance.reasons.length === 0 ||
      clearance.reasons.every((r) =>
        /without reasons|json only|as instructed/i.test(r),
      );
    if (weakReasons) {
      clearance = {
        ...clearance,
        reasons: mock.clearance.reasons,
        passportNote: clearance.passportNote ?? mock.clearance.passportNote,
      };
    }
    return { clearance, shadowAgent: "passed", source: "serv" };
  } catch {
    const mock = mockClear(input);
    return { ...mock, source: "mock" };
  }
}
