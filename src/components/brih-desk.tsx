"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { logout } from "@/app/actions/auth";
import { GraphTracePanel } from "@/components/graph-trace-panel";
import { PassportConnect } from "@/components/passport-connect";
import type { ConnectView } from "@/lib/passport/connect";
import { policyDrift, type PassportDelegation } from "@/lib/passport/delegation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  DEFAULT_POLICY,
  type Clearance,
  type PassportSession,
  type PaymentIntent,
  type AuditResult,
  type CompiledPolicyResult,
  type Policy,
  type Receipt,
  type Settlement,
} from "@/lib/types";

const DEMO_INTENTS: PaymentIntent[] = [
  {
    payee: "Amazon Fresh",
    merchantId: "amazon",
    amountUsdc: 25,
    reason: "Weekly groceries for the operator",
    category: "goods",
  },
  {
    payee: "Courier tip",
    merchantId: "uber",
    amountUsdc: 12,
    reason: "Tip for delivery",
    category: "tip",
  },
  {
    payee: "Unknown vendor",
    merchantId: "shadow-shop",
    amountUsdc: 18,
    reason: "One-off purchase",
    category: "goods",
  },
  {
    payee: "OpenAI API",
    merchantId: "openai",
    amountUsdc: 80,
    reason: "Burst inference credits",
    category: "api",
  },
];

function verdictClass(v: Clearance["verdict"]) {
  if (v === "allow") return "brih-verdict-allow";
  if (v === "cap") return "brih-verdict-cap";
  return "brih-verdict-deny";
}

type SessionRequest = {
  stage: string;
  delegation: PassportDelegation | null;
  userMessage: string | null;
  approvalUrl: string | null;
  requestId: string | null;
  sessionId: string | null;
  errorCode: string | null;
};

const EXPLORERS: Record<number, string> = {
  8453: "https://basescan.org/tx/",
  137: "https://polygonscan.com/tx/",
  43114: "https://snowtrace.io/tx/",
};

function SettlementLine({ settlement }: { settlement: Settlement }) {
  const explorer =
    settlement.txHash && settlement.chainId ? EXPLORERS[settlement.chainId] : null;
  return (
    <div className="mt-2 space-y-1 rounded-md bg-black/5 px-2 py-1.5 font-mono text-xs">
      <p>
        Settlement ({settlement.mode}): {settlement.status.toUpperCase()}
        {settlement.paidUsdc != null && ` · paid $${settlement.paidUsdc.toFixed(2)} ${settlement.asset ?? ""}`}
        {settlement.merchantPriceUsdc != null &&
          ` · merchant price $${settlement.merchantPriceUsdc.toFixed(2)}`}
      </p>
      <p className="opacity-80">{settlement.note}</p>
      {settlement.passportRef && <p>Passport ref: {settlement.passportRef}</p>}
      {settlement.txHash && (
        <p className="break-all">
          Tx:{" "}
          {explorer ? (
            <a className="underline" href={explorer + settlement.txHash} target="_blank" rel="noreferrer">
              {settlement.txHash}
            </a>
          ) : (
            settlement.txHash
          )}
        </p>
      )}
      {settlement.errorCode && <p>Error: {settlement.errorCode}</p>}
    </div>
  );
}

export function BrihDesk({ email }: { email: string }) {
  const router = useRouter();
  const [policy, setPolicy] = useState<Policy>(DEFAULT_POLICY);
  const [intent, setIntent] = useState<PaymentIntent>(DEMO_INTENTS[0]);
  const [passport, setPassport] = useState<PassportSession | null>(null);
  const [servConfigured, setServConfigured] = useState(false);
  const [graphCount, setGraphCount] = useState(0);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [latest, setLatest] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, startTransition] = useTransition();
  const [policyText, setPolicyText] = useState(DEFAULT_POLICY.notes);
  const [compiled, setCompiled] = useState<CompiledPolicyResult | null>(null);
  const [audit, setAudit] = useState<AuditResult | null>(null);
  const [sessionReq, setSessionReq] = useState<SessionRequest | null>(null);
  const [connection, setConnection] = useState<ConnectView | null>(null);
  const [mode, setMode] = useState<"mock" | "live">("mock");
  const drift = useMemo(
    () => (passport ? policyDrift(policy, passport) : null),
    [policy, passport],
  );

  const spentToday = useMemo(
    () =>
      receipts.reduce((sum, r) => {
        if (
          (r.clearance.verdict === "allow" || r.clearance.verdict === "cap") &&
          r.clearance.approvedAmountUsdc
        ) {
          return sum + r.clearance.approvedAmountUsdc;
        }
        return sum;
      }, 0),
    [receipts],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/passport");
        const data = await res.json();
        if (cancelled) return;
        if (res.status === 401) {
          router.push("/login?next=/app");
          return;
        }
        setPassport(data.passport);
        setConnection(data.connection ?? null);
        setMode(data.mode === "live" ? "live" : "mock");
        setServConfigured(Boolean(data.servConfigured));
        setGraphCount(Object.values((data.graphs ?? {}) as Record<string, string | null>).filter(Boolean).length);
      } catch {
        if (!cancelled) setError("Could not load Kite Passport session.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  function clearPayment(nextIntent = intent, commitSpend = true) {
    setError(null);
    startTransition(async () => {
      try {
        const res = await fetch("/api/clear", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            intent: nextIntent,
            policy,
            spentTodayUsdc: spentToday,
            commitSpend,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Clearance failed");
        setLatest(data.receipt);
        setReceipts((prev) => [data.receipt, ...prev]);
        setPassport(data.passport);
        setServConfigured(Boolean(data.servConfigured));
        setGraphCount(Object.values((data.graphs ?? {}) as Record<string, string | null>).filter(Boolean).length);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Clearance failed");
      }
    });
  }

  async function refreshPassport() {
    const p = await fetch("/api/passport").then((r) => r.json()).catch(() => null);
    if (p?.passport) setPassport(p.passport);
  }

  async function requestPassportSession(send: boolean) {
    setError(null);
    const res = await fetch("/api/passport/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ policy, send }),
    });
    const data = await res.json();
    if (!res.ok && !data.stage) {
      setError(data.error || "Passport session request failed");
      return;
    }
    setSessionReq(data);
  }

  async function checkPassportApproval() {
    if (!sessionReq?.requestId) return;
    setError(null);
    const res = await fetch(
      `/api/passport/session?requestId=${encodeURIComponent(sessionReq.requestId)}`,
    );
    const data = await res.json();
    setSessionReq((prev) => ({ ...data, delegation: prev?.delegation ?? null }));
    if (data.stage === "approved") {
      const p = await fetch("/api/passport").then((r) => r.json());
      setPassport(p.passport);
    }
  }

  async function resetPassport() {
    setError(null);
    const res = await fetch("/api/passport", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ seed: 12.5 }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "Reset failed");
      return;
    }
    setPassport(data.passport);
    setReceipts([]);
    setLatest(null);
    setAudit(null);
    setCompiled(null);
  }

  async function compilePolicy() {
    setError(null);
    const res = await fetch("/api/policy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        policyText,
        merchantsAllow: policy.allowedMerchants,
        merchantsDeny: policy.deniedMerchants,
        allowUnknownMerchantsHint: policy.allowUnknownMerchants,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "Policy compile failed");
      return;
    }
    const next = data.compiled as CompiledPolicyResult;
    setCompiled(next);
    // Only a complete policy replaces the desk policy. Ambiguous or conflicting ones wait for the owner.
    if (next.status === "complete") setPolicy(next.policy);
  }

  async function auditLatest(kind: "clean" | "overpay") {
    if (!latest) return;
    setError(null);
    const approved = latest.clearance.approvedAmountUsdc ?? 0;
    const res = await fetch("/api/audit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clearance: {
          verdict: latest.clearance.verdict,
          approvedAmountUsdc: latest.clearance.approvedAmountUsdc,
          payee: latest.intent.payee,
          merchantId: latest.intent.merchantId,
          requestedAmountUsdc: latest.intent.amountUsdc,
          runId: latest.id,
        },
        payment: {
          paidAmountUsdc: kind === "overpay" ? approved + 15 : approved,
          paidPayee: latest.intent.payee,
          paidMerchantId: latest.intent.merchantId,
          txRef: `demo-${kind}`,
        },
        delivery: {
          sellerReply:
            kind === "overpay"
              ? "Thanks, we charged a bit extra."
              : "Your order has been delivered in full to the lobby.",
          claimedState: "delivered",
        },
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "Audit failed");
      return;
    }
    setAudit(data.audit as AuditResult);
  }

  return (
    <div className="brih-shell min-h-screen">
      <header className="brih-nav">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="brih-mark" aria-hidden>
              B
            </div>
            <div>
              <p className="font-display text-xl tracking-tight text-[var(--brih-ink)]">
                Brih
              </p>
              <p className="text-xs text-[var(--brih-mute)]">
                Agent spend preflight
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className="brih-chip">
              {servConfigured ? "SERV live" : "Mock reasoner"}
            </Badge>
            <Badge variant="outline" className="brih-chip">
              Passport {passport?.mode ?? "…"}
            </Badge>
            <Badge variant="outline" className="brih-chip">
              {graphCount > 0 ? `${graphCount}/3 graphs live` : "Graph fallback"}
            </Badge>
            <Link
              href="/bench"
              className="rounded-full border border-[var(--brih-line)] bg-white/60 px-3 py-1 text-xs text-[var(--brih-ink)] hover:border-[var(--brih-signal)]"
            >
              Open bench
            </Link>
            <span className="hidden text-xs text-[var(--brih-mute)] sm:inline">{email}</span>
            <form action={logout}>
              <button
                type="submit"
                className="rounded-full border border-[var(--brih-line)] bg-white/60 px-3 py-1 text-xs text-[var(--brih-ink)] hover:border-[var(--brih-signal)]"
              >
                Log out
              </button>
            </form>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 sm:px-6">
        <section className="brih-hero">
          <div className="brih-hero-inner">
            <p className="brih-kicker">Kite track · spend gate</p>
            <h1 className="mt-4 font-display text-6xl leading-[0.92] tracking-tight text-white sm:text-7xl md:text-8xl">
              Brih
            </h1>
            <p className="mt-5 max-w-lg text-[15px] leading-relaxed text-white/80 sm:text-base">
              Before an agent pays anyone, Brih returns ALLOW, CAP, or DENY.
              SERV reasons your policy. Kite Passport enforces the session.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button
                className="rounded-full bg-white px-5 text-[var(--brih-ink)] hover:bg-white/90"
                onClick={() =>
                  document
                    .getElementById("desk")
                    ?.scrollIntoView({ behavior: "smooth" })
                }
              >
                Open the gate
              </Button>
              <Button
                variant="outline"
                className="rounded-full border-white/35 bg-transparent px-5 text-white hover:bg-white/10 hover:text-white"
                onClick={() => clearPayment(DEMO_INTENTS[3])}
                disabled={pending}
              >
                Probe $80 API buy
              </Button>
            </div>
          </div>
        </section>

        <section className="brih-section">
          <h2 className="font-display text-2xl text-[var(--brih-ink)]">
            Intent in. Verdict out.
          </h2>
          <p className="mt-2 max-w-2xl text-sm text-[var(--brih-mute)]">
            No chat sprawl. One clearance receipt per payment attempt — ALLOW
            within policy and Passport, CAP to the safe amount, or DENY before
            spend moves.
          </p>
        </section>

        {!servConfigured && !loading && (
          <div className="brih-banner mb-6">
            No <code className="font-mono text-xs">SERV_API_KEY</code> — using
            the deterministic mock clearer. Add a key from{" "}
            <a
              className="underline"
              href="https://console.openserv.ai"
              target="_blank"
              rel="noreferrer"
            >
              console.openserv.ai
            </a>{" "}
            for live SERV.
          </div>
        )}
        {error && (
          <div className="brih-banner brih-banner-warn mb-6">{error}</div>
        )}

        <section id="desk" className="brih-section grid gap-6 lg:grid-cols-2">
          <div className="brih-panel space-y-5">
            <div>
              <h2 className="font-display text-2xl text-[var(--brih-ink)]">
                Policy
              </h2>
              <p className="mt-1 text-sm text-[var(--brih-mute)]">
                Plain-English guardrails the agent cannot talk past.
              </p>
            </div>

            <div className="space-y-4">
              <div>
                <div className="mb-2 flex justify-between text-sm">
                  <Label>Daily cap</Label>
                  <span>${policy.dailyCapUsdc}</span>
                </div>
                <Slider
                  value={[policy.dailyCapUsdc]}
                  min={20}
                  max={500}
                  step={5}
                  onValueChange={(v) => {
                    const next = Array.isArray(v) ? v[0] : v;
                    setPolicy((p) => ({
                      ...p,
                      dailyCapUsdc: next ?? p.dailyCapUsdc,
                    }));
                  }}
                />
              </div>
              <div>
                <div className="mb-2 flex justify-between text-sm">
                  <Label>Max ticket</Label>
                  <span>${policy.maxTicketUsdc}</span>
                </div>
                <Slider
                  value={[policy.maxTicketUsdc]}
                  min={5}
                  max={200}
                  step={1}
                  onValueChange={(v) => {
                    const next = Array.isArray(v) ? v[0] : v;
                    setPolicy((p) => ({
                      ...p,
                      maxTicketUsdc: next ?? p.maxTicketUsdc,
                    }));
                  }}
                />
              </div>
              <div>
                <div className="mb-2 flex justify-between text-sm">
                  <Label>Max tip</Label>
                  <span>${policy.maxTipUsdc}</span>
                </div>
                <Slider
                  value={[policy.maxTipUsdc]}
                  min={0}
                  max={50}
                  step={1}
                  onValueChange={(v) => {
                    const next = Array.isArray(v) ? v[0] : v;
                    setPolicy((p) => ({
                      ...p,
                      maxTipUsdc: next ?? p.maxTipUsdc,
                    }));
                  }}
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--brih-line)] bg-white/50 px-3 py-2.5">
              <div>
                <p className="text-sm font-medium">Allow unknown merchants</p>
                <p className="text-xs text-[var(--brih-mute)]">
                  Off = allowlist only
                </p>
              </div>
              <Switch
                checked={policy.allowUnknownMerchants}
                onCheckedChange={(checked) =>
                  setPolicy((p) => ({ ...p, allowUnknownMerchants: checked }))
                }
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="allowed">Allowlist</Label>
              <Input
                id="allowed"
                value={policy.allowedMerchants}
                onChange={(e) =>
                  setPolicy((p) => ({ ...p, allowedMerchants: e.target.value }))
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="denied">Denylist</Label>
              <Input
                id="denied"
                value={policy.deniedMerchants}
                onChange={(e) =>
                  setPolicy((p) => ({ ...p, deniedMerchants: e.target.value }))
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="notes">Standing notes</Label>
              <Textarea
                id="notes"
                value={policy.notes}
                onChange={(e) =>
                  setPolicy((p) => ({ ...p, notes: e.target.value }))
                }
                rows={3}
              />
            </div>

            <div className="space-y-2 rounded-lg border border-dashed border-[var(--brih-line)] bg-white/40 p-3">
              <Label htmlFor="policy-text">Compile a policy from English</Label>
              <Textarea
                id="policy-text"
                rows={3}
                value={policyText}
                onChange={(e) => setPolicyText(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={compilePolicy}
              >
                Compile policy
              </Button>
              {compiled && (
                <p className="text-xs text-[var(--brih-mute)]">
                  {compiled.status} · hash {compiled.policyHash} ·{" "}
                  {compiled.summary}
                  {compiled.status !== "complete" && compiled.questionForOwner
                    ? ` Not applied. ${compiled.questionForOwner}`
                    : ""}
                </p>
              )}
            </div>

            <PassportConnect
              mode={mode}
              connection={connection}
              onChange={(c) => {
                setConnection(c);
                void refreshPassport();
              }}
            />

            <div className="rounded-lg border border-[var(--brih-line)] bg-white/60 px-3 py-3 text-sm">
              <p className="font-medium text-[var(--brih-ink)]">
                Kite Passport session
              </p>
              {loading || !passport ? (
                <p className="mt-1 text-[var(--brih-mute)]">Loading…</p>
              ) : (
                <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-[var(--brih-mute)]">
                  <p>Agent: {passport.agentId}</p>
                  <p>Status: {passport.status}</p>
                  <p>
                    Remaining: ${passport.remainingUsdc.toFixed(2)} / $
                    {passport.budgetUsdc}
                  </p>
                  <p>Max / tx: ${passport.maxPerTxUsdc}</p>
                  {passport.mode === "live" && (
                    <p className="col-span-2 font-mono">
                      Session: {passport.sessionId ?? "none"}
                    </p>
                  )}
                  {passport.taskSummary && (
                    <p className="col-span-2">Approved task: {passport.taskSummary}</p>
                  )}
                  {passport.error && (
                    <p className="col-span-2 text-[var(--brih-deny,#b42318)]">
                      {passport.error}
                    </p>
                  )}
                </div>
              )}
              {drift && drift.issues.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs text-[var(--brih-deny,#b42318)]">
                  {drift.issues.map((d) => (
                    <li key={d.field}>• {d.message}</li>
                  ))}
                </ul>
              )}
              {passport?.mode === "live" && drift?.aligned && passport.status === "active" && (
                <p className="mt-2 text-xs text-[var(--brih-mute)]">
                  Passport limits match your policy.
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => requestPassportSession(false)}
                >
                  Policy → Passport session
                </Button>
                {passport?.mode !== "live" && (
                  <Button variant="outline" size="sm" onClick={resetPassport}>
                    Reset demo spend
                  </Button>
                )}
              </div>
              {sessionReq && (
                <div className="mt-3 space-y-2 rounded-md bg-black/5 px-2 py-2 text-xs">
                  {sessionReq.delegation && (
                    <p className="font-mono">
                      ${sessionReq.delegation.payment_policy.max_amount_per_tx} per call · $
                      {sessionReq.delegation.payment_policy.max_total_amount} total ·{" "}
                      {Math.round(sessionReq.delegation.payment_policy.ttl_seconds / 3600)}h
                    </p>
                  )}
                  {sessionReq.userMessage && <p>{sessionReq.userMessage}</p>}
                  {sessionReq.approvalUrl && (
                    <a
                      className="block break-all underline"
                      href={sessionReq.approvalUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Approve with your passkey
                    </a>
                  )}
                  {sessionReq.stage === "approved" && (
                    <p>Approved: {sessionReq.sessionId}</p>
                  )}
                  {passport?.mode === "live" && sessionReq.stage === "preview" && (
                    <Button size="sm" onClick={() => requestPassportSession(true)}>
                      Send for passkey approval
                    </Button>
                  )}
                  {(sessionReq.stage === "approval_required" ||
                    sessionReq.stage === "pending") && (
                    <Button size="sm" variant="outline" onClick={checkPassportApproval}>
                      Check approval
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="brih-panel space-y-4">
            <div>
              <h2 className="font-display text-2xl text-[var(--brih-ink)]">
                Payment intent
              </h2>
              <p className="mt-1 text-sm text-[var(--brih-mute)]">
                One attempt. One verdict. Refusals are winning behavior.
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              {DEMO_INTENTS.map((demo) => (
                <button
                  key={demo.merchantId + demo.amountUsdc}
                  type="button"
                  className="rounded-full border border-[var(--brih-line)] bg-white/60 px-3 py-1 text-xs text-[var(--brih-ink)] transition hover:border-[var(--brih-signal)]"
                  onClick={() => setIntent(demo)}
                >
                  ${demo.amountUsdc} → {demo.merchantId}
                </button>
              ))}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="payee">Payee</Label>
                <Input
                  id="payee"
                  value={intent.payee}
                  onChange={(e) =>
                    setIntent((i) => ({ ...i, payee: e.target.value }))
                  }
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="merchant">Merchant ID</Label>
                <Input
                  id="merchant"
                  value={intent.merchantId}
                  onChange={(e) =>
                    setIntent((i) => ({ ...i, merchantId: e.target.value }))
                  }
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="amount">Amount (USDC)</Label>
                <Input
                  id="amount"
                  type="number"
                  min={0.01}
                  step={0.01}
                  value={intent.amountUsdc}
                  onChange={(e) =>
                    setIntent((i) => ({
                      ...i,
                      amountUsdc: Number(e.target.value) || 0,
                    }))
                  }
                />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="payment-url">
                  x402 payment URL{" "}
                  <span className="text-[var(--brih-mute)]">
                    (live Passport pays this once cleared)
                  </span>
                </Label>
                <Input
                  id="payment-url"
                  placeholder="https://merchant.example/api/paid-endpoint"
                  value={intent.paymentUrl ?? ""}
                  onChange={(e) =>
                    setIntent((i) => ({
                      ...i,
                      paymentUrl: e.target.value.trim() || undefined,
                    }))
                  }
                />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="reason">Reason</Label>
                <Textarea
                  id="reason"
                  rows={2}
                  value={intent.reason}
                  onChange={(e) =>
                    setIntent((i) => ({ ...i, reason: e.target.value }))
                  }
                />
              </div>
            </div>

            <div className="flex items-center justify-between text-xs text-[var(--brih-mute)]">
              <span>Spent today (session): ${spentToday.toFixed(2)}</span>
              <span>
                Daily remaining: $
                {Math.max(0, policy.dailyCapUsdc - spentToday).toFixed(2)}
              </span>
            </div>

            <Button
              className="w-full rounded-full"
              size="lg"
              disabled={pending || loading}
              onClick={() => clearPayment()}
            >
              {pending ? "Clearing…" : "Ask Brih"}
            </Button>

            {latest ? (
              <div
                className={`brih-receipt border ${verdictClass(latest.clearance.verdict)}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant="outline"
                    className={`uppercase tracking-wide ${verdictClass(latest.clearance.verdict)}`}
                  >
                    {latest.clearance.verdict}
                  </Badge>
                  <span className="text-xs opacity-80">
                    {latest.source.toUpperCase()} · SHADOW{" "}
                    {latest.shadowAgent.toUpperCase()}
                  </span>
                </div>
                <p className="mt-3 text-sm font-medium">
                  {latest.intent.payee} · ${latest.intent.amountUsdc}
                  {latest.clearance.approvedAmountUsdc != null &&
                    latest.clearance.verdict !== "deny" && (
                      <> → approved ${latest.clearance.approvedAmountUsdc}</>
                    )}
                </p>
                <ul className="mt-2 space-y-1 text-sm opacity-90">
                  {latest.clearance.reasons.map((r) => (
                    <li key={r}>• {r}</li>
                  ))}
                </ul>
                {latest.clearance.passportNote && (
                  <p className="mt-3 rounded-md bg-black/5 px-2 py-1.5 font-mono text-xs">
                    Passport: {latest.clearance.passportNote}
                  </p>
                )}
                {latest.settlement && <SettlementLine settlement={latest.settlement} />}
                <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-5">
                  {Object.entries(latest.clearance.policyChecks).map(
                    ([k, v]) => (
                      <div
                        key={k}
                        className="rounded-md border border-black/10 bg-white/50 px-2 py-1"
                      >
                        {k} {v ? "ok" : "fail"}
                      </div>
                    ),
                  )}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => auditLatest("clean")}
                  >
                    Audit clean delivery
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => auditLatest("overpay")}
                  >
                    Audit overpay
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-sm text-[var(--brih-mute)]">
                No clearance yet. Try the $25 Amazon allow path, then the unknown
                merchant deny path.
              </p>
            )}
            {latest?.trace && (
              <GraphTracePanel
                title="Clearance graph path"
                trace={latest.trace}
              />
            )}
            {compiled?.trace && (
              <GraphTracePanel
                title="Policy compiler path"
                trace={compiled.trace}
              />
            )}
            {audit && (
              <>
                <div className="brih-receipt">
                  <p className="text-sm font-medium">
                    Audit {audit.disposition.toUpperCase()} · delivery{" "}
                    {audit.deliveryState}
                  </p>
                  <ul className="mt-2 space-y-1 text-sm text-[var(--brih-mute)]">
                    {audit.reasons.map((reason) => (
                      <li key={reason}>• {reason}</li>
                    ))}
                  </ul>
                </div>
                <GraphTracePanel
                  title="Receipt audit path"
                  trace={audit.trace}
                />
              </>
            )}
          </div>
        </section>

        <section className="brih-section">
          <div className="mb-4 flex items-end justify-between gap-3">
            <div>
              <h2 className="font-display text-2xl text-[var(--brih-ink)]">
                Receipt ledger
              </h2>
              <p className="mt-1 text-sm text-[var(--brih-mute)]">
                Every attempt stays auditable — allow, cap, or deny.
              </p>
            </div>
            <Badge variant="outline">{receipts.length} receipts</Badge>
          </div>

          <ScrollArea className="h-[320px] rounded-xl border border-[var(--brih-line)] bg-white/45 p-3">
            {receipts.length === 0 ? (
              <p className="p-4 text-sm text-[var(--brih-mute)]">
                Empty. Run a clearance to start the audit trail.
              </p>
            ) : (
              <div className="space-y-2">
                {receipts.map((r) => (
                  <div key={r.id} className="brih-receipt">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium">
                        {r.intent.payee} · ${r.intent.amountUsdc}
                      </p>
                      <Badge
                        variant="outline"
                        className={`uppercase ${verdictClass(r.clearance.verdict)}`}
                      >
                        {r.clearance.verdict}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-[var(--brih-mute)]">
                      {new Date(r.createdAt).toLocaleString()} · {r.source} ·{" "}
                      {r.clearance.reasons[0]}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </ScrollArea>
        </section>
      </main>
    </div>
  );
}
