import { createHash } from "node:crypto";

/**
 * AUTH_SECRET signs login cookies and (through HKDF) encrypts each user's
 * saved Kite Passport login. On Vercel it must be set; locally a fixed dev
 * secret keeps `npm run dev` working with no setup.
 */
const DEV_SECRET = "brih-local-dev-secret-not-for-production";

export function authSecret(env: Record<string, string | undefined> = process.env): string {
  const s = env.AUTH_SECRET?.trim();
  if (s && s.length >= 32) return s;
  if (env.VERCEL) {
    throw new Error("AUTH_SECRET is not set (needs 32+ characters). Add it in the Vercel project settings.");
  }
  return DEV_SECRET;
}

/** A short, stable id for an email address (used as the account id). */
export function emailId(email: string): string {
  return createHash("sha256").update(normalizeEmail(email)).digest("hex").slice(0, 24);
}

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}
