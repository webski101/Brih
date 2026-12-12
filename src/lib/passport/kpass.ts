import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Thin, typed wrapper around the Kite Passport CLI (`kpass`).
 *
 * Passport has no HTTP SDK or MCP surface: the CLI is the supported access path
 * (see docs.gokite.ai/reference/kpass-cli). Every command is run with
 * `--output json`, without a shell, so policy text and URLs can never be
 * interpreted as shell syntax.
 */

/** kpass exit codes, from the Passport skills reference. */
export const KPASS_EXIT = {
  ok: 0,
  network: 1,
  usage: 2,
  auth: 3,
  notFound: 4,
  rateLimited: 5,
  policy: 6,
  conflict: 7,
  protocol: 8,
} as const;

export type KpassResult = {
  exitCode: number;
  /** Parsed JSON envelope, or null if stdout was not JSON. */
  json: Record<string, unknown> | null;
  stderr: string;
};

/** Anything that can run kpass. Swapped for a fake in tests. */
export type KpassRunner = (
  args: string[],
  opts?: { timeoutMs?: number },
) => Promise<KpassResult>;

export class KpassError extends Error {
  readonly exitCode: number;
  readonly errorCode: string | null;
  readonly hint: string | null;
  readonly userMessage: string | null;
  readonly envelope: Record<string, unknown> | null;

  constructor(result: KpassResult, command: string) {
    const env = result.json;
    const errorCode = str(env?.error_code);
    const message =
      str(env?.user_message) ??
      str(env?.error) ??
      (result.stderr.trim() || `kpass ${command} exited ${result.exitCode}`);
    super(message);
    this.name = "KpassError";
    this.exitCode = result.exitCode;
    this.errorCode = errorCode;
    this.hint = str(env?.hint);
    this.userMessage = str(env?.user_message);
    this.envelope = env;
  }

  /** True when retrying could move money twice or blindly. */
  get outcomeUnknown() {
    return this.exitCode === KPASS_EXIT.conflict;
  }
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function parseJson(stdout: string): Record<string, unknown> | null {
  const text = stdout.trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    // Some builds print a spinner line before the JSON; take the last JSON object.
    const start = text.lastIndexOf("\n{");
    if (start >= 0) return parseJson(text.slice(start + 1));
    return null;
  }
}

/** Where `scripts/fetch-kpass.sh` puts kpass during a hosted (Vercel) build. */
export const BUNDLED_KPASS = path.join(".kpass-bundle", "bin", "kpass");

/** KPASS_BIN, else the kpass shipped with the build, else `kpass` on PATH. */
export function resolveKpassBin(env: Record<string, string | undefined> = process.env): string {
  if (env.KPASS_BIN) return env.KPASS_BIN;
  const bundled = path.join(/* turbopackIgnore: true */ process.cwd(), BUNDLED_KPASS);
  return existsSync(bundled) ? bundled : "kpass";
}

/**
 * A runner for one person's kpass login. `home` is a private folder holding
 * only that person's `.kite-passport/`; kpass runs with it as both HOME and
 * working directory, so it can never see another user's login.
 */
export function makeKpassRunner(home: string): KpassRunner {
  return (args, opts) => {
    const bin = resolveKpassBin();
    const baseUrl = process.env.KITE_PASSPORT_BASE_URL;
    const full = baseUrl ? [...args, "--base-url", baseUrl] : args;
    return new Promise((resolve) => {
      execFile(
        // A runtime binary, not a project file: keep it out of Next's file tracing.
        /* turbopackIgnore: true */ bin,
        full,
        {
          timeout: opts?.timeoutMs ?? 60_000,
          maxBuffer: 4 * 1024 * 1024,
          cwd: home,
          env: {
            ...process.env,
            HOME: home,
            // Never let kpass try to open a browser or upgrade itself from a server process.
            KPASS_NO_BROWSER: "1",
            KPASS_NO_UPDATE_CHECK: "1",
            KPASS_AUTO_UPGRADE: "0",
          },
        },
        (err, stdout, stderr) => {
          const code =
            err && typeof (err as NodeJS.ErrnoException).code === "number"
              ? ((err as unknown as { code: number }).code)
              : err
                ? KPASS_EXIT.network
                : 0;
          const missing =
            err && (err as NodeJS.ErrnoException).code === "ENOENT"
              ? `kpass CLI not found (looked for "${bin}"). Install it (curl -fsSL https://cli.gokite.ai/install.sh | bash), or make sure the build ran scripts/fetch-kpass.sh`
              : "";
          resolve({
            exitCode: code,
            json: parseJson(String(stdout ?? "")),
            stderr: missing || String(stderr ?? ""),
          });
        },
      );
    });
  };
}

/** Run a kpass command, always as JSON, and throw a KpassError on a non-zero exit. */
export async function kpass(
  runner: KpassRunner,
  args: string[],
  opts?: { timeoutMs?: number },
): Promise<Record<string, unknown>> {
  const withJson = args.includes("--output") ? args : [...args, "--output", "json"];
  const result = await runner(withJson, opts);
  const command = args.slice(0, 2).join(" ");
  // One line per kpass call in the server logs, so failures can be traced.
  // Only the command name, exit code and Kite's error text: never codes, tokens or output.
  const env = result.json;
  const line = `[kpass] ${command} exit=${result.exitCode}${
    result.exitCode !== 0
      ? ` error_code=${String(env?.error_code ?? "")} error=${JSON.stringify(
          String(env?.error ?? env?.user_message ?? result.stderr ?? "").slice(0, 300),
        )}`
      : ` status=${String(env?.status ?? "")} action=${String(env?.action ?? "")}`
  }`;
  if (result.exitCode !== 0) console.error(line);
  else console.log(line);
  if (result.exitCode !== 0) {
    throw new KpassError(result, command);
  }
  return result.json ?? {};
}
