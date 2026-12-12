"use client";

import Link from "next/link";
import { useActionState } from "react";
import { login, signup, type AuthFormState } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function AuthForm({ mode, next }: { mode: "login" | "signup"; next: string }) {
  const [state, action, pending] = useActionState<AuthFormState, FormData>(
    mode === "login" ? login : signup,
    undefined,
  );
  const isLogin = mode === "login";
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="next" value={next} />
      <div className="space-y-1.5">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={state?.email ?? ""}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete={isLogin ? "current-password" : "new-password"}
          minLength={isLogin ? undefined : 8}
          required
        />
        {!isLogin && <p className="text-xs text-[var(--brih-mute)]">At least 8 characters.</p>}
      </div>
      {state?.error && (
        <p role="alert" className="rounded-md border border-[var(--brih-deny)]/30 bg-[var(--brih-deny)]/5 px-3 py-2 text-sm text-[var(--brih-deny)]">
          {state.error}
        </p>
      )}
      <Button type="submit" className="w-full rounded-full" disabled={pending}>
        {pending ? "One moment…" : isLogin ? "Log in" : "Create account"}
      </Button>
      <p className="text-center text-sm text-[var(--brih-mute)]">
        {isLogin ? "New to Brih? " : "Already have an account? "}
        <Link
          href={`${isLogin ? "/signup" : "/login"}${next !== "/app" ? `?next=${encodeURIComponent(next)}` : ""}`}
          className="text-[var(--brih-signal)] underline"
        >
          {isLogin ? "Sign up" : "Log in"}
        </Link>
      </p>
    </form>
  );
}
