import { redirect } from "next/navigation";
import { BrandMark } from "@/components/brand-mark";
import { sessionClaims } from "@/lib/auth/session";
import { AuthForm } from "./auth-form";

function safeNext(n: string | string[] | undefined) {
  const v = typeof n === "string" ? n : "";
  return v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/\\") ? v : "/app";
}

export async function AuthPage({
  mode,
  searchParams,
}: {
  mode: "login" | "signup";
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = safeNext((await searchParams).next);
  if (await sessionClaims().catch(() => null)) redirect(next);
  return (
    <div className="brih-shell flex min-h-screen flex-col">
      <header className="brih-nav">
        <div className="mx-auto flex w-full max-w-6xl items-center px-4 py-4 sm:px-6">
          <BrandMark />
        </div>
      </header>
      <main className="flex flex-1 items-start justify-center px-4 py-12">
        <div className="w-full max-w-sm rounded-2xl border border-[var(--brih-line)] bg-[var(--brih-panel)] p-6 shadow-sm">
          <h1 className="font-display text-2xl text-[var(--brih-ink)]">
            {mode === "login" ? "Log in to Brih" : "Create your Brih account"}
          </h1>
          <p className="mt-1 mb-6 text-sm text-[var(--brih-mute)]">
            {mode === "login"
              ? "Welcome back. Your Passport and policies are waiting."
              : "Then connect your own Kite Passport, or start in demo mode."}
          </p>
          <AuthForm mode={mode} next={next} />
        </div>
      </main>
    </div>
  );
}
