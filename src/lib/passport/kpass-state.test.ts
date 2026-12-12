import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decodeKpassState, kpassHome } from "./kpass-state";

function encode(files: Record<string, string>) {
  const b64 = Object.fromEntries(
    Object.entries(files).map(([k, v]) => [k, Buffer.from(v).toString("base64")]),
  );
  return Buffer.from(JSON.stringify({ v: 1, files: b64 })).toString("base64");
}

test("unpacks a saved kpass login into <home>/.kite-passport", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kps-"));
  const home = kpassHome({
    KPASS_STATE: encode({ "config.json": '{"jwt":"x"}', "keys/session_1.key": "k" }),
    KPASS_STATE_DIR: dir,
  });
  assert.equal(home, dir);
  assert.equal(readFileSync(path.join(dir, ".kite-passport/config.json"), "utf8"), '{"jwt":"x"}');
  const key = path.join(dir, ".kite-passport/keys/session_1.key");
  assert.equal(readFileSync(key, "utf8"), "k");
  assert.equal(statSync(key).mode & 0o777, 0o600);
});

test("no KPASS_STATE means the host's own login", () => {
  assert.equal(kpassHome({}), null);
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
