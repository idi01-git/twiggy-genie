# External MCP Client Proof (Redacted Transcript)

Verified live against **`https://twiggy-13-203-66-143.sslip.io/mcp`** (Streamable HTTP, Bearer auth; transcript captured on `04d5bdb`, MCP handlers unchanged in later revisions and RFC 9728 discovery re-verified live) on **27 December 2026** using the official `@modelcontextprotocol/sdk` `Client` + `StreamableHTTPClientTransport` (`name: "external-mcp-audit-client"`). All bearer tokens and opaque `confirmation_id` values are redacted.

## Profile & Token Provisioning

```sh
curl -fsS https://twiggy-13-203-66-143.sslip.io/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# -> {"token":"[redacted]"}
```

## Discovery (`/.well-known/oauth-protected-resource` & `tools/list`)

Unauthenticated `/mcp` returns `401` with:

```http
WWW-Authenticate: Bearer realm="Twiggy", resource_metadata="https://twiggy-13-203-66-143.sslip.io/.well-known/oauth-protected-resource"
```

`tools/list` returned all 8 required tools:

```json
[
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order"
]
```

## Full 8-Tool Live Transcript (Measured Latencies)

| Step | Tool | Input | Result | Duration |
|---:|---|---|---|---:|
| 1 | `search_restaurants` | `{"min_spice":4,"max_price":299,"max_eta_minutes":30}` | `ok: true`, `isError: false`, `match_count: 4` | 48 ms |
| 2 | `get_menu` | `{"restaurant_id":"R001"}` | `ok: true`, `isError: false`, `match_count: 18` | 64 ms |
| 3 | `add_to_cart` *(blocked)* | `{"dish_id":"D0156","quantity":1}` | `ok: false`, `isError: true`, `code: "ALLERGEN_CONFLICT"`, `total: 0` | 41 ms |
| 4 | `add_to_cart` *(valid)* | `{"dish_id":"D0001","quantity":1}` | `ok: true`, `isError: false`, `total: 343` | 50 ms |
| 5 | `view_cart` | `{}` | `ok: true`, `isError: false`, `total: 343` | 41 ms |
| 6 | `preview_order` | `{}` | `ok: true`, `total: 343`, `confirmation_id: "[redacted]"` | — |
| 7 | `place_order` | `{"confirmation_id":"[redacted]"}` | `ok: true`, `status: "PLACED"`, `total: 343` | — |
| 8 | `track_order` | `{"order_id":"[order_id]"}` | `ok: true`, `isError: false`, `total: 343` | 43 ms |
| 9 | `cancel_order` | `{"order_id":"[order_id]","reason":"external client verification"}` | `ok: true`, `isError: false`, `total: 343` | 51 ms |

## Reproduce With MCP Inspector CLI

```powershell
$base = 'https://twiggy-13-203-66-143.sslip.io'
$token = (Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
npx --yes @modelcontextprotocol/inspector@2.21.0 --cli "$base/mcp" --transport http --method tools/list --strict --header "Authorization: Bearer $token"
```

## Security Verification Summary (`npm run test:mcp` live)

- **7 / 7 passed** against live AWS (1 skipped: timer-accelerated expiry test skips on external servers by design).
- Covers Bearer-required init, isolated identities, Jain/egg/peanut/tree_nut/shellfish/closed enforcement, all 8 prompt-injection restaurants stripped, edit invalidation, concurrent replay safety, and strict `₹2,000` vs `₹2,001` approval boundary.
