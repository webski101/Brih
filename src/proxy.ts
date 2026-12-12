import { NextResponse, type NextRequest } from "next/server";
import { authSecret } from "@/lib/auth/secret";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth/token";

/**
 * Keeps the app behind login. The landing page, /login and /signup stay
 * public; everything else needs a valid signed session cookie. Route
 * handlers also check the user themselves (and load their account), so
 * this is the first gate, not the only one.
 */
export function proxy(request: NextRequest) {
  let signedIn = false;
  try {
    signedIn = !!verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value, authSecret());
  } catch {
    signedIn = false;
  }
  const { pathname, search } = request.nextUrl;
  // Signing in must work while logged out, and the x402 test merchant is
  // called by Kite's servers, which carry no Brih login.
  if (signedIn || pathname.startsWith("/api/auth/") || pathname.startsWith("/api/x402/")) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Log in to use Brih." }, { status: 401 });
  }
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/app/:path*", "/bench/:path*", "/api/:path*"],
};
