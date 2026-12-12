import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";
import { sessionClaims } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

const STEPS = [
  {
    title: "Create your account",
    body: "Sign up with your email. Your policies, receipts and Passport link belong to your account only.",
  },
  {
    title: "Connect your own Kite Passport",
    body: "Approve Brih on Kite's own page and paste the pairing code. Brih never sees your Kite password or passkey.",
  },
  {
    title: "Let agents ask before they pay",
    body: "Every payment gets ALLOW, CAP or DENY from SERV, and your Passport session limits are the hard rails.",
  },
];

export default async function Landing() {
  const signedIn = !!(await sessionClaims().catch(() => null));
  return (
    <div className="brih-shell min-h-screen">
      <header className="brih-nav">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <BrandMark />
          <nav className="flex items-center gap-2">
            {signedIn ? (
              <Link href="/app" className="brih-cta-solid">
                Open Brih
              </Link>
            ) : (
              <>
                <Link href="/login" className="brih-cta-ghost">
                  Log in
                </Link>
                <Link href="/signup" className="brih-cta-solid">
                  Sign up
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 sm:px-6">
        <section className="brih-hero">
          <div className="brih-hero-inner">
            <p className="brih-kicker">Kite Passport · SERV · spend gate</p>
            <h1 className="mt-4 font-display text-5xl leading-[0.95] tracking-tight text-white sm:text-7xl">
              Your agents ask Brih before they spend.
            </h1>
            <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-white/80 sm:text-base">
              Brih checks every payment an AI agent wants to make against your policy and your own
              Kite Passport session, then answers ALLOW, CAP or DENY before any money moves.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              {signedIn ? (
                <Link href="/app" className="brih-cta-light">
                  Open Brih
                </Link>
              ) : (
                <>
                  <Link href="/signup" className="brih-cta-light">
                    Create an account
                  </Link>
                  <Link href="/login" className="brih-cta-outline">
                    I already have one
                  </Link>
                </>
              )}
            </div>
          </div>
        </section>

        <section className="brih-section">
          <h2 className="font-display text-2xl text-[var(--brih-ink)]">How it works</h2>
          <ol className="mt-5 grid gap-4 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="rounded-2xl border border-[var(--brih-line)] bg-[var(--brih-panel)] p-5">
                <p className="font-display text-sm text-[var(--brih-signal)]">Step {i + 1}</p>
                <p className="mt-2 font-display text-lg text-[var(--brih-ink)]">{s.title}</p>
                <p className="mt-2 text-sm leading-relaxed text-[var(--brih-mute)]">{s.body}</p>
              </li>
            ))}
          </ol>
          <p className="mt-6 max-w-2xl text-sm text-[var(--brih-mute)]">
            Every account uses its own Kite Passport. One person&apos;s agents can never spend from
            another person&apos;s Passport, and nothing is paid until you connect yours and approve a
            spending session with your passkey.
          </p>
        </section>
      </main>
    </div>
  );
}
