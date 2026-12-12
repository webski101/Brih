import { redirect } from "next/navigation";
import { BrandMark } from "@/components/brand-mark";
import { sessionClaims } from "@/lib/auth/session";
import { googleEnabled } from "@/lib/auth/google";
import { AuthForm } from "./auth-form";

const ERRORS: Record<string, string> = {
  google_off: "Google sign-in isn't set up on this site yet.",
  google_cancelled: "Google sign-in was cancelled.",
  google_state: "That Google sign-in expired. Try again.",
  google_other: "This email is linked to a different Google account.",
  google_unverified: "Your Google email isn't verified.",
  google_failed: "Google sign-in failed. Try again.",
};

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
  const sp = await searchParams;
  const next = safeNext(sp.next);
  const error = typeof sp.error === "string" ? (ERRORS[sp.error] ?? null) : null;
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
          {error && (
            <p role="alert" className="mb-4 rounded-md border border-[var(--brih-deny)]/30 bg-[var(--brih-deny)]/5 px-3 py-2 text-sm text-[var(--brih-deny)]">
              {error}
            </p>
          )}
          {googleEnabled() && (
            <>
              <a
                href={`/api/auth/google?next=${encodeURIComponent(next)}`}
                className="flex w-full items-center justify-center gap-2 rounded-full border border-[var(--brih-line)] bg-white px-4 py-2 text-sm font-medium text-[var(--brih-ink)] hover:border-[var(--brih-signal)]"
              >
                <svg aria-hidden width="16" height="16" viewBox="0 0 48 48">
                  <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
                  <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                  <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                  <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
                </svg>
                Continue with Google
              </a>
              <div className="my-5 flex items-center gap-3 text-xs text-[var(--brih-mute)]">
                <span className="h-px flex-1 bg-[var(--brih-line)]" />
                or with email
                <span className="h-px flex-1 bg-[var(--brih-line)]" />
              </div>
            </>
          )}
          <AuthForm mode={mode} next={next} />
        </div>
      </main>
    </div>
  );
}
