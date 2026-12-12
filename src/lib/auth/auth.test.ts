import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword } from "./password";
import { seal, unseal } from "./seal";
import { authSecret, emailId } from "./secret";
import { createSessionToken, verifySessionToken } from "./token";

const SECRET = "x".repeat(40);

test("passwords hash and verify", async () => {
  const h = await hashPassword("correct horse");
  assert.ok(h.startsWith("scrypt$"));
  assert.equal(await verifyPassword("correct horse", h), true);
  assert.equal(await verifyPassword("wrong horse", h), false);
  assert.equal(await verifyPassword("x", "garbage"), false);
});

test("session tokens verify, expire, and reject tampering", () => {
  const t = createSessionToken({ uid: "a".repeat(24), email: "a@b.co" }, SECRET, 0);
  assert.equal(verifySessionToken(t, SECRET, 1000)?.email, "a@b.co");
  assert.equal(verifySessionToken(t, "y".repeat(40), 1000), null);
  assert.equal(verifySessionToken(t, SECRET, 8 * 24 * 3600 * 1000), null, "expired after 7 days");
  const [body, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ uid: "b".repeat(24), email: "x@y.z", exp: 9e9 })).toString("base64url");
  assert.equal(verifySessionToken(`${forged}.${sig}`, SECRET, 1000), null);
  assert.equal(verifySessionToken(`${body}.`, SECRET, 1000), null);
  assert.equal(verifySessionToken(undefined, SECRET), null);
});

test("a sealed Passport login only opens for the same user", () => {
  const sealed = seal("kpass-login", SECRET, "user-a");
  assert.equal(unseal(sealed, SECRET, "user-a"), "kpass-login");
  assert.throws(() => unseal(sealed, SECRET, "user-b"));
  assert.throws(() => unseal(sealed, "z".repeat(40), "user-a"));
});

test("AUTH_SECRET is required on Vercel", () => {
  assert.throws(() => authSecret({ VERCEL: "1" }), /AUTH_SECRET/);
  assert.throws(() => authSecret({ VERCEL: "1", AUTH_SECRET: "short" }), /AUTH_SECRET/);
  assert.equal(authSecret({ VERCEL: "1", AUTH_SECRET: SECRET }), SECRET);
  assert.ok(authSecret({}).length >= 32, "local dev falls back to a dev secret");
});

test("account ids ignore email case and spaces", () => {
  assert.equal(emailId(" A@B.co "), emailId("a@b.co"));
  assert.match(emailId("a@b.co"), /^[a-f0-9]{24}$/);
});

test("ETags match with or without quotes and W/", async () => {
  const { sameEtag } = await import("../store/users");
  assert.ok(sameEtag('"abc"', "abc"));
  assert.ok(sameEtag('W/"abc"', '"abc"'));
  assert.ok(!sameEtag('"abc"', '"abd"'));
});
