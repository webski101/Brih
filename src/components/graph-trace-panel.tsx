import { Badge } from "@/components/ui/badge";
import type { GraphTrace } from "@/lib/types";

function kindClass(kind: GraphTrace["path"][number]["kind"], id?: string) {
  if (id?.startsWith("app_")) {
    return "bg-[color-mix(in_oklab,#f3e2c3_65%,white)] text-[var(--brih-cap)]";
  }
  if (kind === "script") return "bg-[color-mix(in_oklab,#d9ebe4_70%,white)] text-[var(--brih-allow)]";
  if (kind === "decision") return "bg-[color-mix(in_oklab,#d7e4ee_70%,white)] text-[#2f6f86]";
  return "bg-[color-mix(in_oklab,#f3e2c3_65%,white)] text-[var(--brih-cap)]";
}

export function GraphTracePanel({
  trace,
  title = "Graph path",
}: {
  trace: GraphTrace;
  title?: string;
}) {
  const ran = trace.path.filter((s) => s.status === "ran");
  const scripts = ran.filter((s) => s.kind === "script").length;
  const decisions = ran.filter((s) => s.kind === "decision").length;
  const agents = ran.filter((s) => s.kind === "agent").length;

  return (
    <div className="brih-receipt space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-display text-lg text-[var(--brih-ink)]">{title}</p>
          <p className="text-xs text-[var(--brih-mute)]">
            {trace.graph}
            {trace.graphId ? ` · ${trace.graphId}` : " · no gr_ id yet"}
            {trace.runId ? ` · ${trace.runId}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant="outline" className="brih-chip">
            {trace.source === "graph" ? "Live graph" : "Fallback path"}
          </Badge>
          {trace.shortCircuit && (
            <Badge variant="outline" className="brih-chip brih-verdict-allow">
              $0 short-circuit
            </Badge>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
        <div className="rounded-md border border-[var(--brih-line)] bg-white/50 px-2 py-1.5">
          {trace.tokens
            ? `${trace.tokens.input + trace.tokens.output} tokens`
            : trace.costUsd != null
              ? `Cost $${trace.costUsd.toFixed(4)}`
              : "Cost in console"}
        </div>
        <div className="rounded-md border border-[var(--brih-line)] bg-white/50 px-2 py-1.5">
          {trace.durationMs} ms
        </div>
        <div className="rounded-md border border-[var(--brih-line)] bg-white/50 px-2 py-1.5">
          {scripts} script · {decisions} jev · {agents} agent
        </div>
        <div className="rounded-md border border-[var(--brih-line)] bg-white/50 px-2 py-1.5">
          {ran.length} steps ran
        </div>
      </div>

      <ol className="space-y-1">
        {trace.path.map((visit) => (
          <li
            key={visit.id}
            className={`flex items-start justify-between gap-2 rounded-md border border-[var(--brih-line)] px-2 py-1.5 text-xs ${
              visit.status === "skipped" ? "opacity-45" : "bg-white/55"
            }`}
          >
            <div className="min-w-0">
              <span
                className={`mr-2 inline-block rounded-full px-1.5 py-0.5 font-mono text-[10px] uppercase ${kindClass(visit.kind, visit.id)}`}
              >
                {visit.id.startsWith("app_")
                  ? "app"
                  : visit.kind === "decision"
                    ? "jev"
                    : visit.kind}
              </span>
              <span className="font-medium text-[var(--brih-ink)]">
                {visit.label}
              </span>
              {visit.detail && (
                <span className="ml-2 text-[var(--brih-mute)]">
                  {visit.detail}
                </span>
              )}
            </div>
            <span className="shrink-0 font-mono text-[10px] uppercase text-[var(--brih-mute)]">
              {visit.status}
            </span>
          </li>
        ))}
      </ol>

      {trace.error && (
        <p className="rounded-md border border-[var(--brih-deny)]/30 bg-white/60 px-2 py-1.5 font-mono text-[11px] text-[var(--brih-deny)]">
          Graph error: {trace.error}
        </p>
      )}
      <p className="text-xs leading-relaxed text-[var(--brih-mute)]">
        {trace.note}
      </p>
    </div>
  );
}
