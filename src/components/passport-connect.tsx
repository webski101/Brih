"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ConnectView } from "@/lib/passport/connect";

/**
 * Connects the signed-in user's OWN Kite Passport. The user approves on
 * Kite's page and pastes back the pairing code Kite shows them.
 */
export function PassportConnect({
  mode,
  connection,
  onChange,
}: {
  mode: "mock" | "live";
  connection: ConnectView | null;
  onChange: (c: ConnectView) => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function step(body: Record<string, unknown>, label: string) {
    setBusy(label);
    setNote(null);
    try {
      const res = await fetch("/api/passport/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({
        error: `Brih didn't answer (HTTP ${res.status}). Try again.`,
      }));
      if (data.connection) onChange(data.connection as ConnectView);
      setNote(data.error ?? data.connection?.message ?? null);
      if (data.connection?.status === "connected") setCode("");
    } catch {
      setNote("Could not reach Brih. Try again.");
    } finally {
      setBusy(null);
    }
  }

  if (mode !== "live") {
    return (
      <div className="rounded-lg border border-dashed border-[var(--brih-line)] bg-white/40 px-3 py-3 text-xs text-[var(--brih-mute)]">
        <p className="text-sm font-medium text-[var(--brih-ink)]">Your Kite Passport</p>
        <p className="mt-1">
          Local test mode (KITE_PASSPORT_MODE=mock): a pretend session, no money moves.
        </p>
      </div>
    );
  }

  const c = connection;
  return (
    <div className="rounded-lg border border-[var(--brih-line)] bg-white/60 px-3 py-3 text-sm">
      <p className="font-medium text-[var(--brih-ink)]">Your Kite Passport</p>

      {(!c || c.status === "none") && (
        <>
          <p className="mt-1 text-xs text-[var(--brih-mute)]">
            Start here. Connect your own Passport so your agents pay from your account, inside the
            limits you approve. Brih never sees your Kite password or passkey.
          </p>
          <Button size="sm" className="mt-3 w-full sm:w-auto" disabled={!!busy} onClick={() => step({ step: "start" }, "start")}>
            {busy === "start" ? "Opening Kite…" : "Connect Kite Passport"}
          </Button>
        </>
      )}

      {c?.status === "pending" && (
        <div className="mt-2 space-y-2 text-xs text-[var(--brih-mute)]">
          <p>
            1. Open{" "}
            <a className="break-all text-[var(--brih-signal)] underline" href={c.approveUrl ?? "#"} target="_blank" rel="noreferrer">
              Kite&apos;s approval page
            </a>{" "}
            and sign in with your own Kite account.
          </p>
          {c.needsCode ? (
            <>
              <p>2. Paste the pairing code Kite shows you:</p>
              <form
                className="flex flex-col gap-2 sm:flex-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  void step({ step: "pair", code }, "pair");
                }}
              >
                <Input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Pairing code"
                  autoComplete="one-time-code"
                  className="h-8 font-mono"
                />
                <Button size="sm" type="submit" disabled={!!busy || !code.trim()}>
                  {busy === "pair" ? "Pairing…" : "Pair"}
                </Button>
              </form>
            </>
          ) : (
            <p>2. Once you have approved, press Check.</p>
          )}
          <div className="flex flex-wrap gap-2">
            {!c.needsCode && (
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => step({ step: "check" }, "check")}>
                {busy === "check" ? "Checking…" : "Check"}
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => step({ step: "start" }, "start")}>
              Start over
            </Button>
          </div>
        </div>
      )}

      {c?.status === "connected" && (
        <div className="mt-1 space-y-2 text-xs text-[var(--brih-mute)]">
          <p>
            Connected{c.kpassEmail ? ` as ${c.kpassEmail}` : ""}
            {c.agentId ? ` · agent ${c.agentId}` : ""}.
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={!!busy}
            onClick={() => step({ step: "disconnect" }, "disconnect")}
          >
            {busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
          </Button>
        </div>
      )}

      {note && <p className="mt-2 text-xs text-[var(--brih-deny,#b42318)]">{note}</p>}
    </div>
  );
}
