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

1. **SERV Reasoning** reads the policy + intent and returns structured clearance (Prompt Guard + Shadow Agent when a key is set)
2. **Passport session limits** (budget, max per tx, remaining) are enforced as hard rails
3. Tip over max and unknown/blocked merchants are hard-denied — the model cannot soft-cap around them

Without `SERV_API_KEY`, Brih uses a deterministic mock clearer so the product still runs end-to-end.

## Stack

- Next.js (App Router) + TypeScript + Tailwind + shadcn/ui
- [SERV Reasoning](https://console.openserv.ai) (`inference-api.openserv.ai`)
- Passport session model (mock by default; live wallet/Passport can replace the same shape later)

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
| `KITE_SESSION_BUDGET_USDC` | No | Demo Passport budget (default `150`) |
| `KITE_MAX_PER_TX_USDC` | No | Demo Passport max per tx (default `40`) |
| `KITE_AGENT_ID` | No | Demo agent id |
| `KITE_PASSPORT_MODE` | No | `mock` (default) |

## API

- `GET /api/passport` — current Passport session
- `POST /api/passport` — reset demo spend
- `POST /api/clear` — policy + intent → clearance receipt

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
