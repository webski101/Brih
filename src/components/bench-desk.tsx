"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { GraphTracePanel } from "@/components/graph-trace-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { GraphStepVisit } from "@/lib/types";

type CaseMeta = { id: string; label: string; expect: "allow" | "cap" | "deny" };
type Tokens = { input: number; output: number } | null;
type Row = {
  id: string;
  label: string;
  expect: "allow" | "cap" | "deny";
  graph: {
    verdict: "allow" | "cap" | "deny";
    approvedAmountUsdc: number | null;
    engine: "graph" | "fallback";
    ms: number;
    tokens: Tokens;
    shortCircuit: boolean;
    riskTier: string;
    error: string | null;
    runId: string | null;
    path: GraphStepVisit[];
    reasons: string[];
  };
  single: {
    verdict: "allow" | "cap" | "deny";
    approvedAmountUsdc: number | null;
    engine: "single-model" | "mock-fallback";
    ms: number;
    tokens: Tokens;
    reasons: string[];
  };
};

const total = (t: Tokens) => (t ? t.input + t.output : 0);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};

export function BenchDesk() {
  const [cases, setCases] = useState<CaseMeta[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [graphIds, setGraphIds] = useState<Record<string, string | null>>({});

  useEffect(() => {
    fetch("/api/bench")
      .then((r) => r.json())
      .then((d) => {
        setCases(d.cases ?? []);
        setGraphIds(d.graphs ?? {});
      })
      .catch(() => setError("Could not load fixtures."));
  }, []);

  async function run() {
    setError(null);
    setRows([]);
    setRunning(true);
    try {
      for (const c of cases) {
        const res = await fetch("/api/bench", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ caseId: c.id }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Bench failed");
        setRows((prev) => [...prev, data as Row]);
        setOpenId((cur) => cur ?? (data as Row).id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bench failed");
    } finally {
      setRunning(false);
    }
  }

  const n = rows.length;
  const graphAgree = rows.filter((r) => r.graph.verdict === r.expect).length;
  const singleAgree = rows.filter((r) => r.single.verdict === r.expect).length;
  const shorted = rows.filter((r) => r.graph.shortCircuit).length;
  const liveCount = rows.filter((r) => r.graph.engine === "graph").length;
  const open = rows.find((r) => r.id === openId) ?? null;
  const graphLive = Boolean(graphIds.clearance);

  return (
    <div className="brih-shell min-h-screen">
      <header className="brih-nav">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Link href="/app" className="flex items-center gap-3">
            <div className="brih-mark" aria-hidden>B</div>
            <div>
              <p className="font-display text-xl tracking-tight text-[var(--brih-ink)]">Brih bench</p>
              <p className="text-xs text-[var(--brih-mute)]">Graph Sharding vs one model</p>
            </div>
          </Link>
          <Link href="/app" className="text-sm text-[var(--brih-mute)] underline-offset-4 hover:underline">
            Back to the gate
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6">
        <p className="brih-kicker !text-[var(--brih-signal)]">SERV Hackathon 02 · Expansion round</p>
        <h1 className="mt-3 font-display text-4xl tracking-tight text-[var(--brih-ink)] sm:text-5xl">
          Same payments. Two engines.
        </h1>
        <p className="mt-4 max-w-2xl text-sm leading-relaxed text-[var(--brih-mute)]">
          Every fixture runs through the live <code className="font-mono text-xs">brih-clearance</code> graph
          ({graphIds.clearance ?? "no gr_ id set"}) and through a single SERV model call with the same rules in
          its prompt. Same policy, same Passport limits, run side by side. Graph runs that are refused by
          code never wake a model.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Button className="rounded-full" onClick={run} disabled={running || cases.length === 0}>
            {running ? `Running ${n}/${cases.length}…` : "Run the suite"}
          </Button>
          <Badge variant="outline" className="brih-chip">
            {graphLive ? "Live graph wired" : "Graph id missing — fallback"}
          </Badge>
        </div>

        {error && <div className="brih-banner brih-banner-warn mt-6">{error}</div>}

        {n > 0 && (
          <>
            <section className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Stat label="Graph correct" value={`${graphAgree}/${n}`} hint="vs expected verdict" />
              <Stat label="Single model correct" value={`${singleAgree}/${n}`} hint="vs expected verdict" />
              <Stat label="Decided by code alone" value={`${shorted}/${n}`} hint="short-circuit, no agent" />
              <Stat
                label="Median latency"
                value={`${median(rows.map((r) => r.graph.ms))} vs ${median(rows.map((r) => r.single.ms))} ms`}
                hint="graph vs single"
              />
              <Stat
                label="Reported tokens"
                value={`${rows.reduce((s, r) => s + total(r.graph.tokens), 0)} vs ${rows.reduce((s, r) => s + total(r.single.tokens), 0)}`}
                hint="graph vs single"
              />
            </section>
            {liveCount < n && (
              <div className="brih-banner brih-banner-warn mt-4">
                {n - liveCount} graph call(s) fell back. Open a row to see the exact error.
              </div>
            )}

            <section className="brih-section mt-4 grid gap-6 lg:grid-cols-2">
              <div className="space-y-2">
                {rows.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => setOpenId(row.id)}
                    className={`brih-receipt w-full text-left transition ${openId === row.id ? "ring-1 ring-[var(--brih-signal)]" : ""}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium">{row.label}</p>
                      <div className="flex gap-1.5">
                        <Badge variant="outline" className={row.graph.verdict === row.expect ? "brih-verdict-allow" : "brih-verdict-deny"}>
                          graph {row.graph.verdict}
                        </Badge>
                        <Badge variant="outline" className={row.single.verdict === row.expect ? "brih-verdict-allow" : "brih-verdict-deny"}>
                          single {row.single.verdict}
                        </Badge>
                      </div>
                    </div>
                    <p className="mt-1 text-xs text-[var(--brih-mute)]">
                      graph {row.graph.ms} ms{row.graph.shortCircuit ? " · code only" : ""} · single {row.single.ms} ms
                      {row.graph.engine === "fallback" ? " · graph FELL BACK" : ""}
                    </p>
                  </button>
                ))}
              </div>

              {open && (
                <GraphTracePanel
                  title={open.label}
                  trace={{
                    graph: "clearance",
                    graphId: graphIds.clearance ?? null,
                    runId: open.graph.runId,
                    source: open.graph.engine === "graph" ? "graph" : "fallback",
                    shortCircuit: open.graph.shortCircuit,
                    durationMs: open.graph.ms,
                    costUsd: null,
                    tokens: open.graph.tokens,
                    error: open.graph.error,
                    path: open.graph.path,
                    note: open.graph.reasons[0] ?? "",
                  }}
                />
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="brih-panel">
      <p className="text-xs uppercase tracking-wide text-[var(--brih-mute)]">{label}</p>
      <p className="mt-1 font-display text-xl text-[var(--brih-ink)]">{value}</p>
      <p className="mt-1 text-xs text-[var(--brih-mute)]">{hint}</p>
    </div>
  );
}
