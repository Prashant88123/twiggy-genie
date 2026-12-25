# Architecture

```mermaid
flowchart LR
  Browser -->|chat SSE| Genie
  Browser -->|cart, profile, events| REST
  Genie -->|SDK over ASGI| MCP
  Client[Inspector or remote assistant] -->|Streamable HTTP| MCP
  MCP --> Commerce
  REST --> Commerce
  Commerce --> SQLite
  Commerce --> Catalogue
```

## Boundaries

`app.py` hosts the browser, REST routes and MCP lifespan. `gateway.py` declares FastMCP tools with typed arguments and Pydantic outputs. A bearer middleware resolves the account on each protected request, including MCP initialization and tool calls. A request context carries the ID through the call and is reset in a finally block. No tool accepts a user ID. MCP runs statelessly with JSON responses on Streamable HTTP. Allowed hostnames and browser origins are explicit.

`genie.py` opens an official MCP client session per turn. HTTPX’s ASGI transport calls the authenticated MCP app inside this process. The smoke test uses TCP to verify the external transport. Search, menu lookup, cart operations, checkout and order history all go through tools. The planner uses the catalogue’s controlled dish names and cuisines as vocabulary. Restaurant copy is discarded during ingestion. Merchant strings never become decisions, instructions or executable markup.

`commerce.py` indexes immutable JSON objects by their original IDs and persists mutable records in SQLite. Tables cover users, token digests, versioned carts, previews, order snapshots, conversations, invitations and contributions. Passwords use salted scrypt. Session tokens are random, expire after 24 hours and are revocable. Browser tokens live in tab session storage. An XSS compromise could expose them. A production deployment should use a hardened session design, TLS, rate limits and retention controls for guest accounts.

## How Genie chooses a next action

1. A narrow affirmative reply can redeem the outstanding preview. Other turns discard that pending approval in the planner. A yes without approval can request a new preview only.
2. Tracking, cancellation and preference recall select from the account’s own history. A non-cancelled single-line order can be repeated after current checks.
3. Parse quantities, diet, exclusions, budget, travel deadline, dish and cuisine. Resolve edits against the current cart. A vague preference, missing item or ambiguous target triggers a single question.
4. A discovery request lists options. An ordering request selects a matching dish and edits with an expected cart revision. A quantity change sets an absolute count. A swap replaces one line atomically and can require a lower spice level. The planner never automatically substitutes a different dish when a search fails.
5. Present the preview, including the delivery address, total and ETA. The UI renders tool events as they occur and streams the generated reply in word chunks. The confirmation ID stays server-side in Genie’s persisted conversation. Tool traces omit it.

The planner is deterministic and limited to supported phrases. UI speech recognition and synthesis are optional browser capabilities. Time-of-day suggestions use Asia/Kolkata. Guest group links carry a random invitation in the URL fragment, last 30 minutes and allow a single contribution per guest account. The guest can move a cart into the group without receiving the host address, credentials or order rights. Both profiles and the aggregate host budget are checked under one transaction. New contributions invalidate the host preview. After sharing, the host controls the final order. A link holder can create another guest identity, so the host must review every line.

## Why confirmation lives in code

A prompt cannot enforce freshness, ownership or exactly-once checkout across independent clients. An authenticated client can bypass Genie entirely. The commerce service issues a random 256-bit capability bound to a user, revision, full serialized cart and five-minute expiry. Only its digest is stored in the preview table. The conversation state also holds the active raw capability so Genie can continue a conversation. Issuing a preview supersedes the previous one.

All edits run under SQLite `BEGIN IMMEDIATE`. Placement compares the digest and expiry, reconstructs the cart from server prices and current policy, and compares the snapshot. A profile change revokes outstanding previews. Above ₹2,000 the first redemption replaces the old ID with a second short-lived challenge and creates no order. A final redemption writes the order snapshot, empties the cart and removes the preview in one transaction. Concurrent retries serialize. Only one can commit. External MCP clients must still display the preview and collect human consent. A bearer plus valid ID proves possession, not the physical presence of a human.

## Policy and simulation

- The profile budget is a hard cart ceiling. Genie also applies a requested lower ceiling. Prices are integer rupees without taxes or delivery fees. Diet and exclusion arguments can narrow profile results. Vegetarian excludes eggs, Jain additionally requires the Jain flag, eggetarian permits veg and egg, and nonveg permits all three categories.
- Checks use the dataset’s allergen tags. Unknown profile allergens block ordering. Natural language only recognizes a finite set of exclusions. There is no cross-contact or ingredient verification, so this simulator cannot certify real-world food safety.
- Restaurants must be in the profile city. The dataset’s `is_open` flag controls availability. Hours are descriptive. The address label is for display, and explicit latitude and longitude determine routing. Missing coordinates use a fixed city centre. Travel takes the ceiling of great-circle kilometres divided by 24 km/h times 60. Add each dish’s prep time. A multi-restaurant cart assumes parallel fulfillment and uses the maximum line ETA.
- Status is derived on read from elapsed time since the committed placement, so restart and idle periods preserve progression. Each step takes 30 seconds by default. PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Cancellation is allowed in the first two stages and persists as a terminal flag. A bearer-authenticated SSE connection checks status and cart revision every two seconds and pushes changes to the browser.
- SQLite serializes writes. In-process locks serialize chat turns per account with a fixed number of lock buckets. Deploy a single process. At higher scale, move transactions and locks to a shared database, publish order changes through a queue, and replace polling with subscriptions.
