import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Ask the merchant what it really charges before Passport pays.
 *
 * The agent's intent says "$2 to weather.example". The merchant's x402 challenge
 * is the source of truth. If the two disagree, Brih clears the merchant's price,
 * not the agent's claim, so an inflated or swapped price can't slip through.
 */

export type MerchantPrice = {
  priceUsdc: number;
  asset: string | null;
  network: string | null;
  payTo: string | null;
  scheme: string | null;
};

export type PreflightResult =
  | { ok: true; status: 402; price: MerchantPrice }
  | { ok: false; status: number | null; reason: string };

type Accept = {
  scheme?: string;
  network?: string;
  asset?: string;
  payTo?: string;
  amount?: string | number;
  maxAmountRequired?: string | number;
  price?: string | number;
  extra?: { name?: string; decimals?: number };
};

/** Private, loopback, link-local and metadata ranges a merchant URL may never point at. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === "::1" || v === "::") return true;
    if (v.startsWith("fe80") || v.startsWith("fc") || v.startsWith("fd")) return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateAddress(mapped[1]) : false;
  }
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

/** Reject anything but a public https URL before Brih (or Passport) touches it. */
export async function assertPublicHttps(
  raw: string,
  resolve: (host: string) => Promise<string[]> = async (h) =>
    (await lookup(h, { all: true })).map((r) => r.address),
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Payment URL is not a valid URL.");
  }
  if (url.protocol !== "https:") throw new Error("Payment URL must use https.");
  if (url.username || url.password) throw new Error("Payment URL must not carry credentials.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw new Error("Payment URL points at a private host.");
  }
  const addrs = isIP(host) ? [host] : await resolve(host);
  if (addrs.length === 0 || addrs.some(isPrivateAddress)) {
    throw new Error("Payment URL resolves to a private address.");
  }
  return url;
}

/** Turn one x402 `accepts` entry into a USD price. Atomic integer amounts use the token's decimals (USDC = 6). */
export function priceFromAccept(a: Accept): number | null {
  const raw = a.amount ?? a.maxAmountRequired ?? a.price;
  if (raw === undefined || raw === null || raw === "") return null;
  const text = String(raw).replace(/^\$/, "").trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  if (text.includes(".")) return Number(text);
  // x402 amounts are atomic units unless written as a decimal.
  const decimals = typeof a.extra?.decimals === "number" ? a.extra.decimals : 6;
  return Number(text) / 10 ** decimals;
}

function decodeHeader(value: string | null): { accepts?: Accept[] } | null {
  if (!value) return null;
  try {
    return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
  } catch {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
}

/**
 * Parse a 402 challenge (x402 v2 `PAYMENT-REQUIRED` header, or a v1 JSON body).
 * When the merchant offers several options, Brih assumes the cheapest USDC one,
 * which is what Passport settles in.
 */
export function parseChallenge(
  headerValue: string | null,
  body: unknown,
): MerchantPrice | null {
  const fromHeader = decodeHeader(headerValue);
  const b = (body ?? {}) as { accepts?: Accept[]; payment?: { accepts?: Accept[] } };
  const accepts: Accept[] =
    fromHeader?.accepts ?? b.accepts ?? b.payment?.accepts ?? [];
  const priced = accepts
    .map((a) => ({ a, price: priceFromAccept(a) }))
    .filter((p): p is { a: Accept; price: number } => p.price !== null && p.price >= 0);
  if (priced.length === 0) return null;
  const usdc = priced.filter((p) =>
    /usdc|usd coin/i.test(`${p.a.asset ?? ""} ${p.a.extra?.name ?? ""}`),
  );
  const pool = usdc.length ? usdc : priced;
  const best = pool.sort((x, y) => x.price - y.price)[0];
  return {
    priceUsdc: Math.round(best.price * 1e6) / 1e6,
    asset: best.a.extra?.name ?? best.a.asset ?? null,
    network: best.a.network ?? null,
    payTo: best.a.payTo ?? null,
    scheme: best.a.scheme ?? null,
  };
}

/** Fetch the merchant once, unpaid, and read its x402 price. Redirects are refused, as Passport refuses them. */
export async function preflightX402(
  rawUrl: string,
  method: string = "GET",
  deps: { fetch?: typeof fetch; resolve?: (host: string) => Promise<string[]> } = {},
): Promise<PreflightResult> {
  let url: URL;
  try {
    url = await assertPublicHttps(rawUrl, deps.resolve);
  } catch (err) {
    return { ok: false, status: null, reason: (err as Error).message };
  }
  const doFetch = deps.fetch ?? fetch;
  try {
    const res = await doFetch(url, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { accept: "application/json" },
    });
    if (res.status !== 402) {
      return {
        ok: false,
        status: res.status,
        reason: `Merchant answered ${res.status}, not an x402 payment challenge.`,
      };
    }
    const body = await res.json().catch(() => null);
    const price = parseChallenge(
      res.headers.get("payment-required") ?? res.headers.get("x-payment-required"),
      body,
    );
    if (!price) {
      return { ok: false, status: 402, reason: "Could not read a price from the merchant's 402 challenge." };
    }
    return { ok: true, status: 402, price };
  } catch (err) {
    return {
      ok: false,
      status: null,
      reason: err instanceof Error ? `Merchant preflight failed: ${err.message}` : "Merchant preflight failed.",
    };
  }
}
