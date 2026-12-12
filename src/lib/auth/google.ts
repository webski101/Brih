import { createHash, randomBytes } from "node:crypto";
import { emailId, normalizeEmail } from "./secret";
import type { Stored, UserRecord, UserStore } from "../store/users";
import { UserExistsError } from "../store/users";

/**
 * "Continue with Google": OAuth 2.0 authorization code flow with PKCE and a
 * state check. Turned on by GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET.
 * The ID token comes straight from Google's token endpoint over TLS, so its
 * claims are trusted as-is (Google's documented server-side flow); Brih
 * still checks the audience, issuer, expiry and that the email is verified.
 */

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_STATE_COOKIE = "brih_google";

export function googleConfig(env: Record<string, string | undefined> = process.env) {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function googleEnabled() {
  return googleConfig() !== null;
}

export function redirectUri(origin: string) {
  return `${origin}/api/auth/google/callback`;
}

export type GoogleStart = { url: string; cookie: string };

/** Builds the Google consent URL, plus the cookie value that the callback checks. */
export function startGoogle(clientId: string, origin: string, next: string): GoogleStart {
  const state = randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = new URL(GOOGLE_AUTH_URL);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(origin),
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return { url: url.toString(), cookie: JSON.stringify({ state, verifier, next }) };
}

export type GoogleIdentity = { sub: string; email: string };

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const part = jwt.split(".")[1];
  if (!part) throw new Error("Google returned a malformed ID token.");
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
}

/** Exchanges the code for Google's ID token and returns the verified identity. */
export async function finishGoogle(input: {
  code: string;
  verifier: string;
  origin: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<GoogleIdentity> {
  const res = await (input.fetchImpl ?? fetch)(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: input.code,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: redirectUri(input.origin),
      grant_type: "authorization_code",
      code_verifier: input.verifier,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof data.id_token !== "string") {
    throw new Error(`Google sign-in failed${typeof data.error === "string" ? `: ${data.error}` : "."}`);
  }
  const claims = decodeJwtPayload(data.id_token);
  const now = Math.floor((input.now ?? Date.now()) / 1000);
  if (claims.aud !== input.clientId) throw new Error("Google ID token is for another app.");
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") {
    throw new Error("Google ID token has the wrong issuer.");
  }
  if (typeof claims.exp !== "number" || claims.exp < now) throw new Error("Google ID token expired.");
  if (claims.email_verified !== true || typeof claims.email !== "string" || typeof claims.sub !== "string") {
    throw new Error("Your Google email isn't verified.");
  }
  return { sub: claims.sub, email: normalizeEmail(claims.email) };
}

/**
 * Finds or creates the Brih account for a Google identity (accounts are keyed
 * by email). If an email+password account was made for this address but the
 * email was never verified, whoever made it may not own the address: its
 * password, other sessions and Passport link are dropped before the real
 * owner gets in.
 */
export async function upsertGoogleUser(store: UserStore, g: GoogleIdentity): Promise<UserRecord> {
  const id = emailId(g.email);
  for (let attempt = 0; attempt < 2; attempt++) {
    const row: Stored | null = await store.get(id);
    if (!row) {
      const user: UserRecord = {
        v: 1,
        id,
        email: g.email,
        passwordHash: "",
        createdAt: new Date().toISOString(),
        passport: null,
        emailVerified: true,
        google: { sub: g.sub },
        sessionVersion: 0,
      };
      try {
        return (await store.create(user)).user;
      } catch (err) {
        if (err instanceof UserExistsError) continue;
        throw err;
      }
    }
    const u = row.user;
    if (u.google?.sub && u.google.sub !== g.sub) {
      throw new Error("This email is linked to a different Google account.");
    }
    if (u.google?.sub === g.sub && u.emailVerified) return u;
    const next: UserRecord = u.emailVerified
      ? { ...u, google: { sub: g.sub } }
      : {
          ...u,
          passwordHash: "",
          passport: null,
          emailVerified: true,
          google: { sub: g.sub },
          sessionVersion: (u.sessionVersion ?? 0) + 1,
        };
    return (await store.put(next, row.etag)).user;
  }
  throw new Error("Could not save your account. Try again.");
}
