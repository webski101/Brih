import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_POLICY, type PassportSession, type Policy } from "../types";
import { DAY_SECONDS, policyDrift, policyToDelegation } from "./delegation";
import type { KpassResult, KpassRunner } from "./kpass";
import { checkSessionRequest, requestSessionFromPolicy } from "./request";

const LIVE: PassportSession = {
  agentId: "agent_brih",
  mode: "live",
  sessionId: "session_live1",
  taskSummary: null,
  budgetUsdc: 150,
  spentUsdc: 0,
  remainingUsdc: 150,
  maxPerTxUsdc: 40,
  expiresAt: "2099-01-01T00:00:00Z",
  status: "active",
  error: null,
};

function recorder(result: KpassResult) {
  const calls: string[][] = [];
  const runner: KpassRunner = async (args) => {
    calls.push(args);
    return result;
  };
  return { runner, calls };
}

describe("policy -> Passport delegation", () => {
  it("maps max ticket to per-call, daily cap to total, for one day", () => {
    const d = policyToDelegation(DEFAULT_POLICY);
    assert.deepEqual(d.payment_policy, {
      max_amount_per_tx: "40.00",
      max_total_amount: "150.00",
      ttl_seconds: DAY_SECONDS,
    });
    assert.match(d.task.summary, /\$40\.00 per call, \$150\.00 per day, tips up to \$5\.00/);
    assert.match(d.task.summary, /amazon, uber, openai, kite-catalog/);
  });

  it("never lets one call exceed the whole day's budget", () => {
    const d = policyToDelegation({ ...DEFAULT_POLICY, maxTicketUsdc: 500, dailyCapUsdc: 100 });
    assert.equal(d.payment_policy.max_amount_per_tx, "100.00");
  });

  it("refuses a zero policy instead of asking for an unlimited session", () => {
    assert.throws(() => policyToDelegation({ ...DEFAULT_POLICY, dailyCapUsdc: 0 }));
  });

  it("strips control characters from owner-written notes", () => {
    const p: Policy = { ...DEFAULT_POLICY, allowedMerchants: "amazon\u0007,evil\u001b[2J" };
    assert.doesNotMatch(policyToDelegation(p).task.summary, /[\u0000-\u001f]/);
  });
});

describe("policy vs live Passport drift", () => {
  it("is aligned when Passport enforces exactly the policy", () => {
    assert.equal(policyDrift(DEFAULT_POLICY, LIVE).aligned, true);
  });

  it("flags a Passport session that is looser than the policy", () => {
    const d = policyDrift(DEFAULT_POLICY, { ...LIVE, maxPerTxUsdc: 100 });
    assert.equal(d.aligned, false);
    assert.equal(d.issues[0].severity, "looser");
    assert.equal(d.effectivePerCallUsdc, 40);
  });

  it("flags a Passport session that is stricter than the policy", () => {
    const d = policyDrift(DEFAULT_POLICY, { ...LIVE, maxPerTxUsdc: 10, budgetUsdc: 50 });
    assert.deepEqual(
      d.issues.map((i) => `${i.field}:${i.severity}`),
      ["per_call:stricter", "total:stricter"],
    );
    assert.equal(d.effectivePerCallUsdc, 10);
  });

  it("says nothing for the demo session", () => {
    assert.equal(policyDrift(DEFAULT_POLICY, { ...LIVE, mode: "mock", maxPerTxUsdc: 1 }).aligned, true);
  });
});

describe("requesting the session from Passport", () => {
  it("previews without sending, using the policy's delegation", async () => {
    const { runner, calls } = recorder({
      exitCode: 0,
      json: { preview: true, user_message: "Should I set it up?", status: "success" },
      stderr: "",
    });
    const r = await requestSessionFromPolicy(runner, DEFAULT_POLICY, { send: false });
    assert.equal(r.stage, "preview");
    const args = calls[0];
    assert.ok(args.includes("--preview"));
    assert.ok(!args.includes("--no-reuse"));
    const delegation = JSON.parse(args[args.indexOf("--delegation") + 1]);
    assert.equal(delegation.payment_policy.max_total_amount, "150.00");
  });

  it("sends for passkey approval and returns the link and request id", async () => {
    const { runner, calls } = recorder({
      exitCode: 0,
      json: {
        status: "human_action_required",
        request_id: "req_abc123",
        approval_url: "https://agentpassport.ai/agent-session/approve?token=t",
        user_message: "Approve with your passkey.",
      },
      stderr: "",
    });
    const r = await requestSessionFromPolicy(runner, DEFAULT_POLICY, { send: true });
    assert.equal(r.stage, "approval_required");
    assert.equal(r.requestId, "req_abc123");
    assert.match(r.approvalUrl ?? "", /^https:\/\/agentpassport\.ai\//);
    assert.ok(calls[0].includes("--separate") && calls[0].includes("--no-reuse"));
  });

  it("reports approval once Passport has a session id", async () => {
    const { runner, calls } = recorder({
      exitCode: 0,
      json: { request_id: "req_abc123", session_id: "session_new", status: "success" },
      stderr: "",
    });
    const r = await checkSessionRequest(runner, "req_abc123");
    assert.equal(r.stage, "approved");
    assert.equal(r.sessionId, "session_new");
    assert.ok(!calls[0].includes("--wait"));
  });

  it("rejects a malformed request id without calling kpass", async () => {
    const { runner, calls } = recorder({ exitCode: 0, json: {}, stderr: "" });
    const r = await checkSessionRequest(runner, "req_1; rm -rf /");
    assert.equal(r.stage, "error");
    assert.equal(calls.length, 0);
  });

  it("surfaces a rejected approval", async () => {
    const { runner } = recorder({
      exitCode: 3,
      json: { error: "Session request rejected" },
      stderr: "",
    });
    const r = await checkSessionRequest(runner, "req_abc123");
    assert.equal(r.stage, "rejected");
  });
});

it("accepts Kite's agent_session_req_ ids and rejects junk", async () => {
  const { isRequestId } = await import("./request");
  assert.equal(isRequestId("req_abc123"), true);
  assert.equal(isRequestId("agent_session_req_01a2685e-44c3-7421-8c13-b887ff805301"), true);
  assert.equal(isRequestId("../etc/passwd"), false);
  assert.equal(isRequestId("--wait"), false);
  assert.equal(isRequestId(""), false);
});
