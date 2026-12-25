# Twiggy · Genie

**[Open the public Genie app](https://twiggy-genie-india.vercel.app)** · [Live health check](https://twiggy-genie-india.vercel.app/health)

A food ordering simulator for Bengaluru, Mumbai, Delhi, Hyderabad, Pune and Chennai. The original dataset supplies 120 restaurants and 3,000 dishes. Vercel serves the web app and routes API traffic to the commerce service on Cloudflare Workers with D1. The local Python version uses FastAPI, the official MCP SDK and SQLite. They share the browser UI, tool schemas and evaluation scripts.

### Live evaluator endpoints

Use the Vercel URL below as the base, with no path suffix. Issue a fresh token for each evaluator profile.

| Purpose | URL |
| --- | --- |
| App and evaluator base | `https://twiggy-genie-india.vercel.app` |
| POST a fresh profile | `https://twiggy-genie-india.vercel.app/api/eval/token` |
| Streamable HTTP with Twiggy bearer | `https://twiggy-genie-india.vercel.app/mcp` |

On 25 December 2026, a clean Chromium session completed checkout and cancellation on the live app. MCP Inspector read a fresh guest cart. The official SDK client verified schemas, rejected unsafe additions and replayed confirmations, and completed preview, placement, tracking and cancellation. Separate live checks passed for user isolation, concurrent redemption, double approval, group contributions and multi-turn edits.

![Genie in a desktop browser](docs/genie.png)

## Evaluator access and test logins

Open the app in a private browser window. An isolated guest account is created automatically. The default profile is vegetarian in Bengaluru with a ₹500 budget. No password, phone, payment or API key is required. For an independent second user, use a separate browser profile.

To test password login, select **Sign in → Create an account**. Use a unique address such as `reviewer-<random-number>@example.org` and a disposable password of at least eight characters. Add one item, sign out and sign back in with the same details to verify persistence. No shared test password is published. Automated clients can [mint a fresh token](#test-token-and-mcp).

## Feature status

| Area | Implementation and verification |
| --- | --- |
| M1 · Auth and profiles | Guest, registration, login, logout and per-user data isolation tested locally. |
| M2 · Commerce | Search, menus, ETA, cart revisions, closed restaurants, cancellation and five order stages tested. |
| M3 · MCP | All eight required tools plus `list_orders`. Verified Streamable HTTP using the official SDK client and Inspector CLI. |
| M4 · Genie | Rule-based English and limited Hinglish, follow-up edits, suggestions and explicit approval. Unfamiliar phrasing can require clarification. |
| M5 · Guardrails | Server-side diet, allergen, budget and confirmation checks. Merchant descriptions excluded at ingestion. |
| M6 · Evaluation | All 40 sample cases run. [Results and failures](#checks-and-measured-results) include the scoring limits. |
| Extras | Streaming tool trace and tracking, group carts, last single-dish order recall, time-of-day suggestions and browser-dependent voice I/O. |
| Hosting | Vercel web app and API gateway deployed. Cloudflare Worker with D1 and local Python service verified. Dockerfile and Compose supplied, with container execution untested. |

## Run locally

Use Python 3.12. From a checkout on Windows PowerShell, run

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python seed.py
.venv\Scripts\python -m uvicorn app:app --host 127.0.0.1 --port 8000 --lifespan on
```

On Linux or macOS, run

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
python seed.py
python -m uvicorn app:app --host 127.0.0.1 --port 8000 --lifespan on
```

Open [Genie](http://127.0.0.1:8000/), [API docs](http://127.0.0.1:8000/docs) or [catalogue counts](http://127.0.0.1:8000/health). No model key or frontend build is needed. The first run requires internet access for dependencies and the [challenge archive](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip). The seed script verifies its SHA-256 and extracts only the six named files. You can also put the original archive at `data.zip` before seeding.

See [`.env.example`](.env.example) for optional settings. Copy it to `.env` and append `--env-file .env` to the Uvicorn command to use it locally. For the two HTTP check scripts set `TWIGGY_URL` in their shell. Compose reads `TWIGGY_HOSTS` and `TWIGGY_STEP` from the project environment.

The app starts in a fresh guest session with a vegetarian Bengaluru profile and ₹500 budget. Select **Edit** to set your address, coordinates, diet, allergens and budget. **Sign in → Create an account** uses your current preferences and starts a separate cart. Returning users can access their saved carts and orders by signing in.

Try these flows

- Ask “Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian”. Inspect the tool trace, then reply “yes” or decline.
- Set the budget to ₹1,500 and ask “Order spicy paneer”, “make it two”, then “swap the paneer for something less spicy”.
- Ask “Suggest something spicy” then “the first one”. Try “300 ke andar kuch teekha, bina peanuts” and “haan” for basic Hinglish support.
- To exercise both confirmations, set ₹4,000 and ask “Add D0001”, then “make it 7”. A first “yes” returns another approval request. A second “yes” places the ₹2,401 order.
- Ask “track my order”, “cancel my order” before preparation, or “my usual” to recall the last non-cancelled single-dish order.
- Use the microphone for browser speech recognition. The speaker reads a reply aloud. Support, permissions and audio processing depend on the browser. Use localhost or HTTPS.
- Choose **Start group order**, open the link in a separate browser profile, add dishes, and select **Send my cart to the group**. The host reviews and confirms. A localhost link works on that machine. For friends on other devices, use a shared HTTPS deployment.

## Test token and MCP

`POST /api/eval/token` creates a fresh user on every call. Pass the returned token as an HTTP bearer credential. Tokens last 24 hours. The examples target the live Vercel app. Substitute `http://127.0.0.1:8000` for the local service.

```powershell
$base = "https://twiggy-genie-india.vercel.app"
$profile = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$token = (Invoke-RestMethod "$base/api/eval/token" -Method Post -ContentType "application/json" -Body $profile).token
npx.cmd -y @modelcontextprotocol/inspector --cli "$base/mcp" --transport http --header "Authorization: Bearer $token" --method tools/call --tool-name view_cart
```

```bash
base=https://twiggy-genie-india.vercel.app
token=$(curl -fsS "$base/api/eval/token" -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' \
  | python -c 'import json,sys; print(json.load(sys.stdin)["token"])')
npx -y @modelcontextprotocol/inspector --cli "$base/mcp" --transport http \
  --header "Authorization: Bearer $token" --method tools/list
```

In a client supporting custom headers, use Streamable HTTP with the live MCP URL above or `http://127.0.0.1:8000/mcp` locally. Supply `Authorization: Bearer <token>`. Keep tokens out of commits and screenshots.

| Tool | Main arguments and behavior |
| --- | --- |
| `search_restaurants` | Optional `query`, `restaurant_name`, `city`, `cuisine`, `veg_only`, `diet`, `exclude_allergens`, `max_price`, `min_rating`, `max_eta`, `min_spice`, `max_spice`. Returns open restaurants with their best matching dish. |
| `get_menu` | `restaurant_id` e.g. R001. Optional dish filters. Check `restaurant.is_open`. |
| `add_to_cart` | `dish_id` e.g. D0001, `quantity` 1–99, optional `action` add, set, remove, clear or swap. Swap takes `replace_dish_id`. Optional `expected_revision` protects concurrent edits. |
| `view_cart` | Current items, subtotal per line, total, ETA and revision. |
| `preview_order` | Returns the full cart, `confirmation_id`, Unix `expires_at` and `requires_second_confirmation`. Display the preview and wait for approval. |
| `place_order` | Requires `confirmation_id`. Returns `order_id` and status or `RECONFIRM_REQUIRED` with a new ID. Ask again before submitting that ID. |
| `track_order`, `cancel_order` | Require `order_id`. Cancellation ends when preparation starts. |
| `list_orders` | Latest 50 orders belonging to the bearer. |

For REST, use the same bearer on `/api/profile`, `/api/restaurants`, `/api/restaurants/{restaurant_id}/menu`, `/api/cart`, `/api/orders/preview`, `/api/orders`, `/api/orders/{order_id}` and `/api/orders/{order_id}/cancel`. The browser streams `POST /api/chat` and `GET /api/events`. See [ARCHITECTURE.md](ARCHITECTURE.md) for decisions and trust boundaries.

## Checks and measured results

Run these in a second terminal with the same environment. The smoke test and eval need a running server. On Windows substitute `.venv\Scripts\python` for `python`.

```bash
python -m pytest -q
python mcp_smoke.py
python evaluate.py
```

Set `TWIGGY_URL` to target another base URL. The tests use a temporary database. The smoke test and eval create real simulator users and orders on the target server.

| Local run | Result |
| --- | ---: |
| Automated tests | 23 passed |
| Sample intent success | 35/40 (87.5%) |
| Detected constraint violations | 0 |
| Mean MCP calls per intent | 3.20 |
| Mean chat latency per intent | 1,157.5 ms |
| Model API spend | US$0 |

The [original Worker evaluation](docs/hosted-eval-results.json) also passed **35/40** with **zero detected violations**, 3.20 calls and 1,218.6 ms mean chat time. It used the hosted Worker’s root REST routes before adding the equivalent `/genie` mount. To rerun on the live submission URL, set `TWIGGY_URL=https://twiggy-genie-india.vercel.app` in the shell environment.

[Per-intent results](eval-results.json) record replies, tool names and timings. The run used Python 3.12 on Windows, normal reply pacing and the local server. Wall time includes chat turns, including the scripted “yes” after a valid preview, and excludes token setup and independent REST audit reads. Cost covers model API usage only. Genie uses a local rule-based planner with a finite vocabulary. It can miss paraphrases, compound orders and unsupported ingredients. There is no hosted LLM call.

The evaluator uses all 40 supplied profiles and requests, including repeated templates. It checks totals, source dish and restaurant records, profile compatibility and premature placement. It also checks request-specific outcomes such as quantities, preview, refusal, one clarifying question and the opening request’s ETA and spice. Refusals count as successes for refusal cases. The grader uses explicit rules, including reply text checks, so it does not establish general language understanding or coverage of hidden tests.

**Five misses** remain. Task 5 asks for ten paneer biryanis in Pune with a ₹400 cap. No matching bulk order exists, so the budget refusal earns no credit for the second-confirmation outcome. Tasks 15 and 29 lack an open chicken biryani match in Delhi and Pune. Tasks 20 and 34 lack matching desserts in Mumbai and Hyderabad. Genie asks before changing the dish. After the first run, the agent now retries searches at a single portion price to distinguish a missing dish from an unaffordable quantity. This changes the follow-up question without inflating the score. Task 6 names a nonexistent restaurant, so a separate test checks the actual injected R007 record. A real MCP Inspector CLI call verified authenticated `view_cart`, and the official SDK smoke test checks schemas, checkout, replay, tracking and cancellation over HTTP.

## Deployment

### Vercel

The [production app](https://twiggy-genie-india.vercel.app) serves the frontend and [Node gateway](vercel/gateway.mjs) on one domain. The gateway streams authenticated calls to the existing commerce service, so both deployments use the same accounts, carts, orders and database. Keep that service running. A new browser origin starts a fresh guest session. Registered users can sign in again.

Set `TWIGGY_API_BASE` in the Vercel project's production environment to the HTTPS base of the commerce service, including its mount path. This is a server-side setting. It must point to the backend and must differ from the Vercel URL. The staging script copies only the static UI, gateway and route configuration. Run these commands from the repository root with a Vercel CLI signed into the project owner account.

```bash
node --test vercel/gateway.test.mjs
node scripts/prepare-vercel.mjs
vercel deploy deploy-output/twiggy-genie --project twiggy-genie --prod --yes
```

The deployment is managed through the CLI. A Git push alone does not redeploy it. Test the production URL with `TWIGGY_URL` and the smoke test above.

### Commerce service

The Cloudflare Worker uses a D1 binding named `DB`. See [the Worker source](edge/) and [architecture](ARCHITECTURE.md). To reproduce the Worker locally with Node 24 and the seeded data, run the following from the repository root.

```bash
cd edge
node build.mjs
node local.mjs
```

This serves `http://127.0.0.1:8091/genie` using an in-memory SQLite adapter. The Worker embeds the interface and catalogue when built. For a new deployment apply the schema in `edge/drizzle` to the D1 database before serving the module in `edge/dist/server/index.js`. The hosting service manages the project ID. No production credentials are included.

### Docker for the Python service

```bash
docker compose up --build -d
docker compose logs -f twiggy
```

Compose binds loopback port 8000 and stores SQLite in a named volume. For public access, put the service behind HTTPS, pass the original Host header, disable response buffering for streams and set `TWIGGY_HOSTS=food.example.org` before starting Compose. Use comma-separated hostnames without schemes. The image accepts `PORT` (default 8000), `TWIGGY_DB` (default `/state/twiggy.sqlite` in Docker), `TWIGGY_STEP` (seconds per simulated stage, default 30) and `TWIGGY_FAST=1` to disable chat pacing for development.

Use one worker, one replica and a writable persistent volume for `/state`. Rate-limit account creation, login and guest token issuance at the reverse proxy before exposing a long-running public demo. The eval endpoint is intentionally open. This simulation does not collect payment or dispatch food.

The food photos are generated illustrations of menu categories. The interface uses locally bundled DM Sans, Fraunces and Lucide assets with licenses in `static/`.

## AI usage log

| Date | Tool | Contribution and verification |
| --- | --- | --- |
| 25 Dec 2026 | OpenAI Codex | Used the supplied brief and dataset to design and implement the FastAPI service, MCP tools, rule-based Genie planner, UI, tests, evaluation script, deployment files and documentation. Ran pytest, a networked SDK client, Inspector CLI and Chromium checks. Fixed startup handling and the menu argument mismatch uncovered by testing. |
| 25 Dec 2026 | OpenAI image generation | Generated the six food illustrations in `static/food.png`. The app sources dish metadata and prices from the challenge dataset. |
| 25 Dec 2026 | OpenAI Codex | Reviewed the submission checklist and documented evaluator access, configuration, implementation status and data storage trade-offs. |
| 25 Dec 2026 | OpenAI Codex | Ported commerce, MCP and Genie to a Worker with D1, deployed it, and ran the browser flow and 40-intent evaluation against the public service. |
| 25 Dec 2026 | OpenAI Codex | Prepared the Vercel deployment, implemented the gateway and ran routing tests. |

Genie makes its own ordering decisions with local parsing and MCP tools. The evaluation cost measures runtime model calls, excluding development tools and image generation. The same coding assistant authored the implementation and evaluator. The sample scores are self-evaluation results.
