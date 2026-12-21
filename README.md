# Brih

**Agent spend preflight.** Before an AI agent pays anyone, Brih returns **ALLOW**, **CAP**, or **DENY**.

Most agent wallets either over-trust the model or drown you in chat. Brih is a gate: intent in, verdict out.

## What it does

- You set a plain-English **policy** — daily cap, max ticket, tip limit, merchant allow/deny lists
- The agent submits a **payment intent** — payee, amount, reason
- Brih returns a **clearance** with reasons and policy checks
- Every attempt is stored as an auditable **receipt**

| Verdict | Meaning |
| --- | --- |
| **ALLOW** | Within policy and session limits — proceed |
| **CAP** | Shrink to a safe amount so spend can still go through |
| **DENY** | Block before money moves |

## How clearance works

1. **x402 price check** (live): Brih asks the merchant for its real x402 price before anything else. If the agent claimed $2 and the merchant wants $30, Brih clears $30.
2. **SERV Reasoning** reads the policy + intent and returns structured clearance (Prompt Guard + Shadow Agent when a key is set)
3. **Kite Passport session limits** (budget, max per tx, remaining) are read from the agent's real Passport session and enforced as hard rails
4. Tip over max and unknown/blocked merchants are hard-denied — the model cannot soft-cap around them
5. **Settlement through Kite Passport**: the verdict decides whether money moves

| Verdict | What Passport does |
| --- | --- |
| **ALLOW** | Pays the merchant over x402 from the agent's Passport session (`kpass session execute`) |
| **CAP** | x402 prices are fixed, so Brih pays only if the merchant's price fits under the cap, and blocks otherwise |
| **DENY** | Passport is never called |

Every receipt carries the settlement: Passport session id, amount paid, the activity id and the on-chain tx hash. Payments use an idempotency key, and an unknown outcome (Passport exit 7) is recorded as `pending` and never retried with a new key.

### When Kite refuses or can't finish a payment

Every user pays from their own Passport, so a refusal has to say, in plain words, what happened to *their* money. Brih reads Kite's exit code, `error_code` and `details.outcome` (`src/lib/passport/payment-outcome.ts`) and puts four things on the receipt:

| Field | Values | Meaning |
| --- | --- | --- |
| `funds` | `none` · `unknown` · `held` · `charged` | Where the payer's money stands |
| `retry` | `new_key` · `same_key` · `after_fix` · `never` | Whether Brih may send this payment again, and how |
| `nextStep` | text | What the payer can do now (fund the wallet, start a new session, pick a catalog merchant…) |
| `link` | https URL | Kite's own top-up or allowance page, when Kite gave one |

Examples: a merchant outside Kite's executable catalog (`payment_target_forbidden`) is `none` / `after_fix`; an unknown outcome is `unknown` / `same_key`; a merchant that failed after being paid (`merchant_failed_held`) is `held` / `never`. The desk remembers `same_key` and `never` outcomes per payment intent, so pressing **Check and pay** again resends with the same idempotency key, or refuses, and can never pay twice. A held payment gets a **Check result** button that asks Kite for the decision (`kpass session updates`, read-only). Results of earlier held payments that Kite attaches to a later reply (`payment_updates`) are shown on that receipt.

Without `SERV_API_KEY`, Brih uses a deterministic mock clearer so the product still runs end-to-end.

## Stack

- Next.js (App Router) + TypeScript + Tailwind + shadcn/ui
- [SERV Reasoning](https://console.openserv.ai) (`inference-api.openserv.ai`)
- [Kite Passport](https://docs.gokite.ai/passport) via the `kpass` CLI (live), or an in-memory demo session (mock)

## Run locally

```bash
npm install
cp .env.example .env.local   # optional SERV_API_KEY
npm run dev
```

Open [http://127.0.0.1:43141](http://127.0.0.1:43141).

## Environment

| Variable | Required | Description |
| --- | --- | --- |
| `SERV_API_KEY` | No | OpenServ console API key for live reasoning |
| `SERV_MODEL` | No | Defaults to `gpt-5.4-mini` |
| `AUTH_SECRET` | On Vercel | 32+ random characters. Signs login cookies and encrypts each user's saved Passport login |
| `BLOB_READ_WRITE_TOKEN` | On Vercel | Set by connecting a **private** Vercel Blob store; holds accounts. Locally, accounts go in `.data/` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | No | Turns on "Continue with Google" (OAuth client, redirect URI `https://<site>/api/auth/google/callback`) |
| `KITE_PASSPORT_MODE` | No | Real Kite Passport by default. `mock` only for local testing (pretend session, no money moves) |
| `KITE_AGENT_ID` | No | Agent id shown on receipts |
| `KPASS_BIN` | No | Live: path to `kpass` if not on `PATH` |
| `KITE_PASSPORT_BASE_URL` | No | Live: Passport backend override (passed as `--base-url`) |
| `KPASS_BUNDLE` | No | Set `1` to bundle kpass into the build even when not in live mode |
| `KITE_SESSION_BUDGET_USDC` | No | Mock: demo budget (default `150`) |
| `KITE_MAX_PER_TX_USDC` | No | Mock: demo max per tx (default `40`) |

### Accounts

The home page is public; `/app` and `/bench` (and every API route) need an account. Sign up with an email and password, or with Google when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set (accounts are keyed by email, so both ways reach the same account; if a password account was made for an email nobody verified, the first Google sign-in for that email removes its password, Passport link and sessions). Passwords are hashed with scrypt, and the login is a signed, httpOnly cookie. Each account gets its own demo Passport session in mock mode, and its own real Kite Passport in live mode.

### Live Kite Passport: every user connects their own

By default, each signed-in user connects **their own** Kite Passport from the app ("Your Kite Passport" → Connect). Brih uses kpass's sign-in for machines with no browser:

1. Brih runs `kpass login` for that user and shows them Kite's approval link.
2. They sign in on Kite's page with their own Kite account (Brih never sees their Kite password or passkey). Kite shows a pairing code.
3. They paste the code into Brih, which runs `kpass login pair --code …` and `kpass agent:register --type brih`.

kpass saves the login as files. After every kpass call Brih packs that user's files, encrypts them (AES-256-GCM, key from `AUTH_SECRET`, bound to the user's id) and stores them on that user's account only. Every kpass call runs in a fresh private folder holding only that user's login, which is deleted afterwards. A user with no connected Passport gets a "missing" session, so every payment they try is denied: nobody can spend from another person's Passport. Spending sessions are still approved by each user with their passkey ("Policy → Passport session").

On Vercel, `npm run build` bundles kpass unless `KITE_PASSPORT_MODE=mock` (`scripts/fetch-kpass.sh`). Locally, install it with `curl -fsSL https://cli.gokite.ai/install.sh | bash` or point `KPASS_BIN` at it.

### Policy → Passport session

Your plain-English policy also becomes the Passport session that enforces it, so both layers agree:

| Brih policy | Kite Passport session |
| --- | --- |
| Max ticket | `max_amount_per_tx` |
| Daily cap | `max_total_amount`, valid for 24 hours |
| Notes, merchants, tip cap | `task.summary` the owner reads on the passkey page |

On the desk, **Policy → Passport session** previews the request (nothing is sent), **Send for passkey approval** creates it and shows the approval link, and **Check approval** picks up the new session. When the live session drifts from the policy, Brih says which way: *looser* means Passport alone wouldn't stop a payment the policy forbids, and *stricter* means Passport will refuse payments Brih clears.

## API

- `GET /api/passport` — current Passport session (live or demo)
- `POST /api/passport` — reset demo spend (mock only)
- `POST /api/passport/session` — `{ policy, send }` → Passport session request from the policy (preview, or passkey approval link)
- `GET /api/passport/session?requestId=req_…` — has the owner approved it yet
- `POST /api/clear` — policy + intent → clearance receipt. With `commitSpend: true` the verdict is settled through Passport; pass `idempotencyKey` to make retries safe.
- `GET /api/passport/payment?paymentId=…` — result of one of your own held or pending Passport payments (never pays)

## Tests

```bash
npm test
```

Covers the Passport session mapping, x402 price parsing and URL safety, the ALLOW / CAP / DENY settlement paths, and policy → Passport delegation and drift, all against a fake `kpass`.

## Try it (30 seconds)

1. Leave the default policy (allowlist on, max ticket `$40`, daily `$150`)
2. Ask Brih for **$25 → amazon** → **ALLOW**
3. Ask Brih for **$12 tip** → **DENY** (over max tip)
4. Ask Brih for **$18 → shadow-shop** → **DENY** (unknown merchant)
5. Ask Brih for **$80 → openai** → **CAP** against ticket / Passport limits

## License

MIT


## Graph Sharding (Expansion Round)

Brih can run its main operations as three OpenServ graphs: policy compiler, clearance, and receipt audit. Until the `gr_…` ids are set (`BRIH_GRAPH_POLICY`, `BRIH_GRAPH_CLEARANCE`, `BRIH_GRAPH_AUDIT`), the app uses a deterministic fallback that follows the same script / Jev / agent split and shows the path on every receipt.

- Desk: compile a policy from English, clear a payment, then audit a clean delivery or an overpay.
- Bench: [ /bench ](/bench) runs eight fixtures and reports agreement, short-circuit rate, cost, and latency.
