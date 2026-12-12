import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * One person's Kite Passport login, as files.
 *
 * kpass keeps its login as plain files in `.kite-passport/` (config.json for
 * the user, agent.json for the agent token and session, plus session keys).
 * Brih packs that folder into a bundle after every kpass call, stores it
 * encrypted on the user's own account, and unpacks it into a fresh folder
 * the next time that same user needs kpass. Nobody else's login is ever
 * unpacked for them.
 */

export type KpassStateBundle = {
  v: 1;
  /** Relative path inside `.kite-passport/` -> base64 file contents. */
  files: Record<string, string>;
};

const MAX_FILE = 64 * 1024;

export function encodeKpassState(bundle: KpassStateBundle): string {
  return Buffer.from(JSON.stringify(bundle)).toString("base64");
}

export function decodeKpassState(encoded: string): KpassStateBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded.trim(), "base64").toString("utf8"));
  } catch {
    throw new Error("Saved Kite Passport login is not valid: connect Passport again");
  }
  const bundle = parsed as Partial<KpassStateBundle> | null;
  if (!bundle || bundle.v !== 1 || !bundle.files || typeof bundle.files !== "object") {
    throw new Error("Saved Kite Passport login is not valid: connect Passport again");
  }
  for (const [rel, data] of Object.entries(bundle.files)) {
    if (typeof data !== "string" || !isSafeRelative(rel)) {
      throw new Error(`Saved Kite Passport login has an unsafe entry: ${JSON.stringify(rel)}`);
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

/** Reads `<home>/.kite-passport/` back into a bundle (empty when kpass wrote nothing). */
export function readKpassState(home: string): KpassStateBundle {
  const root = path.join(home, ".kite-passport");
  const files: Record<string, string> = {};
  if (!existsSync(root)) return { v: 1, files };
  (function walk(dir: string, prefix: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(abs, rel);
      else if (entry.isFile() && statSync(abs).size <= MAX_FILE) {
        files[rel] = readFileSync(abs).toString("base64");
      }
    }
  })(root, "");
  return { v: 1, files };
}
