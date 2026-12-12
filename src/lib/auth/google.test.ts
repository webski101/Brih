import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryUserStore } from "../store/users";
import { finishGoogle, startGoogle, upsertGoogleUser } from "./google";
import { emailId } from "./secret";

function idToken(claims: Record<string, unknown>) {
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b({ alg: "RS256" })}.${b(claims)}.sig`;
}
const fakeFetch = (claims: Record<string, unknown>, status = 200) =>
  (async () => new Response(JSON.stringify({ id_token: idToken(claims) }), { status })) as unknown as typeof fetch;
const base = { aud: "cid", iss: "https://accounts.google.com", exp: 2e9, email_verified: true, sub: "g1", email: "A@x.co" };
const args = { code: "c", verifier: "v", origin: "https://brih.test", clientId: "cid", clientSecret: "s", now: 1e12 };

test("start uses PKCE and our callback", () => {
  const s = startGoogle("cid", "https://brih.test", "/app");
  const u = new URL(s.url);
  assert.equal(u.searchParams.get("redirect_uri"), "https://brih.test/api/auth/google/callback");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  const c = JSON.parse(s.cookie);
  assert.equal(c.state, u.searchParams.get("state"));
  assert.ok(c.verifier && c.verifier !== u.searchParams.get("code_challenge"));
});

test("accepts only a verified token for this app", async () => {
  assert.deepEqual(await finishGoogle({ ...args, fetchImpl: fakeFetch(base) }), { sub: "g1", email: "a@x.co" });
  await assert.rejects(finishGoogle({ ...args, fetchImpl: fakeFetch({ ...base, aud: "other" }) }), /another app/);
  await assert.rejects(finishGoogle({ ...args, fetchImpl: fakeFetch({ ...base, email_verified: false }) }), /verified/);
  await assert.rejects(finishGoogle({ ...args, fetchImpl: fakeFetch({ ...base, exp: 1 }) }), /expired/);
  await assert.rejects(finishGoogle({ ...args, fetchImpl: fakeFetch({ ...base, iss: "evil" }) }), /issuer/);
});

test("Google creates, then reuses, one account per email", async () => {
  const store = new MemoryUserStore();
  const u = await upsertGoogleUser(store, { sub: "g1", email: "a@x.co" });
  assert.equal(u.id, emailId("a@x.co"));
  assert.equal(u.passwordHash, "");
  assert.equal((await upsertGoogleUser(store, { sub: "g1", email: "a@x.co" })).sessionVersion, 0);
  await assert.rejects(upsertGoogleUser(store, { sub: "g2", email: "a@x.co" }), /different Google account/);
});

test("an unverified password account made by someone else is taken back by the real owner", async () => {
  const store = new MemoryUserStore();
  const id = emailId("v@x.co");
  await store.create({
    v: 1, id, email: "v@x.co", passwordHash: "scrypt$attacker", createdAt: "", sessionVersion: 0,
    passport: { sealedState: "x", status: "connected", kpassEmail: "attacker@x", kpassUserId: null, agentId: null, approveUrl: null, action: null, expiresAt: null, updatedAt: "" },
  });
  const u = await upsertGoogleUser(store, { sub: "gv", email: "v@x.co" });
  assert.equal(u.passwordHash, "", "attacker's password removed");
  assert.equal(u.passport, null, "attacker's Passport unlinked");
  assert.equal(u.sessionVersion, 1, "attacker's sessions signed out");
});
