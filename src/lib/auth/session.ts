import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { authSecret } from "./secret";
import { SESSION_COOKIE, verifySessionToken, type SessionClaims } from "./token";
import { userStore, type Stored } from "../store/users";

/** The signed-in user's cookie claims, or null. */
export async function sessionClaims(): Promise<SessionClaims | null> {
  const jar = await cookies();
  return verifySessionToken(jar.get(SESSION_COOKIE)?.value, authSecret());
}

/** The signed-in user's account record, or null when logged out (or the account is gone). */
export async function currentUser(): Promise<Stored | null> {
  const claims = await sessionClaims();
  if (!claims) return null;
  const row = await userStore().get(claims.uid);
  if (!row || row.user.email !== claims.email) return null;
  return (row.user.sessionVersion ?? 0) === (claims.sv ?? 0) ? row : null;
}

/** For route handlers: the user, or a 401 response to return as-is. */
export async function requireApiUser(): Promise<Stored | NextResponse> {
  try {
    const row = await currentUser();
    if (row) return row;
    return NextResponse.json({ error: "Log in to use Brih." }, { status: 401 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not check your login." },
      { status: 503 },
    );
  }
}
