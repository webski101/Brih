import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Loads a saved Kite Passport login into a writable folder on a host where
 * nobody can run `kpass login` (for example a Vercel function).
 *
 * kpass keeps its login as plain files in `.kite-passport/` (config.json for
 * the user, agent.json for the agent token and session, plus session keys).
 * `scripts/export-kpass-state.mjs` packs that folder into one base64 string,
 * stored as the `KPASS_STATE` secret. Here it is unpacked under /tmp, and
 * kpass is run with that folder as both HOME and working directory, so a
 * global or a project install finds it.
 */

export type KpassStateBundle = {
  v: 1;
  /** Relative path inside `.kite-passport/` -> base64 file contents. */
  files: Record<string, string>;
};

export function decodeKpassState(encoded: string): KpassStateBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded.trim(), "base64").toString("utf8"));
  } catch {
    throw new Error("KPASS_STATE is not valid: re-run scripts/export-kpass-state.mjs");
  }
  const bundle = parsed as Partial<KpassStateBundle> | null;
  if (!bundle || bundle.v !== 1 || !bundle.files || typeof bundle.files !== "object") {
    throw new Error("KPASS_STATE is not valid: re-run scripts/export-kpass-state.mjs");
  }
  for (const [rel, data] of Object.entries(bundle.files)) {
    if (typeof data !== "string" || !isSafeRelative(rel)) {
      throw new Error(`KPASS_STATE has an unsafe entry: ${JSON.stringify(rel)}`);
    }
  }
  return bundle as KpassStateBundle;
}

function isSafeRelative(rel: string) {
  if (!rel || rel.includes("\0") || path.isAbsolute(rel) || rel.includes("\\")) return false;
  return rel.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** Writes the bundle to `<home>/.kite-passport/`, owner-only. */
export function writeKpassState(bundle: KpassStateBundle, home: string) {
  const root = path.join(home, ".kite-passport");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const [rel, data] of Object.entries(bundle.files)) {
    const target = path.join(root, ...rel.split("/"));
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, Buffer.from(data, "base64"), { mode: 0o600 });
    chmodSync(target, 0o600);
  }
}

let prepared: { key: string; home: string } | null = null;

/**
 * Returns the folder kpass should use as HOME and working directory, or null
 * when no KPASS_STATE is set (kpass then uses the host's own login).
 * Unpacks once per process; kpass may update the files afterwards (token
 * refresh), and those updates are kept until the instance is recycled.
 */
export function kpassHome(env: Record<string, string | undefined> = process.env): string | null {
  const encoded = env.KPASS_STATE?.trim();
  if (!encoded) return null;
  if (prepared && prepared.key === encoded) return prepared.home;
  const home = env.KPASS_STATE_DIR || path.join(tmpdir(), "brih-kpass-home");
  writeKpassState(decodeKpassState(encoded), home);
  prepared = { key: encoded, home };
  return home;
}
