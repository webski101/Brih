import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Login cookie: base64url(JSON payload) + "." + HMAC-SHA256 signature.
 * Stateless, so it works across Vercel instances; `sv` (session version)
 * lets "log out everywhere" invalidate old cookies once the user record is read.
 */
export type SessionClaims = {
  uid: string;
  email: string;
  /** Account session version at login; an older one is signed out. */
  sv?: number;
  /** Expiry, unix seconds. */
  exp: number;
};

export const SESSION_COOKIE = "brih_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

function sign(data: string, secret: string) {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function createSessionToken(
  claims: Omit<SessionClaims, "exp">,
  secret: string,
  now = Date.now(),
): string {
  const payload: SessionClaims = { ...claims, exp: Math.floor(now / 1000) + SESSION_TTL_SECONDS };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

export function verifySessionToken(
  token: string | undefined | null,
  secret: string,
  now = Date.now(),
): SessionClaims | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = Buffer.from(token.slice(dot + 1));
  const want = Buffer.from(sign(body, secret));
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionClaims;
    if (typeof claims.uid !== "string" || typeof claims.email !== "string") return null;
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= now) return null;
    return claims;
  } catch {
    return null;
  }
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}
