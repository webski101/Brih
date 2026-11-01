"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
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
  type Policy,
  type Receipt,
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

export function BrihDesk() {
  const [policy, setPolicy] = useState<Policy>(DEFAULT_POLICY);
  const [intent, setIntent] = useState<PaymentIntent>(DEMO_INTENTS[0]);
  const [passport, setPassport] = useState<PassportSession | null>(null);
  const [servConfigured, setServConfigured] = useState(false);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [latest, setLatest] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, startTransition] = useTransition();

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
        setPassport(data.passport);
        setServConfigured(Boolean(data.servConfigured));
      } catch {
        if (!cancelled) setError("Could not load Kite Passport session.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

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
      } catch (err) {
        setError(err instanceof Error ? err.message : "Clearance failed");
      }
    });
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
                Agent spend preflight · OpenServ Hackathon 02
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
                </div>
              )}
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={resetPassport}
              >
                Reset demo spend
              </Button>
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
              </div>
            ) : (
              <p className="text-sm text-[var(--brih-mute)]">
                No clearance yet. Try the $25 Amazon allow path, then the unknown
                merchant deny path.
              </p>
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
