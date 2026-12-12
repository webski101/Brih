"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { decoyHash, hashPassword, verifyPassword } from "@/lib/auth/password";
import { authSecret, emailId, normalizeEmail } from "@/lib/auth/secret";
import { createSessionToken, SESSION_COOKIE, SESSION_TTL_SECONDS } from "@/lib/auth/token";
import { userStore, UserExistsError } from "@/lib/store/users";

export type AuthFormState = { error?: string; email?: string } | undefined;

const SignupSchema = z.object({
  email: z.email({ error: "Enter a valid email." }).max(254),
  password: z
    .string()
    .min(8, { error: "Use at least 8 characters for your password." })
    .max(200, { error: "That password is too long." }),
});

const LoginSchema = z.object({
  email: z.string().max(254),
  password: z.string().max(200),
});

async function startSession(uid: string, email: string) {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, createSessionToken({ uid, email }, authSecret()), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

/** Only same-site paths, so a crafted ?next= can't bounce users to another site. */
function safeNext(next: FormDataEntryValue | null) {
  const n = typeof next === "string" ? next : "";
  return n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/app";
}

export async function signup(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const parsed = SignupSchema.safeParse({
    email: String(form.get("email") ?? "").trim(),
    password: String(form.get("password") ?? ""),
  });
  const typedEmail = String(form.get("email") ?? "");
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check the form.", email: typedEmail };
  }
  const email = normalizeEmail(parsed.data.email);
  const id = emailId(email);
  try {
    await userStore().create({
      v: 1,
      id,
      email,
      passwordHash: await hashPassword(parsed.data.password),
      createdAt: new Date().toISOString(),
      passport: null,
    });
  } catch (err) {
    if (err instanceof UserExistsError) {
      return { error: "That email already has an account. Log in instead.", email: typedEmail };
    }
    return { error: err instanceof Error ? err.message : "Sign up failed.", email: typedEmail };
  }
  await startSession(id, email);
  redirect(safeNext(form.get("next")));
}

export async function login(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const parsed = LoginSchema.safeParse({
    email: String(form.get("email") ?? ""),
    password: String(form.get("password") ?? ""),
  });
  const typedEmail = String(form.get("email") ?? "");
  const wrong = { error: "Wrong email or password.", email: typedEmail };
  if (!parsed.success || !parsed.data.email.trim()) return wrong;
  const email = normalizeEmail(parsed.data.email);
  let row;
  try {
    row = await userStore().get(emailId(email));
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Log in failed.", email: typedEmail };
  }
  const ok = row
    ? await verifyPassword(parsed.data.password, row.user.passwordHash)
    : (await verifyPassword(parsed.data.password, await decoyHash()), false);
  if (!row || !ok) return wrong;
  await startSession(row.user.id, row.user.email);
  redirect(safeNext(form.get("next")));
}

export async function logout() {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
  redirect("/");
}
