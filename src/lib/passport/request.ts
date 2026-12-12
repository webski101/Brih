import type { Policy } from "../types";
import { kpass, KpassError, type KpassRunner } from "./kpass";
import { policyToDelegation, type PassportDelegation } from "./delegation";

/**
 * Ask the owner to approve a Passport session built from the Brih policy.
 * Follows Passport's own flow: preview first (sends nothing), then create, which
 * returns a passkey approval link, then poll the request id.
 */

export type SessionRequestResult = {
  stage: "preview" | "approval_required" | "approved" | "pending" | "rejected" | "expired" | "reuse_available" | "error";
  delegation: PassportDelegation | null;
  userMessage: string | null;
  approvalUrl: string | null;
  requestId: string | null;
  sessionId: string | null;
  errorCode: string | null;
};

function s(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

function fromError(err: unknown, delegation: PassportDelegation | null): SessionRequestResult {
  const k = err instanceof KpassError ? err : null;
  const code = k?.errorCode ?? null;
  return {
    stage: /expired/i.test(k?.message ?? "") ? "expired" : /rejected/i.test(k?.message ?? "") ? "rejected" : "error",
    delegation,
    userMessage: err instanceof Error ? err.message : "Passport request failed.",
    approvalUrl: null,
    requestId: null,
    sessionId: null,
    errorCode: code,
  };
}

export async function requestSessionFromPolicy(
  runner: KpassRunner,
  policy: Policy,
  opts: { send: boolean; agentLabel?: string },
): Promise<SessionRequestResult> {
  const delegation = policyToDelegation(policy, { agentLabel: opts.agentLabel });
  const args = [
    "session",
    "create",
    "--delegation",
    JSON.stringify(delegation),
    "--separate",
  ];
  // The session must match the policy exactly, so never silently reuse a different one.
  args.push(opts.send ? "--no-reuse" : "--preview");
  try {
    const out = await kpass(runner, args);
    if (out.reuse_available === true) {
      return {
        stage: "reuse_available",
        delegation,
        userMessage: s(out.user_message) ?? s(out.hint),
        approvalUrl: null,
        requestId: null,
        sessionId: null,
        errorCode: null,
      };
    }
    return {
      stage: opts.send ? "approval_required" : "preview",
      delegation,
      userMessage: s(out.user_message),
      approvalUrl: s(out.approval_url),
      requestId: s(out.request_id),
      sessionId: null,
      errorCode: null,
    };
  } catch (err) {
    return fromError(err, delegation);
  }
}

/** Kite request ids look like `req_…` or `agent_session_req_…`. */
export function isRequestId(id: string): boolean {
  return /^(?:[a-z_]*_)?req_[A-Za-z0-9_-]{1,120}$/.test(id);
}

/** One non-blocking status check of a pending approval request. */
export async function checkSessionRequest(
  runner: KpassRunner,
  requestId: string,
): Promise<SessionRequestResult> {
  const delegation = null;
  if (!isRequestId(requestId)) {
    return { ...fromError(new Error("Invalid request id."), delegation) };
  }
  try {
    const out = await kpass(runner, ["session", "status", "--request-id", requestId]);
    const sessionId = s(out.session_id) ?? s((out.session as Record<string, unknown> | undefined)?.id);
    return {
      stage: sessionId ? "approved" : "pending",
      delegation,
      userMessage: s(out.user_message) ?? s(out.hint),
      approvalUrl: s(out.approval_url),
      requestId,
      sessionId,
      errorCode: null,
    };
  } catch (err) {
    return { ...fromError(err, delegation), requestId };
  }
}

/**
 * Check every saved request, newest first, and stop at the first approved one.
 * Returns the result plus the requests still worth keeping (only pending ones).
 */
export async function checkSavedRequests(
  runner: KpassRunner,
  requestIds: string[],
): Promise<{ result: SessionRequestResult; keep: string[] }> {
  const keep: string[] = [];
  let last: SessionRequestResult | null = null;
  for (const id of requestIds.filter(isRequestId)) {
    const r = await checkSessionRequest(runner, id);
    if (r.stage === "approved") return { result: r, keep: [] };
    if (r.stage === "pending") keep.push(id);
    last = last ?? r;
  }
  return {
    result:
      last ?? {
        stage: "error",
        delegation: null,
        userMessage: "No session request to check. Tap Start spending session first.",
        approvalUrl: null,
        requestId: null,
        sessionId: null,
        errorCode: null,
      },
    keep,
  };
}
