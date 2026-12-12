"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Shown only to the site owner. Sets the wallet that receives test merchant payments. */
export function OwnerSettings() {
  const [value, setValue] = useState("");
  const [effective, setEffective] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/admin/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setValue(d.settings?.testMerchantPayTo ?? "");
        setEffective(d.effectiveTestMerchantPayTo ?? null);
      })
      .catch(() => undefined);
  }, []);

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ testMerchantPayTo: value }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(d.error ?? "Could not save.");
        return;
      }
      setEffective(d.effectiveTestMerchantPayTo ?? null);
      setMsg("Saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="brih-panel space-y-3">
      <div>
        <h2 className="font-display text-2xl text-[var(--brih-ink)]">Owner settings</h2>
        <p className="mt-1 text-sm text-[var(--brih-mute)]">Only you can see this.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="merchant-wallet">Test merchant receiving wallet (Base)</Label>
        <Input
          id="merchant-wallet"
          placeholder="0x…"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="font-mono"
        />
        <p className="break-all text-xs text-[var(--brih-mute)]">
          Every user&apos;s $0.01 test payment goes to this wallet. Users only ever see &quot;Brih test shop&quot;.
          {" "}Now receiving: {effective ? `${effective.slice(0, 6)}…${effective.slice(-4)}` : "not set"}
        </p>
      </div>
      <div className="flex items-center gap-3">
        <Button type="button" size="sm" disabled={busy} onClick={save}>
          {busy ? "Saving…" : "Save"}
        </Button>
        {msg && <span className="text-sm text-[var(--brih-mute)]">{msg}</span>}
      </div>
    </div>
  );
}
