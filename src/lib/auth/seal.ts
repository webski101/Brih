import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * AES-256-GCM sealing for secrets stored on a user's account (their kpass
 * login). The key is derived from AUTH_SECRET, and the user id is bound in
 * as associated data, so one user's sealed login can't be swapped onto
 * another account and opened there.
 */
function key(secret: string) {
  return Buffer.from(hkdfSync("sha256", secret, "brih", "kpass-state-v1", 32));
}

export function seal(plaintext: string, secret: string, uid: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(secret), iv);
  c.setAAD(Buffer.from(uid));
  const data = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function unseal(sealed: string, secret: string, uid: string): string {
  const [v, iv, tag, data] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || data === undefined) throw new Error("Sealed value is malformed");
  const d = createDecipheriv("aes-256-gcm", key(secret), Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(uid));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
}
