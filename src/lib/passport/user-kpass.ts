import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { authSecret } from "../auth/secret";
import { seal, unseal } from "../auth/seal";
import { StaleWriteError, userStore, type PassportLink, type UserStore } from "../store/users";
import { makeKpassRunner, type KpassRunner } from "./kpass";
import {
  decodeKpassState,
  encodeKpassState,
  readKpassState,
  writeKpassState,
} from "./kpass-state";
import { mergeKpassState } from "./state-merge";

/**
 * Runs kpass as one Brih user, with only that user's Kite Passport login.
 *
 * Every call gets a brand-new private folder. The user's sealed login is
 * unsealed into it (with their user id as the AES-GCM associated data, so
 * nobody else's record can be opened as theirs), kpass runs with that folder
 * as HOME, and whatever kpass leaves there (new login, refreshed token,
 * session keys) is sealed back onto the same user's record. The folder is
 * deleted afterwards, so no login outlives the request on the server.
 */

export type KpassJob<T> = (
  runner: KpassRunner,
  link: PassportLink | null,
) => Promise<{
  result: T;
  /** Changes to the user's Passport link. null removes it (disconnect). */
  link?: Partial<PassportLink> | null;
}>;

export type UserKpassDeps = {
  store?: UserStore;
  secret?: string;
  /** Swapped for a fake in tests; given the private HOME folder. */
  makeRunner?: (home: string) => KpassRunner;
};

const locks = new Map<string, Promise<unknown>>();

/** One kpass job per user at a time on this instance (kpass rewrites its files). */
async function serialize<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(uid) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  locks.set(uid, run);
  try {
    return await run;
  } finally {
    if (locks.get(uid) === run) locks.delete(uid);
  }
}

export async function withUserKpass<T>(
  uid: string,
  job: KpassJob<T>,
  opts: { fresh?: boolean } & UserKpassDeps = {},
): Promise<T> {
  const store = opts.store ?? userStore();
  const secret = opts.secret ?? authSecret();
  const makeRunner = opts.makeRunner ?? makeKpassRunner;

  return serialize(uid, async () => {
    const row = await store.get(uid);
    if (!row) throw new Error("Account not found.");
    const link = row.user.passport;
    const home = mkdtempSync(path.join(tmpdir(), "brih-kpass-"));
    try {
      let before = "";
      if (!opts.fresh && link?.sealedState) {
        before = unseal(link.sealedState, secret, uid);
        writeKpassState(decodeKpassState(before), home);
      }

      const out = await job(makeRunner(home), link);

      const state = readKpassState(home);
      const after = Object.keys(state.files).length ? encodeKpassState(state) : "";
      if (after === before && out.link === undefined) return out.result;

      // Write back onto the same user's record; on a conflict, merge with what the other call saved.
      let toSave = after;
      for (let attempt = 0; ; attempt++) {
        const cur = attempt === 0 ? row : await store.get(uid);
        if (!cur) throw new Error("Account not found.");
        if (attempt > 0 && after && cur.user.passport?.sealedState && out.link !== null) {
          const theirs = unseal(cur.user.passport.sealedState, secret, uid);
          if (theirs !== before) {
            const empty = { v: 1 as const, files: {} };
            toSave = encodeKpassState(
              mergeKpassState(before ? decodeKpassState(before) : empty, state, decodeKpassState(theirs)),
            );
            console.log("[account] merged Passport login with a parallel save");
          }
        }
        const next =
          out.link === null
            ? null
            : {
                status: "pending" as const,
                kpassEmail: null,
                kpassUserId: null,
                agentId: null,
                approveUrl: null,
                action: null,
                expiresAt: null,
                ...(cur.user.passport ?? {}),
                ...(out.link ?? {}),
                sealedState: toSave ? seal(toSave, secret, uid) : null,
                updatedAt: new Date().toISOString(),
              };
        try {
          await store.put({ ...cur.user, passport: next }, cur.etag);
          break;
        } catch (err) {
          if (!(err instanceof StaleWriteError) || attempt > 3) throw err;
          console.error(`[account] save conflict for this user, retry ${attempt + 1}`);
        }
      }
      return out.result;
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}
