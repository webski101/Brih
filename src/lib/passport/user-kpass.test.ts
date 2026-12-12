import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getPassportSession } from "../kite";
import { emailId } from "../auth/secret";
import { MemoryUserStore, type UserRecord } from "../store/users";
import { checkConnect, disconnect, pairConnect, startConnect } from "./connect";
import type { KpassResult, KpassRunner } from "./kpass";
import { withUserKpass } from "./user-kpass";

const SECRET = "s".repeat(40);
const ok = (json: Record<string, unknown>): KpassResult => ({ exitCode: 0, json, stderr: "" });

function user(email: string): UserRecord {
  return { v: 1, id: emailId(email), email, passwordHash: "x", createdAt: "", passport: null };
}

/**
 * A fake kpass that behaves like the real one on disk: `login pair` writes
 * config.json into HOME/.kite-passport, and every command reports whose
 * login it found there.
 */
function fakeKpass(log: { home: string; args: string[]; who: string | null }[]) {
  return (home: string): KpassRunner =>
    async (args) => {
      const cfg = path.join(home, ".kite-passport", "config.json");
      const who = existsSync(cfg) ? (JSON.parse(readFileSync(cfg, "utf8")).email as string) : null;
      log.push({ home, args, who });
      const cmd = args.slice(0, 2).join(" ");
      if (args[0] === "login" && args.length <= 3 && args[1] !== "pair" && args[1] !== "status") {
        mkdirSync(path.dirname(cfg), { recursive: true });
        writeFileSync(path.join(home, ".kite-passport", "pending.json"), "{}");
        return ok({ action: "enter_pairing_code", approve_url: "https://passport.gokite.ai/approve/req_1", expires_at: "2099-01-01T00:00:00Z" });
      }
      if (cmd === "login pair") {
        const code = args[args.indexOf("--code") + 1];
        if (code !== "GOOD-CODE") return { exitCode: 3, json: { error: "invalid pairing code" }, stderr: "" };
        const email = currentEmail;
        writeFileSync(cfg, JSON.stringify({ email, jwt: `jwt-for-${email}` }));
        return ok({ email, user_id: `kite_${email}` });
      }
      if (cmd === "agent:register --type") return ok({ agent_id: `agent_${who}` });
      if (cmd === "session list") {
        if (!who) return { exitCode: 3, json: { error: "Not logged in" }, stderr: "" };
        return ok({
          sessions: [
            {
              id: `session_${who}`,
              status: "active",
              expires_at: "2099-01-01T00:00:00Z",
              delegation: { payment_policy: { max_amount_per_tx: "10", max_total_amount: who === "alice@x.co" ? "100" : "7" } },
              usage: { spent_total: "0" },
            },
          ],
        });
      }
      if (cmd === "logout") return ok({});
      throw new Error(`unexpected kpass ${args.join(" ")}`);
    };
}
let currentEmail = "";

test("each user connects and reads only their own Passport", async () => {
  process.env.KITE_PASSPORT_MODE = "live";
  const store = new MemoryUserStore();
  const alice = user("alice@x.co");
  const bob = user("bob@x.co");
  await store.create(alice);
  await store.create(bob);
  const log: { home: string; args: string[]; who: string | null }[] = [];
  const deps = { store, secret: SECRET, makeRunner: fakeKpass(log) };

  // Alice connects.
  currentEmail = "alice@x.co";
  const started = await withUserKpass(alice.id, startConnect, { fresh: true, ...deps });
  assert.equal(started.status, "pending");
  assert.equal(started.needsCode, true);
  assert.match(started.approveUrl ?? "", /passport\.gokite\.ai/);

  const bad = await withUserKpass(alice.id, pairConnect("WRONG-1"), deps);
  assert.equal(bad.status, "pending");
  assert.match(bad.message ?? "", /rejected/);

  const done = await withUserKpass(alice.id, pairConnect("GOOD-CODE"), deps);
  assert.equal(done.status, "connected");
  assert.equal(done.kpassEmail, "alice@x.co");
  assert.equal(done.agentId, "agent_alice@x.co");

  // Stored sealed, not in plain text.
  const stored = (await store.get(alice.id))!.user.passport!;
  assert.ok(stored.sealedState?.startsWith("v1."));
  assert.ok(!stored.sealedState!.includes("jwt-for"));

  // Bob has connected nothing: his session is missing, never Alice's.
  const bobRow = (await store.get(bob.id))!.user;
  const bobSession = await getPassportSession(bobRow, deps);
  assert.equal(bobSession.status, "missing");
  assert.match(bobSession.error ?? "", /Connect your Kite Passport/);

  // Alice reads her own session through her own login.
  const aliceRow = (await store.get(alice.id))!.user;
  const aliceSession = await getPassportSession(aliceRow, deps);
  assert.equal(aliceSession.sessionId, "session_alice@x.co");

  // Bob connects his own; each user's kpass only ever saw their own login.
  currentEmail = "bob@x.co";
  await withUserKpass(bob.id, startConnect, { fresh: true, ...deps });
  await withUserKpass(bob.id, pairConnect("GOOD-CODE"), deps);
  const bobSession2 = await getPassportSession((await store.get(bob.id))!.user, deps);
  assert.equal(bobSession2.sessionId, "session_bob@x.co");
  assert.equal(bobSession2.budgetUsdc, 7);

  for (const l of log.filter((x) => x.args[0] === "session")) {
    assert.ok(l.who === "alice@x.co" || l.who === "bob@x.co");
  }
  // Alice and Bob never shared a folder, and no folder is left behind.
  const homesOf = (who: string) => new Set(log.filter((l) => l.who === who).map((l) => l.home));
  for (const h of homesOf("alice@x.co")) assert.ok(!homesOf("bob@x.co").has(h));
  assert.ok(log.every((l) => !existsSync(l.home)));

  // A record copied onto another account can't be opened there.
  const bobRec = (await store.get(bob.id))!;
  await store.put({ ...bobRec.user, passport: { ...stored } }, bobRec.etag);
  const swapped = await getPassportSession((await store.get(bob.id))!.user, deps);
  assert.equal(swapped.status, "missing");

  // Disconnect forgets the login.
  const off = await withUserKpass(alice.id, disconnect, deps);
  assert.equal(off.status, "none");
  assert.equal((await store.get(alice.id))!.user.passport, null);
  process.env.KITE_PASSPORT_MODE = "mock";
});

test("check finishes a browser sign-in and expired sign-ins reset", async () => {
  const store = new MemoryUserStore();
  const u = user("carol@x.co");
  await store.create({
    ...u,
    passport: {
      sealedState: null, status: "pending", kpassEmail: null, kpassUserId: null, agentId: null,
      approveUrl: "https://passport.gokite.ai/approve/r", action: null, expiresAt: null, updatedAt: "",
    },
  });
  const answers: Record<string, Record<string, unknown>> = {
    "login status": { login_status: "pending" },
  };
  const makeRunner = (): KpassRunner => async (args) => {
    const key = args.slice(0, 2).join(" ");
    if (key === "agent:register --type") return ok({ agent_id: "agent_c" });
    return ok(answers[key]);
  };
  const deps = { store, secret: SECRET, makeRunner };
  assert.equal((await withUserKpass(u.id, checkConnect, deps)).status, "pending");
  answers["login status"] = { status: "success", email: "carol@x.co", user_id: "kite_c" };
  const done = await withUserKpass(u.id, checkConnect, deps);
  assert.equal(done.status, "connected");
  assert.equal(done.agentId, "agent_c");

  const v = user("dave@x.co");
  await store.create({ ...v, passport: { ...(await store.get(u.id))!.user.passport!, status: "pending", kpassUserId: null, sealedState: null } });
  answers["login status"] = { login_status: "expired" };
  const expired = await withUserKpass(v.id, checkConnect, deps);
  assert.equal(expired.status, "none");
});

test("demo sessions are per user", async () => {
  const { applyMockSpend, getMockSession } = await import("../kite");
  applyMockSpend("u1", 50);
  assert.equal(getMockSession("u1").spentUsdc, 62.5);
  assert.equal(getMockSession("u2").spentUsdc, 12.5);
});

test("pairing codes typed on phones are cleaned up", async () => {
  const { normalizePairingCode, PAIRING_CODE } = await import("./connect");
  for (const typed of ["0tx4-1dbv", "0TX4–1DBV", "0TX4 — 1DBV ", "０TX4-1DBV"]) {
    const c = normalizePairingCode(typed);
    assert.equal(c, "0TX4-1DBV");
    assert.ok(PAIRING_CODE.test(c));
  }
});
