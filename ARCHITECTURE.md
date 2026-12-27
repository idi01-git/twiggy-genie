# How a Twiggy order works

The invariant is that a user can place only a current, eligible cart whose exact contents were quoted for that user. This is a simulation with no payments, couriers or real restaurant connections.

```mermaid
flowchart LR
  UI[React chat] -->|cookie| Genie[Genie controller]
  Genie -->|optional phrase extraction| Model[Model endpoint]
  Genie -->|loopback HTTP and scoped bearer| MCP[Streamable HTTP /mcp]
  Inspector[External clients] -->|per-user bearer| MCP
  MCP --> Commerce
  REST[Commerce REST] --> Commerce
  Commerce --> DB[(SQLite)]
  Simulator --> DB
  DB -->|owned snapshots via SSE| UI
```

## Code map and trust boundaries

- [server.ts](src/server.ts) starts one HTTP server, checks origins and credentials, serves the React bundle, persists chat turns, and streams results. The loopback MCP URL uses the server socket port rather than request-controlled host text. Genie opens a real SDK connection with a short-lived token and revokes it after the turn.
- [auth.ts](src/auth.ts) stores salted scrypt password hashes and digests of independent random session and API credentials. The browser cookie is HttpOnly and SameSite=Lax with Secure for HTTPS or production. Sessions last seven days. Bearer tokens last 24 hours by default. Logout ends the browser session. An independently issued bearer remains valid until revoked or expired. The eval endpoint always creates a new identity.
- [mcp.ts](src/mcp.ts) registers exactly eight tools with typed inputs and outputs and per-request authentication context. Results contain equivalent text JSON and structured data. Streamable HTTP is stateless. A GET event stream is optional and returns 405 here. The actual chat and order SSE routes are separate.
- [commerce.ts](src/commerce.ts) owns all mutations, eligibility, pricing and simulated order transitions. Both REST and MCP pass through shared validation. An authenticated ID scopes all cart, order, confirmation, history and event reads. The tool schemas prohibit passing an alternate owner, address, unit price or total.
- [genie.ts](src/genie.ts) and [intent.ts](src/genie/intent.ts) interpret phrases and decide whether to ask, browse, edit or seek consent. Explicit restrictions are remembered. Genie allows at most six tool calls per turn (`server.ts` enforces a hard trace ceiling of 12). The [optional model](src/genie/model.ts) can suggest only a short, literal food phrase or add-only allergen restrictions from an unclear user message. It receives no tool credentials or restaurant descriptions.
- [web](web) renders structured results, a cart, tool timings, live tracking, and editable profile controls. A stream emits tool activity during execution, then text fragments of the grounded reply and a final result. These are application events, not a model's hidden reasoning. The browser can dictate into the composer and read replies where supported.

## Storage

The process initializes schema and seed in the SQLite file named by DB_PATH. SQLite write transactions use BEGIN IMMEDIATE and the local server runs one writer process. WAL and a busy timeout support local readers. Preserve the whole storage directory across restarts. Each fresh database validates seed counts, IDs, dish relationships and allergen names. The original JSON is kept for reproducibility. The restaurant projection intentionally discards descriptions at ingestion. No free-text catalogue instructions enter the agent context.

| Tables | Purpose |
|---|---|
| users, auth_credentials | Profile including delivery pin and monotonically increasing revision, login and credential ownership |
| restaurants, dishes, commerce_seed | Immutable v1 IDs, menu facts, availability, seed checksum |
| commerce_carts, commerce_requests | One versioned cart per account, canonical item IDs and counts, constraints, optional idempotency results |
| commerce_confirmations | Opaque ID digest, owner, quote snapshot, stage, expiry, cancellation or consumption state |
| commerce_orders, commerce_events | Unique confirmation link, immutable receipt, status, deadlines, append-only transition history |
| chats, turns | Per-owner controller memory and deduplicated message results. The UI fetches the most recent 30 turns. |

The checkout table stores digests. Server-only controller memory includes its pending opaque ID so Genie can complete the next turn. Browser traces remove this value. Treat the entire DB and backups as sensitive and never publish them. Sample reports strip credentials, addresses, owner IDs and coordinates.

## Search and edits

The supplied is_open flag is authoritative. Open hours are descriptive. A guest or eval user who only supplies a city starts at the rounded mean of that city's restaurant coordinates. A written label does not geocode an address. Change the coordinates for a different estimate.

Travel minutes equal ceil(great-circle km × 60 / 20). The travel speed is a simulation assumption. One restaurant prepares lines in parallel, so ETA is maximum preparation time plus one trip. Integer INR prices include no additional fees. An absent profile budget has no cap. A specified default budget remains a ceiling until edited in the profile. Meal caps may narrow it. “Under” is strict and “up to” inclusive.

For search, filter per dish before ranking and paging. Match the restaurant rating, cuisine, location, diet, excluded allergens, quantity, price, spice and ETA together. Results group qualifying dishes by restaurant and expose a string cursor. Profile diet intersects with meal restrictions. Jain requires both veg and jain_friendly. Eggetarian allows egg and veg. Unknown allergens and malformed allergen metadata fail closed. A saved allergen cannot be relaxed by a tool input.

An edit constructs a proposed cart, checks every resulting line and the full total, then persists the cart and an event together. A failed replacement preserves the previous cart. Updating a profile invalidates quotes and removes incompatible items in the same transaction. The UI shows warnings for affected items.

## Ask or act

A missing target such as “make it two” with no cart produces one question. With a focused line it sets quantity to two. A swap resolves a source item and searches that restaurant for a compatible replacement before attempting the atomic edit. A browse request only offers choices. An unavailable request gives a reason and asks before a substitution. “My usual” uses previously delivered orders belonging to the caller and revalidates against the current rules. Multi-line usuals are presented for selection. Meal ideas use India Standard Time or an explicit meal period as a soft ranking signal.

The controller checks for an explicit affirmative message while a review is pending. A change, denial, bypass attempt or other intervening request discards the pending approval in Genie. Only a new affirmative turn can invoke placement. Browser approvals also reference the turn that displayed the review. The authenticated JSON client can supply review_message_id for the same check. A unique message ID deduplicates retried turns. Simultaneous turns on one account are rejected while work is active.

## Checkout protocol

```mermaid
sequenceDiagram
  participant U as User
  participant G as Genie
  participant M as MCP and commerce
  U->>G: Order a meal
  G->>M: search, validate and add
  G->>M: preview_order
  M-->>G: Quoted cart and expiring ID
  G-->>U: Display quote and wait
  U->>G: Yes
  G->>M: place_order with current ID
  opt Total above ₹2,000
    M-->>G: New stage-two ID, no order
    G-->>U: Ask again with total
    U->>G: Separate yes
    G->>M: place_order with second ID
  end
  M-->>G: One receipt
  G-->>U: Status updates
```

1. Preview reprices the current cart and binds the owner, lines, amount, restaurant, constraints, ETA, address, profile revision and cart version to a five-minute quote. A newer preview supersedes the previous one.
2. Placement checks ID digest and owner, expiry, revocation, revisions, eligibility, and equality of the recomputed quote. This code also runs for direct MCP and REST calls.
3. For totals above ₹2,000 the first approval only consumes stage one and generates stage two with the original expiry. Stage-one replay cannot progress. Exactly ₹2,000 takes one approval.
4. The final transaction creates one receipt, consumes the ID, clears the cart, and records PLACED. An unexpired retry of a previously successful final ID returns the original receipt marked replayed. A unique key prevents duplicate orders.
5. An external assistant can hold the bearer and both IDs. It must collect approval honestly. Strong independent proof of human approval would require a separate authenticated action outside that assistant.

A periodic worker advances persisted deadlines at 15, 35, 65 and 95 seconds to ACCEPTED, PREPARING, OUT_FOR_DELIVERY and DELIVERED. These demonstration times are independent of displayed delivery estimates. Read and cancellation operations also catch up overdue transitions, including after restart. Cancellation is allowed only in the first two states. SSE sends an immediate owned snapshot and fresh snapshots on committed changes. Reconnect fetches current state, with polling fallback in the UI.

## HTTP reference

| Route | Authentication and role |
|---|---|
| POST /api/auth/signup, /api/auth/login | Email and password, optional signup profile, rotate browser session |
| POST /api/auth/guest, /api/auth/logout | Start an isolated demo session or end the browser session |
| POST /api/eval/token | New isolated profile and bearer |
| POST or DELETE /api/token | Session-only creation or revocation of an owned bearer |
| GET /api/tokens, DELETE /api/tokens/:id | Session-only list and revoke owned MCP tokens (secrets never returned) |
| GET or PATCH /api/profile | Read or merge validated profile fields |
| GET /api/context | IST meal period, optional Open-Meteo weather, usual order, preference insights, favourites |
| GET or POST /api/favourites, DELETE /api/favourites/:dish_id | Saved favourite dishes with current eligibility status |
| DELETE /api/memory | Reset order-history suggestion cutoff without removing saved profile restrictions |
| POST /api/voice/transcribe | Authenticated Groq Whisper audio fallback (2 MB cap, `en`/`hi`) |
| /api/groups/* (restaurants, create, join, detail, menu, items, stage, unstage, leave, stream) | Shared group ordering with individual diets, optional group budget, SSE, host-only checkout |
| GET /.well-known/oauth-protected-resource (and /mcp) | RFC 9728 metadata advertising direct Bearer header auth |
| GET /api/restaurants, /api/restaurants/:restaurant_id/menu | Same filters as the search and menu tools |
| GET /api/cart, POST /api/cart/items | Read cart or add, set, remove, replace |
| POST /api/orders/preview, POST /api/orders | Review or place with confirmation_id |
| GET /api/orders, GET /api/orders/:order_id | Owned order list and tracking |
| POST /api/orders/:order_id/cancel | Attempt an eligible cancellation |
| GET or POST /api/chat | Read recent messages or send text and optional message_id. Request text/event-stream for streaming. |
| GET /api/events | Authenticated cart and order snapshot stream |

## Regression evidence and limits

The first full HTTP run passed 18 of 20 tests. An unknown meal exclusion could be accepted silently, including a shrimp alias for a shellfish dish. We now normalize these aliases and reject unknown terms, including a misspelling. A separate failure showed a second page of search results returning HTTP 400 because REST converted a cursor into a number. Preserving it as a string fixed pagination. Additional tests cover an exclusion surviving a failed checkout and a subsequent unqualified retry, stale approvals in two tabs and memory across deliveries.

### Natural-language, safety & bonus hardening (27 Dec 2026)

- `src/genie/normalize.ts` normalizes Unicode/curly apostrophes (`I’m`, `What’s`), dashes, Devanagari digits and Hindi ordering phrases, word budgets (`two hundred`, `three fifty`, `dhai sau`, `paune do sau`, `dedh hazaar`, `1.5k`), and natural delivery windows (`quarter of an hour`, `aadhe ghante mein`, `bees minute ke andar`, `20–25 minutes`, clock-deadline refusal).
- `src/genie/restrictions.ts` runs a dedicated restriction extraction stage before every action covering conversational English/Hinglish (`mujhe moongfali se allergy hai`, `peanuts make me sick`, `groundnuts suit nahi karte`, `doctor told me to avoid dairy`, `can't have milk products`, `eggs are a problem for me`, `keep nuts out of everything`, `no nuts, including cashews and almonds`, `bina pyaaz aur lehsun` → Jain-friendly filter) and fails closed on unknown allergens.
- Session-declared allergens persist in `memory.sessionAllergens` across turns and subsequent orders until explicitly reset.
- Deadline extraction runs before budget extraction (fixing a real bug caught by the 200-case eval where `"within 20–25 minutes"` parsed `"within 20"` as `budget: 20`).
- Relaxed alternatives in `noMatch()` are described in prose only so selectable `suggestions[]` cards never violate active limits.
- `src/genie/model.ts` validates an expanded strict Zod proposed-intent schema (narrowing-only constraints, grounded food span, no approval/bypass actions) with local fail-closed fallback.
- `src/groups.ts` adds group budget enforcement, live restaurant-open checks, invite-link joining, independent per-member dietary enforcement, host-only checkout staging, and automatic invalidation on edits/profile changes/expiry.
- `web/` wires `Results.tsx` (`VerifiedChecks`, `"Why this dish?"`), `voice.ts` (bilingual `en-IN`/`hi-IN` voice with interruptible playback), `Groups.tsx`, `ContextBanner` (Open-Meteo weather + IST meal period + usual), `LiveRequirementsCard`, `McpExplorer` (judge mode with redacted trace), and `"Forget order history suggestions"`.

This is a single-instance demonstration. Chat state and commerce mutations have separate transactions. A process crash between them can leave the cart newer than the last reply. Reload the cart and get a fresh review. Deployment at larger scale would need distributed coordination, bounded retention for guest data, stronger authentication for external integrations, managed backups and a durable event service. The rule-based parser handles a limited vocabulary and should be evaluated on novel paraphrases before real use. No card data or money is involved.

