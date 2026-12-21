"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { logout } from "@/app/actions/auth";
import { GraphTracePanel } from "@/components/graph-trace-panel";
import { PassportConnect } from "@/components/passport-connect";
import { OwnerSettings } from "@/components/owner-settings";
import type { ConnectView } from "@/lib/passport/connect";
import { policyDrift, type PassportDelegation } from "@/lib/passport/delegation";
import { nextPayAttempt, rememberOutcome, type RetryMemory } from "@/lib/passport/retry-guard";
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

const BLANK_INTENT: PaymentIntent = {
  payee: "",
  merchantId: "",
  amountUsdc: 0,
  reason: "",
  category: "goods",
};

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

const RETRY_STORAGE = "brih.payment-retry.v1";

/** Payments Kite says may only be resent with the same key, or not at all. Kept across reloads. */
function loadRetryMemory(): RetryMemory {
  try {
    const saved = JSON.parse(localStorage.getItem(RETRY_STORAGE) ?? "{}");
    return saved && typeof saved === "object" ? (saved as RetryMemory) : {};
  } catch {
    return {};
  }
}

function saveRetryMemory(next: RetryMemory) {
  try {
    localStorage.setItem(RETRY_STORAGE, JSON.stringify(next));
  } catch {
    // Private mode or storage full: nothing to keep.
  }
}

const FUNDS_TEXT: Record<NonNullable<Settlement["funds"]>, string> = {
  none: "Nothing was charged.",
  unknown: "Money may have moved: result not known yet.",
  held: "Money is held by Kite until it decides.",
  charged: "Money was charged.",
};

/** Asks Kite for the result of a held payment. Read-only: never pays again. */
function HeldPaymentCheck({ paymentId }: { paymentId: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  async function check() {
    setBusy(true);
    try {
      const res = await fetch(`/api/passport/payment?paymentId=${encodeURIComponent(paymentId)}`);
      const data = await res.json();
      if (!res.ok) setResult(data.error || "Could not check the payment.");
      else {
        const msgs = Array.isArray(data.messages) ? data.messages.join(" ") : "";
        setResult(
          data.status === "decided"
            ? `Decided${data.outcome ? ` (${String(data.outcome).replace(/_/g, " ")})` : ""}. ${msgs}`
            : `Still held. ${msgs}`,
        );
      }
    } catch {
      setResult("Could not check the payment.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1">
      <Button size="sm" variant="outline" disabled={busy} onClick={check}>
        {busy ? "Checking with Kite…" : "Check result"}
      </Button>
      {result && <p>{result}</p>}
    </div>
  );
}

const EXPLORERS: Record<number, string> = {
  8453: "https://basescan.org/tx/",
  137: "https://polygonscan.com/tx/",
  43114: "https://snowtrace.io/tx/",
};

function networkName(n: string) {
  const names: Record<string, string> = {
    "eip155:8453": "Base",
    base: "Base",
    "eip155:137": "Polygon",
    "eip155:43114": "Avalanche",
  };
  return names[n] ?? n;
}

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
      {settlement.merchantLabel && !settlement.merchantPayTo && <p>Receiver: {settlement.merchantLabel}</p>}
      {settlement.merchantPayTo && (
        <p className="break-all">
          Receiver: {settlement.merchantPayTo}
          {settlement.merchantNetwork ? ` (${networkName(settlement.merchantNetwork)})` : ""}
        </p>
      )}
      <p className="opacity-80">{settlement.note}</p>
      {settlement.funds && settlement.status !== "settled" && <p>{FUNDS_TEXT[settlement.funds]}</p>}
      {settlement.nextStep && <p>Next: {settlement.nextStep}</p>}
      {settlement.link && (
        <p>
          <a className="underline" href={settlement.link} target="_blank" rel="noreferrer">
            Open on Kite
          </a>
        </p>
      )}
      {settlement.updates?.map((u) => (
        <p key={u}>Earlier payment: {u}</p>
      ))}
      {settlement.paymentId && settlement.funds === "held" && settlement.mode === "live" && (
        <HeldPaymentCheck paymentId={settlement.paymentId} />
      )}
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
  const [intent, setIntent] = useState<PaymentIntent>(BLANK_INTENT);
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
  const audit = null as AuditResult | null;
  const [sessionReq, setSessionReq] = useState<SessionRequest | null>(null);
  const [connection, setConnection] = useState<ConnectView | null>(null);
  const [mode, setMode] = useState<"mock" | "live">("mock");
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const drift = useMemo(
    () => (passport ? policyDrift(policy, passport) : null),
    [policy, passport],
  );

  const intentReady =
    intent.payee.trim().length > 0 && intent.merchantId.trim().length > 0 && intent.amountUsdc > 0;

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
        setIsOwner(data.isAdmin === true);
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

  // The user's own Passport address on Base, once they're connected.
  useEffect(() => {
    if (mode !== "live" || connection?.status !== "connected") return;
    let cancelled = false;
    fetch("/api/passport/wallet")
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && typeof d.address === "string") setWalletAddress(d.address);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [mode, connection?.status]);

  function clearPayment(nextIntent = intent, commitSpend = true) {
    setError(null);
    const attempt = commitSpend ? nextPayAttempt(loadRetryMemory(), nextIntent) : null;
    if (attempt && !attempt.ok) {
      setError(attempt.reason);
      return;
    }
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
            // Same key as the unfinished attempt, so Kite can never pay this twice.
            ...(attempt?.ok && attempt.idempotencyKey ? { idempotencyKey: attempt.idempotencyKey } : {}),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Clearance failed");
        if (commitSpend) saveRetryMemory(rememberOutcome(loadRetryMemory(), nextIntent, data.receipt?.settlement));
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
    // One request at a time: parallel requests used to overwrite each other's session keys.
    if (sessionBusy) return;
    setSessionBusy(true);
    try {
      await doRequestPassportSession(send);
    } finally {
      setSessionBusy(false);
    }
  }

  async function doRequestPassportSession(send: boolean) {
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
    setError(null);
    const res = await fetch(
      `/api/passport/session?requestId=${encodeURIComponent(sessionReq?.requestId ?? "")}`,
    );
    const data = await res.json();
    setSessionReq((prev) => ({ ...data, delegation: prev?.delegation ?? null }));
    // Re-read the session either way: an approval Kite already recorded shows up in the session list.
    await refreshPassport();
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

  return (
    <div className="brih-shell min-h-screen">
      <header className="brih-nav">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6 sm:py-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="brih-mark shrink-0" aria-hidden>
              B
            </div>
            <div className="min-w-0">
              <p className="font-display text-xl tracking-tight text-[var(--brih-ink)]">
                Brih
              </p>
              <p className="hidden text-xs text-[var(--brih-mute)] sm:block">
                Agent spend preflight
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Badge variant="secondary" className="brih-chip hidden md:inline-flex">
              {servConfigured ? "SERV live" : "SERV key missing"}
            </Badge>
            <Badge variant="outline" className="brih-chip hidden md:inline-flex">
              {graphCount > 0 ? `${graphCount}/3 graphs live` : "Graph fallback"}
            </Badge>
            <Link
              href="/bench"
              className="hidden rounded-full border border-[var(--brih-line)] bg-white/60 px-3 py-1 text-xs text-[var(--brih-ink)] hover:border-[var(--brih-signal)] sm:inline-block"
            >
              Open bench
            </Link>
            <span className="hidden max-w-[14rem] truncate text-xs text-[var(--brih-mute)] lg:inline">{email}</span>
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
        <section className="brih-hero brih-hero-compact">
          <div className="brih-hero-inner">
            <p className="brih-kicker">Spend gate · Kite Passport</p>
            <h1 className="mt-3 font-display text-4xl leading-[0.95] tracking-tight text-white sm:text-6xl">
              Ask before you pay.
            </h1>
            <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-white/80 sm:text-base">
              Brih returns ALLOW, CAP or DENY for every payment. SERV reasons your policy; your own
              Kite Passport enforces the limits and pays.
            </p>
          </div>
        </section>


        {!servConfigured && !loading && (
          <div className="brih-banner mb-6">
            No <code className="font-mono text-xs">SERV_API_KEY</code> — using
            the built-in rule checker instead of SERV. Add a key from{" "}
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

        {isOwner && (
          <section className="brih-section">
            <OwnerSettings />
          </section>
        )}

        <section className="brih-section grid gap-4 md:grid-cols-2">
            <PassportConnect
            mode={mode}
            connection={connection}
            onChange={(c) => {
              setConnection(c);
              void refreshPassport();
            }}
          />

          {(mode !== "live" || connection?.status === "connected") && (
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
            {passport?.mode === "live" && passport.status !== "active" && !sessionReq?.approvalUrl && (
              <div className="mt-3 rounded-md border border-[var(--brih-line)] bg-amber-50 px-3 py-2 text-xs">
                <p className="font-medium text-[var(--brih-ink)]">Next: start a spending session</p>
                <p className="mt-1 text-[var(--brih-mute)]">
                  Your Passport is paired but can&apos;t spend yet. Brih asks Kite for a session with your policy&apos;s
                  limits, then you approve it with your passkey on Kite.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" disabled={sessionBusy} onClick={() => requestPassportSession(true)}>
                    {sessionBusy ? "Asking Kite…" : "Start spending session"}
                  </Button>
                  <Button size="sm" variant="outline" onClick={checkPassportApproval}>
                    I already approved one
                  </Button>
                </div>
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => requestPassportSession(false)}
              >
                Preview session limits
              </Button>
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
                    1. Approve with your passkey on Kite →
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
                    2. I approved it, check now
                  </Button>
                )}
              </div>
            )}
          </div>
          )}
        </section>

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

          </div>

          <div className="brih-panel space-y-4">
            <div>
              <h2 className="font-display text-2xl text-[var(--brih-ink)]">
                Payment intent
              </h2>
              <p className="mt-1 text-sm text-[var(--brih-mute)]">
                One attempt. One verdict. Refusals are winning behavior.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => {
                  // The built-in test shop is trusted: add it to this user's allowlist so the rules let it through.
                  setPolicy((p) =>
                    p.allowedMerchants.split(",").map((m) => m.trim().toLowerCase()).includes("brih-test")
                      ? p
                      : { ...p, allowedMerchants: [p.allowedMerchants.trim(), "brih-test"].filter(Boolean).join(",") },
                  );
                  setIntent({
                    payee: "Brih test merchant",
                    merchantId: "brih-test",
                    amountUsdc: 0.01,
                    reason: "Try one real $0.01 x402 payment",
                    category: "api",
                    paymentUrl: `${window.location.origin}/api/x402/test`,
                    paymentMethod: "GET",
                  });
                }}
              >
                Use the $0.01 test merchant
              </Button>
              <p className="mt-1 text-xs text-[var(--brih-mute)]">
                Fills in Brih&apos;s own x402 test merchant. Check and pay sends 0.01 USDC on Base from your Passport to the Brih test shop.
              </p>
              {walletAddress && (
                <p className="mt-2 break-all text-xs text-[var(--brih-mute)]">
                  Your Passport wallet (Base, for receiving or topping up): <span className="font-mono text-[var(--brih-ink)]">{walletAddress}</span>{" "}
                  <button
                    type="button"
                    className="underline"
                    onClick={() => {
                      void navigator.clipboard?.writeText(walletAddress);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    }}
                  >
                    {copied ? "Copied" : "Copy"}
                  </button>
                </p>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="payee">Payee</Label>
                <Input
                  id="payee"
                  placeholder="e.g. OpenAI API"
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
                  placeholder="e.g. openai"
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
                  placeholder="0.00"
                  value={intent.amountUsdc || ""}
                  onChange={(e) =>
                    setIntent((i) => ({
                      ...i,
                      amountUsdc: Number(e.target.value) || 0,
                    }))
                  }
                />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="payment-url" className="block">
                  x402 payment URL
                  <span className="mt-0.5 block text-xs font-normal text-[var(--brih-mute)]">
                    Your Passport pays this once Brih clears it.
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
                  placeholder="What is this payment for?"
                  rows={2}
                  value={intent.reason}
                  onChange={(e) =>
                    setIntent((i) => ({ ...i, reason: e.target.value }))
                  }
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-[var(--brih-mute)]">
              <span>Spent today (session): ${spentToday.toFixed(2)}</span>
              <span>
                Daily remaining: $
                {Math.max(0, policy.dailyCapUsdc - spentToday).toFixed(2)}
              </span>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <Button
                variant="outline"
                className="w-full rounded-full"
                size="lg"
                disabled={pending || loading || !intentReady}
                onClick={() => clearPayment(intent, false)}
              >
                {pending ? "Checking…" : "Check only"}
              </Button>
              <Button
                className="w-full rounded-full"
                size="lg"
                disabled={pending || loading || !intentReady || !intent.paymentUrl || passport?.status !== "active"}
                onClick={() => clearPayment(intent, true)}
              >
                {pending ? "Working…" : "Check and pay"}
              </Button>
            </div>
            <p className="text-xs text-[var(--brih-mute)]">
              Check only never moves money. Check and pay needs an x402 URL and an active Passport
              session, and pays only if Brih says ALLOW or CAP.
            </p>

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
              </div>
            ) : (
              <p className="text-sm text-[var(--brih-mute)]">
                No checks yet. Fill in a payment and press Check only.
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
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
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

          <ScrollArea className={`${receipts.length ? "h-[320px]" : "h-auto"} rounded-xl border border-[var(--brih-line)] bg-white/45 p-3`}>
            {receipts.length === 0 ? (
              <p className="p-4 text-sm text-[var(--brih-mute)]">
                Empty. Every check you run is listed here.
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
