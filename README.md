# Brih

Agent spend preflight for **OpenServ Hackathon 02** (Kite track).

Before an AI agent pays anyone, **Brih** returns **ALLOW / CAP / DENY**.

- **SERV Reasoning** reads your policy and returns a structured clearance
- **Kite Passport** session limits (budget, max per tx) are enforced as hard rails
- Every attempt writes an auditable receipt

## Live idea

Most agent wallets either over-trust the model or drown you in chat. Brih is a gate: intent in, verdict out.

## Stack

- Next.js (App Router) + TypeScript + Tailwind + shadcn/ui
- SERV Reasoning API (`inference-api.openserv.ai`) with Prompt Guard + Shadow Agent
- Kite Passport model (mock session now; MCP/OAuth-ready shape)

## Run locally

```bash
npm install
cp .env.example .env.local   # optional SERV_API_KEY
npm run dev
```

Open [http://127.0.0.1:43141](http://127.0.0.1:43141).

Without `SERV_API_KEY`, Brih uses a deterministic mock clearer so the demo still works.

## Environment

| Variable | Required | Description |
| --- | --- | --- |
| `SERV_API_KEY` | No | OpenServ console API key |
| `SERV_MODEL` | No | Defaults to `gpt-5.4-mini` |
| `KITE_SESSION_BUDGET_USDC` | No | Demo Passport budget (default 150) |
| `KITE_MAX_PER_TX_USDC` | No | Demo Passport max ticket (default 40) |
| `KITE_AGENT_ID` | No | Demo agent id |
| `KITE_PASSPORT_MODE` | No | `mock` (default) |

## API

- `GET /api/passport` — current Passport session
- `POST /api/passport` — reset demo spend
- `POST /api/clear` — policy + intent → clearance receipt

## Demo path (30 seconds)

1. Leave default policy (allowlist on, max ticket $40, daily $150)
2. Ask Brih for **$25 → amazon** → expect **ALLOW**
3. Ask Brih for **$12 tip** → expect **DENY** (over max tip)
4. Ask Brih for **$18 → shadow-shop** → expect **DENY** (unknown merchant)
5. Ask Brih for **$80 → openai** → expect **CAP** or **DENY** against ticket/Passport

## License

MIT
