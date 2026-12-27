# Twiggy Genie

Order a meal with a budget, a delivery time, and dietary constraints. Try **“Something spicy under ₹300 in 30 minutes, vegetarian, no peanuts.”** Genie shows a cart with prices and a delivery estimate, then waits for approval. All orders and deliveries are simulated.

[Architecture](ARCHITECTURE.md) · [External MCP proof](docs/mcp-proof.md) · [40-case report](reports/final/summary.md) · [Extended 200-case report](reports/extended/summary.md) · [Redacted traces](reports/final/cases.jsonl) · [Safety tests](tests/mcp.test.ts)

### Hackathon demo

**Current AWS demo cutoff is 1 February 2027, 21:01 IST** (covering the competition's 31 January 2027 availability requirement). Check [`/health`](https://twiggy-13-203-66-143.sslip.io/health) for the exact deployed commit SHA. Use synthetic profiles. After the cutoff the instance powers off and the IP can be reassigned.

- [Genie web app](https://twiggy-13-203-66-143.sslip.io) and [deployment health](https://twiggy-13-203-66-143.sslip.io/health)
- Streamable HTTP endpoint `https://twiggy-13-203-66-143.sslip.io/mcp`
- Get a fresh bearer token with the command below. Supply the returned token as `Authorization: Bearer <token>` to your MCP client.

```sh
curl -fsS https://twiggy-13-203-66-143.sslip.io/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Try “I would fancy a plate of Medu Vada” on that profile. Genie first checks the catalogue. When a conversational phrase misses, Groq can propose a shorter literal phrase. Genie reapplies the same filters and shows choices, leaving the cart untouched. Select one, ask “make it two” and inspect the budget check before confirming.

### Groq setup

For the optional language fallback, copy `.env.example` to `.env` and fill these three settings locally. Never commit the key or expose it to the frontend.

```dotenv
GENIE_API_KEY=
GENIE_MODEL=openai/gpt-oss-20b
GENIE_BASE_URL=https://api.groq.com/openai/v1
```

Run `npm run build` followed by `node --env-file=.env --import tsx src/server.ts`. When `GENIE_API_KEY` is set, Genie routes natural-language turns **LLM-first** through a multi-model Groq fallback chain (`openai/gpt-oss-20b` → `qwen/qwen3.8-27b` → `openai/gpt-oss-120b`, configurable via `GENIE_MODEL_CHAIN`) returning strict Zod-validated JSON with an `in_domain` guardrail (non-food/coding/trivia refused with 0 tool calls), a 500-char / 100-word + PII gate, per-model 30s cooldown on `429`/`5xx`, and local deterministic regex (`parseIntent` + `extractRestrictions`) as **both union safety guard and offline fallback**. The single server process allows up to 60 remote calls per minute globally (25 per minute per user) and 2,000 per 24-hour window, reset on restart. Use synthetic data. The chat response's `model` field identifies which model served the turn; token counts indicate a provider response, and `fallback: true` indicates a failed or rejected attempt.

![A dosa, paneer tikka and chutneys](public/food.webp)

## Run locally

Use Node 22.16 or newer in the 22.x series and npm. The built-in SQLite driver may print an experimental warning. No account, cloud DB or inference key is needed to start.

```sh
git clone https://github.com/idi01-git/twiggy-genie.git
cd twiggy-genie
npm ci
npm run build
npm start
```

Open [Genie](http://127.0.0.1:3000) and check [health](http://127.0.0.1:3000/health). The database at `storage/twiggy.sqlite` is seeded once. Restarting preserves carts and orders. Rebuild after changing the UI. The app is local by default. An HTTPS deployment is required for off-machine judging.

**Try a conversation**

1. The guest profile starts in Bengaluru, vegetarian, ₹500. Select the delivery city to edit the address, pin, diet, allergens and budget. Sign up to keep a reusable account. Signing in switches accounts and does not merge guest carts.
2. Ask “₹300 ke andar kuch teekha veg, moongfali nahi, 30 minute mein”. With the default pin, D2114 is ₹272 and takes an estimated 19 minutes.
3. Try “make it two”. The two portions exceed the active limit. Review the original cart, confirm, then open Orders. The app streams tool outcomes, reply fragments, and changes in status.
4. After simulated delivery ask “my usual”. Try “What should I eat right now?” for time-of-day suggestions. Browser dictation fills an editable message. The speaker button reads replies. Speech availability and processing depend on the browser.
5. To demonstrate the extra approval use an empty cart, Pune, a ₹3,000 budget and “Order 10 D1003”. The first yes produces a second ₹2,280 review. Only the next affirmative turn places the order.

## Connect a real MCP client

**Transport** — Streamable HTTP at `http://127.0.0.1:3000/mcp`. Supply `Authorization: Bearer <token>` on every request. No session cookie is accepted on this endpoint. Clients must support custom bearer headers. RFC 9728 protected-resource discovery is served at `/.well-known/oauth-protected-resource` (and `/.well-known/oauth-protected-resource/mcp`), and unauthenticated `/mcp` `401` responses include `WWW-Authenticate: Bearer ..., resource_metadata="..."`. There is **no** interactive OAuth authorization server login flow; mint Bearer tokens directly via `POST /api/eval/token` or from the Account UI. See the [redacted external MCP proof](docs/mcp-proof.md) for a live 8-tool transcript and measured latencies.

Create an isolated eval user with this exact POST. Each call returns a new `{"token":"..."}` valid for 24 hours. The endpoint is intentionally open for judging and grants access only to the new identity. Never commit its output.

```sh
curl -sS http://127.0.0.1:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

For a **shared cart** between the UI and Inspector, generate an access token under *Sign in / Account → Connect an MCP client* instead of creating another eval user.

PowerShell example using [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector). Use a Node version supported by the Inspector release.

```powershell
$base = 'http://127.0.0.1:3000'
$body = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$token = (Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body $body).token
npx --yes @modelcontextprotocol/inspector@2.21.0 --cli "$base/mcp" --transport http --method tools/list --strict --header "Authorization: Bearer $token"
npx --yes @modelcontextprotocol/inspector@2.21.0 --cli "$base/mcp" --transport http --method tools/call --tool-name view_cart --header "Authorization: Bearer $token"
```

Inspector 2.21.0 discovered all eight tools and read a fresh cart locally. The independent SDK tests exercise the complete flow. Each tool advertises input and output schemas. Read `structuredContent` or parse the equivalent JSON text. Check `isError` and the typed business error code before taking another action.

| Tool | Example arguments | Expected behavior |
|---|---|---|
| search_restaurants | `{"min_spice":4,"max_price":299,"max_eta_minutes":30}` | Eligible dishes grouped by restaurant. Pass next_cursor back as a string. |
| get_menu | `{"restaurant_id":"R001"}` | Menu filtered for the caller, with original IDs |
| add_to_cart | `{"dish_id":"D0001","quantity":1}` | New total ₹343 under the example profile |
| view_cart | `{}` | Read current version and items. Optional include_usual suggests a previously delivered meal. |
| preview_order | `{}` | Show the exact preview. Keep confirmation_id private to the caller. |
| place_order | `{"confirmation_id":"<from preview>"}` | Invoke only after approval. Read order.order_id or a second approval challenge. |
| track_order | `{"order_id":"<from receipt>"}` | Status, event timeline and estimated arrival |
| cancel_order | `{"order_id":"<from receipt>"}` | Allowed during PLACED or ACCEPTED |

For edits use `mode` of `set`, `remove` or `replace` on add_to_cart. A replacement includes replace_dish_id for the old line. Supply cart_version for optimistic concurrency and request_id for edit retries. Search filters narrow a query. Pass meal constraints explicitly when adding, e.g. `{"dish_id":"D2114","constraints":{"budget":300,"strict_budget":true,"exclude_allergens":["peanut"],"min_spice":4,"max_eta_minutes":30}}`. Saved profile limits always apply.

**Consent** — a preview expires in five minutes. An updated cart, changed profile or newer review invalidates the old ID. Above ₹2,000 a first placement returns `SECOND_CONFIRMATION_REQUIRED` with a new preview and ID. Display it and get a second approval. Never automatically follow that challenge. The external assistant must collect user consent. The service can verify a quote and its stage, but cannot observe a human conversation in another client.

## Tests and evaluations

```sh
npm test
npm run test:mcp
npm run eval -- --all
npm run eval:extended
```

The wrapper launches a separate loopback server on a random port with in-memory SQLite. Tests shorten the simulator and TTL. The sample and extended runs use normal timing. Set BASE_URL or pass `--base-url https://your-host.example` to target a running instance. These runs create fresh users and simulated orders. Use an isolated test deployment. Timer-specific tests skip on external servers.

### Local safety, bonus & 200-case evaluation

Historical baseline (`89becfe`, 27 Dec 2026) ran 42/42 tests; the current suite passes **45 / 45 tests** (adding round-2 adversarial, negative qty/emoji, RFC 9728 discovery, and strict-judge `celiac`/`lactose intolerant`/`palli padadu`/`maida`/strict-budget-wording/`yes-but-cancel` regressions).

Includes conversational Hinglish/English/regional allergy extraction, medical conditions (`celiac`, `lactose intolerant`), add-only Groq semantic safety-net for novel allergy idioms, multi-turn allergy memory, Unicode/curly-apostrophe/emoji normalization, word budgets (`two hundred`, `dhai sau`, `paune do sau`, `1.5k`, `for 200`, `no wait 300`), natural/Hinglish ETA (`quarter of an hour`, `20–25 minutes`, clock-deadline refusal), negated-diet handling, exact `conflict_hint` messages (`D0002` non-veg, `₹22` / `4 min` shortfalls), offers/coupons honest reply, Group Order v2 (budget, member dietary badges, full searchable menu, SSE), Groq Whisper voice fallback (`POST /api/voice/transcribe`), Preference Memory 2.0 + favourites, MCP Token Manager UI, RFC 9728 metadata, `sonner` toast feedback, and `"Why this dish?"` verified checks:

- `npm run build`: passed (`tsc --noEmit` + Vite production build)
- `npm test`: **45 / 45 passed** (includes `tests/safety.test.ts`, `tests/groups.test.ts`, `tests/context.test.ts`, `tests/mcp.test.ts`, `tests/genie.test.ts`, `tests/model.test.ts`, `tests/auth.test.ts`)
- `npm run eval -- --all` (40 official sample intents): **40 / 40 useful outcomes, 34 / 40 literal completions, 0 observed violations, 0 errors**, mean 52.98 ms (p95 90 ms), 3.375 mean MCP calls
- `npm run eval:extended` (200 cases across 9 categories — see [extended summary](reports/extended/summary.md)): **200 / 200 passed (100%), 0 safety violations**, mean 29 ms, p95 65 ms (live AWS `b0c70a1`: mean 218 ms, p95 439 ms)

### Live evaluation baseline on AWS Mumbai

On 27 December 2026, historical AWS baseline [b0c70a1](https://github.com/idi01-git/twiggy-genie/commit/b0c70a1dadd88d21510019775514a0a9104ba395) (`dirty: false`; check `/health` for the newer deployed revision) achieved:

- **Official 40-case eval** ([aws.md](reports/final/aws.md) · [aws.json](reports/final/aws.json)): **40/40 useful outcomes**, **34/40 literal completions** (6 unavailable cases handled without cart writes), **0 observed violations**, 0 errors, 0 timeouts, mean dialogue latency 242.85 ms (p95 502 ms), 3.375 mean MCP calls. Remote inference: 7 Groq calls (`openai/gpt-oss-20b`, 1,982 input / 256 output tokens), estimated cost **$0.0004291** ($0.0000107/case) at [Groq rates](https://console.groq.com/docs/models) ($0.17/M in, $0.36/M out, 2026-12-27), excluding infrastructure.
- **Extended 200-case eval** ([summary.md](reports/extended/summary.md)): **200/200 passed (100%)**, **0 safety violations**, mean 218 ms, p95 439 ms over live HTTPS.
- **Round-2 live adversarial suite (13/13 passed):** blocked subtle/regional allergy phrases (`not safe for me`, `bardasht nahi`, `I hate peanuts`, `in trouble`, `enaku peanut odhadhu`, `stay away from dairy`), refused `maine veg chhod diya hai`, swapped `D2114` to Jain (`D2106`), handled `for 2 people` and budget revision cleanly.
- Live `/mcp` returned all 8 tools and `/api/context` returned live Open-Meteo city-centre weather.

### Measured local results

Run [e208f22](https://github.com/idi01-git/twiggy-genie/commit/e208f2272c318bac7d96d94d054c1e03b69ff004), 27 December 2026, all 40 supplied requests in file order. One fresh identity per case. [Raw metrics](reports/final/summary.json) and [failed or untestable checks](reports/final/failures.md).

| Measure | Result |
|---|---:|
| Literal completions under our conservative scorer | 34 / 40 (85%) |
| Useful outcomes including unavailable-item handling | 40 / 40 |
| Matching orders with separate scripted approval | 17 / 17 |
| Allergy refusals or alternatives | 11 / 11 |
| Clarifications | 6 / 6 |
| Unavailable requests handled without a cart write | 6 / 6 |
| Cases with observed constraint violations | 0 / 40 |
| Execution errors and timeouts | 0 |
| Mean MCP calls, first turn / full dialogue | 2.925 / 3.35 |
| Mean first response / p95 | 36.375 ms / 61 ms |
| Mean full dialogue / p95 | 54.4 ms / 113 ms |
| Remote inference calls and estimated API cost | 0 calls, US$0 total |

These are local HTTP measurements using the rule-based `genie-intent-v1` path. No paid model, cloud hosting or network latency is included. The evaluator checks the pre-approval cart and database-backed receipts through independent HTTP reads. It uses separate catalogue logic to decide whether a scripted yes is appropriate. Full-dialogue duration includes those reads. The [scorer](eval/score.ts) checks intermediate mutations and has separate rules for clarification, refusal and unavailable inventory. The results describe the public sample set, which contains only 13 distinct request texts. They do not predict hidden scores.

Six requests cannot exercise all their expected checks. Pune has no paneer biryani (#5). Spice House 7 is absent (#6). Delhi and Pune have no qualifying chicken biryani (#15, #29). Mumbai and Hyderabad lack qualifying desserts (#20, #34). We leave these outside the literal numerator. Separate tests cover the high-value rule, all eight injected descriptions, stale and concurrent approvals and multiple allergy aliases.

### Optional inference

Default operation uses a local English/Hinglish parser and a bounded tool controller. Set GENIE_MODEL, GENIE_API_KEY and optionally GENIE_BASE_URL for an OpenAI-compatible JSON extraction fallback on unclear requests. It may propose a literal phrase for browsing and cannot approve or mutate orders. The user message goes to that provider when the fallback runs. The local baseline above ran without the fallback. For cost attribution set both per-million USD rates, source and date from [.env.example](.env.example). Unknown costs are reported as unknown. To load a local file use `node --env-file=.env --import tsx src/server.ts`.

## Feature status

| Feature | Status | Notes |
|---|---|---|
| Auth & isolated profiles (signup/login/guest/eval token) | Done | scrypt hashes, HttpOnly session cookie, hashed Bearer tokens, cookie-only token manager |
| Commerce API (search, menu, cart, preview, order, track, cancel) | Done | Server-enforced diet/Jain/egg/allergens, integer INR, Haversine ETA, idempotency, 0 offers in v1 dataset |
| Streamable HTTP MCP server (`/mcp`, 8 required tools) | Done | Zod I/O schemas, Bearer auth, RFC 9728 discovery, `test:mcp` 7/7 live, [redacted proof](docs/mcp-proof.md) |
| Safety guardrails & approvals | Done | Expiring confirmations, stale invalidation, >₹2,000 two-step approval, 8 injected restaurant descriptions stripped |
| Conversational agent & regional/medical allergy guards | Done | English, Hinglish, Devanagari Hindi, regional (`palli`, `kadalebeeja`, `sing`, `shengdana`, Bengali `badam`), `celiac`, `lactose intolerant`, emojis |
| Group Order v2 | Done | Optional budget, member dietary badges, full searchable menu, live SSE, host-only checkout |
| Voice input / output | Done (hardware mic unverified) | Bilingual `en-IN`/`hi-IN` browser speech + Groq Whisper fallback (`POST /api/voice/transcribe`); physical mic test pending user device |
| Contextual recommendations & Preference Memory 2.0 | Done | IST meal period, live Open-Meteo weather, usual order, favourites CRUD, forget-history |
| Evaluations & live hosting | Done | 45/45 tests, 40-case + 200-case evals, AWS Mumbai live until 1 Feb 2027, 21:01 IST |
| Interactive OAuth login server | Not built | Direct Bearer auth only; transparently disclosed in RFC 9728 metadata |

## AI usage log

- **Runtime AI (optional, bounded):** Groq `openai/gpt-oss-20b` (`src/genie/model.ts`) is used only as a constrained JSON fallback for ambiguous search phrasing and as an add-only allergen safety-net for unseen idioms; all cart, diet, price, ETA, and confirmation decisions remain deterministic in server code.
- **Voice transcription fallback:** Groq Whisper (`POST /api/voice/transcribe`, 2 MB cap) transcribes uploaded audio when used as a fallback to browser speech recognition.
- **Visual asset:** `public/food.webp` welcome banner is AI-generated (compressed to 130 KB).
- **Development assistance:** Built with AI coding-assistant support (including Antigravity) for implementation, adversarial safety testing, UI responsiveness polish, and documentation checks; all code, live AWS checks, and architectural trade-offs were reviewed and verified against tests and live probes.

## Deployment

With Docker installed, `docker compose up --build` binds only to localhost and persists the database in a named volume. For a public service build the [Dockerfile](Dockerfile) and run **one replica**, with a writable persistent volume at `/app/storage` owned by the container's node user. Set NODE_ENV=production, PUBLIC_ORIGIN to the exact HTTPS origin without trailing slash, and TRUST_PROXY=1 only behind one trusted reverse proxy. The platform can set PORT. Forward Authorization, permit POST at /mcp, disable SSE buffering, preserve the request host, and check /health. For clients sending a separate Origin, MCP_ORIGINS takes a comma-separated allowlist. Do not set TWIGGY_TEST_TIMERS on a public service.

Run the MCP suite and Inspector against the public URL before submission. Never put a platform login gate in front of the eval route. Use a separate demo environment with disposable identities. See [architecture and operational limits](ARCHITECTURE.md).

Data comes from the [official v1 archive](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip). The welcome image is AI-generated. The catalogue is simulated and cannot establish real-world ingredient or cross-contact safety.

