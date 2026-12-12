import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { get, put } from "@vercel/blob";
import type { UserRecord } from "./users";

/** Site-wide settings that only the site owner can change. */
export type SiteSettings = {
  /** Wallet (Base, 0x…) that receives the built-in test merchant's payments. */
  testMerchantPayTo: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
};

const EMPTY: SiteSettings = { testMerchantPayTo: null, updatedAt: null, updatedBy: null };
const BLOB_PATH = "settings/site.json";

export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export interface SettingsStore {
  read(): Promise<SiteSettings>;
  write(s: SiteSettings): Promise<void>;
}

export class MemorySettingsStore implements SettingsStore {
  private s: SiteSettings = { ...EMPTY };
  async read() {
    return { ...this.s };
  }
  async write(s: SiteSettings) {
    this.s = { ...s };
  }
}

class FileSettingsStore implements SettingsStore {
  constructor(private file: string) {}
  async read() {
    if (!existsSync(this.file)) return { ...EMPTY };
    return { ...EMPTY, ...(JSON.parse(readFileSync(this.file, "utf8")) as Partial<SiteSettings>) };
  }
  async write(s: SiteSettings) {
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

class BlobSettingsStore implements SettingsStore {
  async read() {
    const res = await get(BLOB_PATH, { access: "private", useCache: false });
    if (!res || res.statusCode !== 200) return { ...EMPTY };
    return { ...EMPTY, ...((await new Response(res.stream).json()) as Partial<SiteSettings>) };
  }
  async write(s: SiteSettings) {
    await put(BLOB_PATH, JSON.stringify(s), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      cacheControlMaxAge: 60,
    });
  }
}

let store: SettingsStore | null = null;

export function settingsStore(env: Record<string, string | undefined> = process.env): SettingsStore {
  if (store) return store;
  if (env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID) store = new BlobSettingsStore();
  else store = new FileSettingsStore(path.join(/* turbopackIgnore: true */ process.cwd(), ".data", "settings.json"));
  return store;
}

/** For tests. */
export function setSettingsStore(s: SettingsStore | null) {
  store = s;
}

/** Emails allowed to change site settings, from BRIH_ADMIN_EMAILS (comma separated). */
export function adminEmails(env: Record<string, string | undefined> = process.env): string[] {
  return (env.BRIH_ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * The site owner. The email must be on BRIH_ADMIN_EMAILS and proven to belong
 * to this account (signed in with Google), so nobody can claim it by signing
 * up with that address and a password.
 */
export function isAdmin(user: UserRecord, env: Record<string, string | undefined> = process.env): boolean {
  return user.emailVerified === true && adminEmails(env).includes(user.email.trim().toLowerCase());
}

/** The test merchant's receiving wallet: the owner's setting, else the env var, else none. */
export async function testMerchantPayTo(env: Record<string, string | undefined> = process.env): Promise<string | null> {
  try {
    const s = await settingsStore(env).read();
    if (s.testMerchantPayTo && ADDRESS_RE.test(s.testMerchantPayTo)) return s.testMerchantPayTo;
  } catch {
    // Fall through to the env var if settings can't be read.
  }
  const fromEnv = env.BRIH_TEST_MERCHANT_PAYTO?.trim();
  return fromEnv && ADDRESS_RE.test(fromEnv) ? fromEnv : null;
}
