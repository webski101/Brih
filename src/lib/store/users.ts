import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BlobPreconditionFailedError, get, put } from "@vercel/blob";

/**
 * Brih accounts. One record per user, keyed by a hash of their email.
 * Each record carries that user's own Kite Passport connection: their kpass
 * login, sealed with AUTH_SECRET and bound to their user id.
 *
 * Storage: a private Vercel Blob store on Vercel (BLOB_READ_WRITE_TOKEN),
 * or JSON files in .data/ for local development.
 */

export type PassportLink = {
  /** Sealed (AES-GCM) kpass login bundle, see lib/auth/seal.ts. */
  sealedState: string | null;
  status: "pending" | "connected";
  kpassEmail: string | null;
  kpassUserId: string | null;
  agentId: string | null;
  approveUrl: string | null;
  /** "enter_pairing_code" when the user must type the code shown on the approval page. */
  action: string | null;
  expiresAt: string | null;
  /** Session approval requests Brih sent to Kite, newest first, so an approval is found even after a reload. */
  pendingSessionRequests?: string[];
  updatedAt: string;
};

export type UserRecord = {
  v: 1;
  id: string;
  email: string;
  /** Empty for accounts that only sign in with Google. */
  passwordHash: string;
  createdAt: string;
  passport: PassportLink | null;
  /** True once Google (or another provider) has confirmed the email belongs to this person. */
  emailVerified?: boolean;
  /** "google" when the account has signed in with Google. */
  google?: { sub: string } | null;
  /** Bumped to sign out every existing session for this account. */
  sessionVersion?: number;
};

export type Stored = { user: UserRecord; etag: string };

export class UserExistsError extends Error {
  constructor() {
    super("An account with that email already exists.");
  }
}

export class StaleWriteError extends Error {
  constructor() {
    super("The account changed while saving. Try again.");
  }
}

export interface UserStore {
  get(id: string): Promise<Stored | null>;
  /** Creates the record; throws UserExistsError if the id is taken. */
  create(user: UserRecord): Promise<Stored>;
  /** Overwrites the record. With an etag, throws StaleWriteError if someone wrote since. */
  put(user: UserRecord, etag?: string): Promise<Stored>;
}

const ID_RE = /^[a-f0-9]{24}$/;
function checkId(id: string) {
  if (!ID_RE.test(id)) throw new Error("Bad user id");
}

export class MemoryUserStore implements UserStore {
  private rows = new Map<string, Stored>();
  async get(id: string) {
    const row = this.rows.get(id);
    return row ? structuredClone(row) : null;
  }
  async create(user: UserRecord) {
    if (this.rows.has(user.id)) throw new UserExistsError();
    return this.put(user);
  }
  async put(user: UserRecord, etag?: string) {
    const cur = this.rows.get(user.id);
    if (etag && cur && cur.etag !== etag) throw new StaleWriteError();
    const row = { user: structuredClone(user), etag: randomUUID() };
    this.rows.set(user.id, row);
    return structuredClone(row);
  }
}

export class FileUserStore implements UserStore {
  constructor(private dir: string) {}
  private file(id: string) {
    checkId(id);
    return path.join(this.dir, `${id}.json`);
  }
  async get(id: string) {
    const f = this.file(id);
    if (!existsSync(f)) return null;
    return JSON.parse(readFileSync(f, "utf8")) as Stored;
  }
  async create(user: UserRecord) {
    if (existsSync(this.file(user.id))) throw new UserExistsError();
    return this.put(user);
  }
  async put(user: UserRecord, etag?: string) {
    const f = this.file(user.id);
    if (etag) {
      const cur = await this.get(user.id);
      if (cur && cur.etag !== etag) throw new StaleWriteError();
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const row: Stored = { user, etag: randomUUID() };
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(row), { mode: 0o600 });
    renameSync(tmp, f);
    return row;
  }
}

export class BlobUserStore implements UserStore {
  private path(id: string) {
    checkId(id);
    return `users/${id}.json`;
  }
  async get(id: string) {
    const res = await get(this.path(id), { access: "private", useCache: false });
    if (!res || res.statusCode !== 200) return null;
    const user = (await new Response(res.stream).json()) as UserRecord;
    return { user, etag: res.blob.etag };
  }
  async create(user: UserRecord) {
    if (await this.get(user.id)) throw new UserExistsError();
    return this.put(user);
  }
  private write(user: UserRecord, ifMatch?: string) {
    return put(this.path(user.id), JSON.stringify(user), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      cacheControlMaxAge: 60,
      ...(ifMatch ? { ifMatch } : {}),
    });
  }

  async put(user: UserRecord, etag?: string) {
    try {
      const out = await this.write(user, etag);
      return { user, etag: out.etag };
    } catch (err) {
      if (!(err instanceof BlobPreconditionFailedError) || !etag) throw err;
      // The ETag that a read returns is not always written the way the write
      // check expects (quotes, W/ prefix). Re-read: if the record is still the
      // one we read, nobody else wrote it, so save without the check.
      const cur = await this.get(user.id);
      if (cur && sameEtag(cur.etag, etag)) {
        const out = await this.write(user);
        return { user, etag: out.etag };
      }
      throw new StaleWriteError();
    }
  }
}

/** Compares ETags ignoring quotes and a weak "W/" prefix. */
export function sameEtag(a: string, b: string) {
  const norm = (e: string) => e.trim().replace(/^W\//, "").replace(/^"|"$/g, "");
  return norm(a) === norm(b);
}

let store: UserStore | null = null;

export function userStore(env: Record<string, string | undefined> = process.env): UserStore {
  if (store) return store;
  if (env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID) {
    store = new BlobUserStore();
  } else if (env.VERCEL) {
    throw new Error(
      "Account storage is not set up: connect a private Vercel Blob store to this project (BLOB_READ_WRITE_TOKEN).",
    );
  } else {
    store = new FileUserStore(path.join(/* turbopackIgnore: true */ process.cwd(), ".data", "users"));
  }
  return store;
}

/** For tests. */
export function setUserStore(s: UserStore | null) {
  store = s;
}
