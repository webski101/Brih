import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeKpassState } from "./state-merge";

const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64");
const json = (s: string) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));

test("keeps files each parallel save added", () => {
  const base = { v: 1 as const, files: { "config.json": b64({ user: "u" }) } };
  const ours = { v: 1 as const, files: { ...base.files, "sessions/a.key": b64("A") } };
  const theirs = { v: 1 as const, files: { ...base.files, "sessions/b.key": b64("B") } };
  const m = mergeKpassState(base, ours, theirs);
  assert.deepEqual(Object.keys(m.files).sort(), ["config.json", "sessions/a.key", "sessions/b.key"]);
});

test("merges JSON keys both sides added to the same file", () => {
  const base = { v: 1 as const, files: { "agent.json": b64({ token: "t", sessions: { s0: 1 } }) } };
  const ours = { v: 1 as const, files: { "agent.json": b64({ token: "t", sessions: { s0: 1, s1: "k1" }, current: "s1" }) } };
  const theirs = { v: 1 as const, files: { "agent.json": b64({ token: "t", sessions: { s0: 1, s2: "k2" }, current: "s2" }) } };
  const m = json(mergeKpassState(base, ours, theirs).files["agent.json"]);
  assert.deepEqual(m.sessions, { s0: 1, s1: "k1", s2: "k2" });
  assert.equal(m.current, "s1", "ours wins a true clash");
});
