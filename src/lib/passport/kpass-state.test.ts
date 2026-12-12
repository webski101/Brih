import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decodeKpassState, encodeKpassState, readKpassState, writeKpassState } from "./kpass-state";

function encode(files: Record<string, string>) {
  const b64 = Object.fromEntries(
    Object.entries(files).map(([k, v]) => [k, Buffer.from(v).toString("base64")]),
  );
  return Buffer.from(JSON.stringify({ v: 1, files: b64 })).toString("base64");
}

test("round-trips a kpass login through <home>/.kite-passport", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kps-"));
  writeKpassState(
    decodeKpassState(encode({ "config.json": '{"jwt":"x"}', "keys/session_1.key": "k" })),
    dir,
  );
  assert.equal(readFileSync(path.join(dir, ".kite-passport/config.json"), "utf8"), '{"jwt":"x"}');
  const key = path.join(dir, ".kite-passport/keys/session_1.key");
  assert.equal(statSync(key).mode & 0o777, 0o600);
  const back = decodeKpassState(encodeKpassState(readKpassState(dir)));
  assert.deepEqual(Object.keys(back.files).sort(), ["config.json", "keys/session_1.key"]);
});

test("an empty home reads as an empty login", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kps-"));
  assert.deepEqual(readKpassState(dir), { v: 1, files: {} });
});

test("rejects paths that escape the folder", () => {
  for (const bad of ["../x", "/etc/passwd", "a/../../b", "a\\b", ""]) {
    assert.throws(() => decodeKpassState(encode({ [bad]: "x" })), /unsafe entry/);
  }
});

test("rejects garbage", () => {
  assert.throws(() => decodeKpassState("not base64 json"), /not valid/);
  assert.throws(
    () => decodeKpassState(Buffer.from('{"v":2,"files":{}}').toString("base64")),
    /not valid/,
  );
});
