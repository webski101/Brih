import { NextResponse, type NextRequest } from "next/server";
import { finishGoogle, GOOGLE_STATE_COOKIE, googleConfig, upsertGoogleUser } from "@/lib/auth/google";
import { authSecret } from "@/lib/auth/secret";
import { createSessionToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/token";
import { userStore } from "@/lib/store/users";

export const dynamic = "force-dynamic";

function fail(req: NextRequest, error: string) {
  const res = NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(error)}`, req.url));
  res.cookies.delete({ name: GOOGLE_STATE_COOKIE, path: "/api/auth/google" });
  return res;
}

/** Google sends the browser back here with ?code&state. */
export async function GET(req: NextRequest) {
  const cfg = googleConfig();
  if (!cfg) return fail(req, "google_off");
  const params = req.nextUrl.searchParams;
  if (params.get("error")) return fail(req, "google_cancelled");

  let saved: { state?: string; verifier?: string; next?: string } = {};
  try {
    saved = JSON.parse(req.cookies.get(GOOGLE_STATE_COOKIE)?.value ?? "{}");
  } catch {
    saved = {};
  }
  const code = params.get("code");
  if (!code || !saved.state || !saved.verifier || params.get("state") !== saved.state) {
    return fail(req, "google_state");
  }

  try {
    const identity = await finishGoogle({
      code,
      verifier: saved.verifier,
      origin: req.nextUrl.origin,
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
    });
    const user = await upsertGoogleUser(userStore(), identity);
    const next = saved.next && saved.next.startsWith("/") && !saved.next.startsWith("//") ? saved.next : "/app";
    const res = NextResponse.redirect(new URL(next, req.url));
    res.cookies.set(
      SESSION_COOKIE,
      createSessionToken({ uid: user.id, email: user.email, sv: user.sessionVersion ?? 0 }, authSecret()),
      sessionCookieOptions(),
    );
    res.cookies.delete({ name: GOOGLE_STATE_COOKIE, path: "/api/auth/google" });
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    return fail(
      req,
      /different Google account/.test(msg) ? "google_other" : /isn't verified/.test(msg) ? "google_unverified" : "google_failed",
    );
  }
}
