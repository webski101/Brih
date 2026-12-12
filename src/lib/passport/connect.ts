import type { PassportLink } from "../store/users";
import { kpass, KpassError, type KpassRunner } from "./kpass";
import type { KpassJob } from "./user-kpass";

/**
 * Connecting a Brih user's own Kite Passport, using kpass's sign-in for
 * machines with no browser (from gokite-ai/passport-skills, authenticate-user):
 *
 *   1. `kpass login` answers with an approve_url. The user opens it, signs in
 *      to Kite with their own email/passkey, and the page shows a pairing code.
 *   2. They type the code into Brih: `kpass login pair --code <CODE>`.
 *      (If kpass instead reports a browser sign-in, `kpass login status` finishes it.)
 *   3. `kpass agent:register --type brih` registers Brih as that user's agent.
 *
 * Brih never sees the user's Kite password or passkey, only the login kpass
 * saves, which is sealed onto that user's own account.
 */

export const AGENT_TYPE = "brih";

export type ConnectView = {
  status: "none" | "pending" | "connected";
  approveUrl: string | null;
  needsCode: boolean;
  expiresAt: string | null;
  kpassEmail: string | null;
  agentId: string | null;
  message: string | null;
};

export function viewOf(link: PassportLink | null, message: string | null = null): ConnectView {
  if (!link) {
    return { status: "none", approveUrl: null, needsCode: false, expiresAt: null, kpassEmail: null, agentId: null, message };
  }
  return {
    status: link.status,
    approveUrl: link.status === "pending" ? link.approveUrl : null,
    needsCode: link.status === "pending" && link.action === "enter_pairing_code",
    expiresAt: link.status === "pending" ? link.expiresAt : null,
    kpassEmail: link.kpassEmail,
    agentId: link.agentId,
    message,
  };
}

function s(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

function errMessage(err: unknown) {
  return err instanceof KpassError
    ? (err.userMessage ?? err.hint ?? err.message)
    : err instanceof Error
      ? err.message
      : "Kite Passport did not answer.";
}

/**
 * Phones turn "-" into "–" or "—" and add spaces; Kite's codes are letters,
 * digits and plain dashes, upper case.
 */
export function normalizePairingCode(code: string) {
  return code
    .normalize("NFKC")
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-")
    .replace(/\s+/g, "")
    .toUpperCase();
}

/** Pairing codes as Kite shows them: letters, digits and dashes. */
export const PAIRING_CODE = /^[A-Za-z0-9-]{4,32}$/;

/** Step 1. Run with a fresh (empty) kpass folder. */
export const startConnect: KpassJob<ConnectView> = async (runner) => {
  const out = await kpass(runner, ["login"]);
  const approveUrl = s(out.approve_url);
  if (!approveUrl) {
    throw new Error("Kite Passport did not return a sign-in link. Try again.");
  }
  const link: Partial<PassportLink> = {
    status: "pending",
    approveUrl,
    action: s(out.action),
    expiresAt: s(out.expires_at),
    kpassEmail: null,
    kpassUserId: null,
    agentId: null,
  };
  return { result: viewOf({ ...(link as PassportLink) }), link };
};

async function registerAgent(runner: KpassRunner, signedIn: Record<string, unknown>, link: PassportLink | null) {
  const agent = await kpass(runner, ["agent:register", "--type", AGENT_TYPE]);
  const next: Partial<PassportLink> = {
    status: "connected",
    approveUrl: null,
    action: null,
    expiresAt: null,
    kpassEmail: s(signedIn.email) ?? link?.kpassEmail ?? null,
    kpassUserId: s(signedIn.user_id) ?? link?.kpassUserId ?? null,
    agentId: s(agent.agent_id),
  };
  return next;
}

/** Step 2 (no-browser flow): the pairing code from the approval page. */
export function pairConnect(code: string): KpassJob<ConnectView> {
  return async (runner, link) => {
    if (!link || link.status !== "pending") {
      return { result: viewOf(link, "Start connecting first.") };
    }
    const trimmed = normalizePairingCode(code);
    if (!PAIRING_CODE.test(trimmed)) {
      return { result: viewOf(link, "That doesn't look like a pairing code. Copy it from the Kite approval page.") };
    }
    let signedIn: Record<string, unknown>;
    try {
      signedIn = await kpass(runner, ["login", "pair", "--code", trimmed]);
    } catch (err) {
      const expired = /expired/i.test(errMessage(err));
      return expired
        ? { result: viewOf(null, "That sign-in expired. Start again."), link: null }
        : { result: viewOf(link, `Kite rejected the code: ${errMessage(err)}`) };
    }
    try {
      const next = await registerAgent(runner, signedIn, link);
      return { result: viewOf({ ...link, ...next }), link: next };
    } catch (err) {
      // Signed in, but the agent isn't registered yet: keep the login and let "check" retry.
      const partial = { kpassEmail: s(signedIn.email), kpassUserId: s(signedIn.user_id), action: null };
      return {
        result: viewOf({ ...link, ...partial }, `Signed in, but registering Brih failed: ${errMessage(err)}. Press Check to retry.`),
        link: partial,
      };
    }
  };
}

/** Step 2 (browser flow), or a retry after a failed agent registration. */
export const checkConnect: KpassJob<ConnectView> = async (runner, link) => {
  if (!link) return { result: viewOf(null) };
  if (link.status === "connected") return { result: viewOf(link) };
  let st: Record<string, unknown>;
  try {
    st = link.kpassUserId
      ? { login_status: "signed_in", email: link.kpassEmail, user_id: link.kpassUserId }
      : await kpass(runner, ["login", "status", "--wait", "20"], { timeoutMs: 40_000 });
  } catch (err) {
    return { result: viewOf(link, errMessage(err)) };
  }
  const state =
    s(st.login_status) ??
    ({ success: "signed_in", pending: "pending", expired: "expired", error: "failed" } as Record<string, string>)[
      s(st.status) ?? ""
    ] ??
    "pending";
  if (state === "signed_in") {
    try {
      const next = await registerAgent(runner, st, link);
      return { result: viewOf({ ...link, ...next }), link: next };
    } catch (err) {
      return { result: viewOf(link, `Registering Brih failed: ${errMessage(err)}`) };
    }
  }
  if (state === "expired" || state === "failed") {
    return { result: viewOf(null, "That sign-in expired. Start again."), link: null };
  }
  return {
    result: viewOf(
      link,
      link.action === "enter_pairing_code"
        ? "Waiting for you: approve on Kite, then paste the pairing code here."
        : "Not approved yet. Finish signing in on the Kite page.",
    ),
  };
};

/** Signs Brih's agent out of the user's Passport and forgets the saved login. */
export const disconnect: KpassJob<ConnectView> = async (runner, link) => {
  if (link?.sealedState) {
    try {
      await kpass(runner, ["logout"]);
    } catch {
      // Forget the login anyway; the user can also revoke the agent in Kite.
    }
  }
  return { result: viewOf(null), link: null };
};
