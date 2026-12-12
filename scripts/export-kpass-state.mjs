#!/usr/bin/env node
// Packs your saved Kite Passport login (the .kite-passport folder) into one
// base64 string for the KPASS_STATE secret, so a host that can't run
// `kpass login` (Vercel) can use it.
//
//   node scripts/export-kpass-state.mjs [path/to/.kite-passport] > kpass-state.txt
//
// Treat the output like a password: it can spend up to your Passport
// session's budget. Store it as a Sensitive env var and delete the file.
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const MAX_FILE = 64 * 1024;
const candidates = process.argv[2]
  ? [path.resolve(process.argv[2])]
  : [path.join(process.cwd(), ".kite-passport"), path.join(homedir(), ".kite-passport")];
const root = candidates.find((p) => existsSync(p) && statSync(p).isDirectory());
if (!root) {
  console.error(`No .kite-passport folder found (looked in ${candidates.join(", ")}). Run \`kpass login\` first.`);
  process.exit(1);
}

const files = {};
(function walk(dir, prefix) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(abs, rel);
    else if (entry.isFile()) {
      const size = statSync(abs).size;
      if (size > MAX_FILE) {
        console.error(`skipped ${rel} (${size} bytes, too large for an env var)`);
        continue;
      }
      files[rel] = readFileSync(abs).toString("base64");
    }
  }
})(root, "");

if (!files["config.json"]) {
  console.error("warning: no config.json in that folder; is kpass logged in?");
}
const out = Buffer.from(JSON.stringify({ v: 1, files })).toString("base64");
console.error(`Packed ${Object.keys(files).length} file(s) from ${root}: ${Object.keys(files).join(", ")}`);
console.error(`KPASS_STATE is ${out.length} characters.`);
process.stdout.write(out + "\n");
