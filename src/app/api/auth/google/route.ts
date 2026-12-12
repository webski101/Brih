import { NextResponse, type NextRequest } from "next/server";
import { GOOGLE_STATE_COOKIE, googleConfig, startGoogle } from "@/lib/auth/google";

export const dynamic = "force-dynamic";

function safeNext(n: string | null) {
  return n && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/app";
}

/** Sends the browser to Google's consent screen. */
export function GET(req: NextRequest) {
  const cfg = googleConfig();
  if (!cfg) return NextResponse.redirect(new URL("/login?error=google_off", req.url));
  const start = startGoogle(cfg.clientId, req.nextUrl.origin, safeNext(req.nextUrl.searchParams.get("next")));
  const res = NextResponse.redirect(start.url);
  res.cookies.set(GOOGLE_STATE_COOKIE, start.cookie, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/auth/google",
    maxAge: 600,
  });
  return res;
}
