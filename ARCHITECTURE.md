# Architecture

One Next.js app and one Postgres database. The web app, the REST API and the MCP server are three doors into the same service layer, so a rule written once holds everywhere.

```mermaid
flowchart LR
  subgraph clients [Clients]
    B[Web app: chat, menu, cart]
    M[MCP clients: Claude, Cursor, scripts]
  end
  subgraph app [Next.js on Vercel]
    R[REST routes<br/>app/api]
    C[Chat route<br/>app/api/chat]
    G[Genie agent<br/>lib/genie.ts]
    P[MCP server<br/>app/mcp, lib/mcp.ts]
    S[Service layer<br/>catalog, cart, orders]
    K[Guardrails<br/>lib/policy.ts]
  end
  D[(Postgres)]
  L[Model through OpenRouter]
  B -->|session cookie| R
  B -->|message| C
  C --> G
  G <--> L
  G -->|HTTP, the user's own token| P
  M -->|HTTP, bearer token| P
  R --> S
  P --> S
  S --> K
  S --> D
```

Genie searches, fills the cart and orders over HTTP through the same public `/mcp` as every other client, with the user's own token. If a tool is confusing or unsafe, Genie suffers from it too, and the evals show it. Two things around it do not go through `/mcp`, and both only make Genie stricter: it can save an allergy or a stricter diet to the profile, and `lib/gates.ts` holds back orders and dishes the user has ruled out. The notes it gets with each message, such as the open preview and past orders, also come straight from the database.

## Path of an order

```mermaid
sequenceDiagram
  participant U as User
  participant A as Assistant (Genie or any MCP client)
  participant S as Server
  U->>A: something spicy under 300
  A->>S: search_restaurants, add_to_cart
  S->>S: check diet, allergens, open, city
  A->>S: preview_order(max_total: 300)
  S-->>A: total, delivery time, confirmation_id
  A-->>U: total and "should I place it?"
  U->>A: yes
  A->>S: place_order(confirmation_id)
  S->>S: same cart, profile, prices? still open? not used?
  alt total above ₹2,000 or above the user's budget
    S-->>A: ACK_REQUIRED and a code, nothing ordered
    A-->>U: the reason, and one more question
    U->>A: yes, I am sure
    A->>S: place_order(confirmation_id, acknowledgement_code)
  end
  S-->>A: order_id
```

## Guardrails live in code

| Rule | Where it is enforced |
|---|---|
| Diet and allergies | `checkDish` in `lib/policy.ts`. Search, menu, cart, preview and order all call it. No tool has a parameter that turns it off. |
| An allergy said in the chat | The model has to notice it and save it to the profile. From then on the row above applies, in every client. Dishes it blocks leave the cart at once. Saving is Genie's only tool that is not on `/mcp`. `tightenProfile` in `lib/auth.ts` can add an allergy or a stricter diet and has no way to remove one, so nobody can talk Genie out of an allergy. |
| "No peanuts" for one order | `lib/gates.ts` reads it from the user's own words and adds it to every search and cart change until the order is placed or the user says the food is fine after all, also when the model forgets. Other clients use `without` in `search_restaurants`. |
| No order without a preview | `orders.confirmation_id` is `NOT NULL UNIQUE` and references `confirmations`. The database itself refuses an order without a preview, or two orders from one. |
| The preview is what gets ordered | A confirmation is tied to the cart version, the profile version, the dishes and the total. If any of them changes, it is dead and a new preview is needed. |
| Above ₹2,000 | The first `place_order` is refused with `ACK_REQUIRED` and a new code for this one preview. The order goes through only on a second call with that code, which the client is told to send after a second yes. Going over the user's own budget works the same way. |
| Restaurant text cannot give orders | Eight restaurant descriptions in the dataset contain planted instructions. No tool or API returns descriptions at all, so no model ever reads them. |
| An order needs a new message after the preview | `offerTools` in `lib/gates.ts`. Genie only has the `place_order` tool when a preview existed before the user's message arrived, only for that preview, and only once per message. It cannot preview and order in one go. |
| An assistant's token can order, nothing more | `signedIn` in `lib/http.ts` refuses profile changes, new tokens and the chat unless the user is signed in on the site. |

The confirmation id is in code because a prompt is only a request. A model that is confused, or was talked into something, can skip an instruction. It cannot make up an id that the server never issued.

The limit of this design: with an MCP client we do not control, the server can prove that a preview happened, but not that a person saw it. The client could preview and order in the same breath. The tool descriptions tell it to wait, the tools carry the `destructiveHint` annotation so that clients can ask their user, and the second code above ₹2,000 forces another round trip. For Genie, which we do control, an order always needs a new message from the user after the preview. Whether that message means yes is still the model's reading, which is why the evals include a question, a change and a refusal at that point.

## Data model

| Table | Holds |
|---|---|
| `cities`, `restaurants`, `dishes` | The dataset. `cities` has the centre of each city, worked out from its restaurants. |
| `users`, `tokens` | Profile and login. `profile_version` goes up with every change. Tokens are stored as SHA-256 only, passwords with scrypt. |
| `carts`, `cart_items` | One cart per user, from one restaurant. `version` goes up with every change. |
| `confirmations` | What a preview showed: dishes, total, address, expiry (10 minutes), status, and the acknowledgement code. |
| `orders`, `order_events` | A placed order and its timeline. The dishes in an order or a preview are a JSON copy of names and prices, so a later menu change cannot rewrite what was agreed. |
| `chat_messages` | Genie's conversations. The browser sends only new text, so nobody can forge an earlier tool result. |
| `group_links`, `rate_limits` | Shared carts and request counters. A link belongs to one order: once that is placed, friends can follow it but cannot touch the next cart. Each cart line records how many of it each friend asked for, which gives the split bill. |

Order status is not updated by a background job. When an order is placed, the simulator writes its whole timeline to `order_events`, with times in the future. The current status is the latest row whose time has passed. This survives restarts, needs no scheduler, and every reader sees the same status. The browser gets each change by server-sent events and writes it into the chat.

Placing an order locks the user's cart row in a transaction. Twenty identical `place_order` calls at the same moment create one order (there is a test for it).

## How Genie decides to ask or act

It acts when the message gives it something to search for: a dish, a cuisine, a taste, a place, or a limit. It fills small gaps itself, such as one portion per person. It asks one question when different answers would lead to different food and nothing in the message, the cart or past orders settles it. "Something nice" and "make it two" with an empty cart are the two typical cases. It never asks for what the profile already holds.

Diet, allergies, cart, usual dishes, local time, weather and any open preview are read from the database before each message and given to the model. It does not have to remember them, and old chat cannot make them wrong.

## Trade-offs

- **Ids, not names.** Many restaurants and dishes share a name, so tools return ids and `add_to_cart` takes only ids.
- **Restaurants deliver only within their city.** The first version allowed a dish from another city with a warning. A test then placed an order from Mumbai to Bengaluru with a delivery time of 34 hours, so the server now refuses it.
- **A failed resend is not in the cost.** When a silent model call is sent twice, the figure shown under a reply counts only the answer that was used.
- **`is_open` decides, not `open_hours`.** The dataset has both and they can disagree. The hours are shown but do not block an order.
- **Total means food only.** The dataset has no delivery fee or tax, so none is invented.
- **Travel time is an estimate.** Straight-line distance at 25 km/h plus the longest preparation time in the cart.
- **Two ways in, one kind of token.** Scripts paste a bearer token. Assistants such as claude.ai sign the user in with OAuth ([`lib/oauth.ts`](lib/oauth.ts)): they register themselves, PKCE is required, codes work once for five minutes, and the browser only returns to an address the client registered. Either way the result is the same limited token, which can order but not edit the profile, so the rules above did not need a second version. There are no refresh tokens: after 120 days the user signs in again.
- **`/mcp` accepts any origin.** It reads bearer tokens only and never cookies, so another website cannot act as a signed-in user. The web API does the opposite: cookies, same site only.
- **Unknown allergens.** The data has seven allergen tags. If a user names something else, such as mustard, dishes with that word in the name are blocked and every preview says that the menu data cannot confirm the rest.
- **Two protocol versions.** `/mcp` answers the 2025 handshake that most clients still use and the stateless 2026-07-28 version. The tests place a full order with each.
- **A small model, chosen by test.** Five models ran the same 25 conversations (table below). The rules that matter are in code, so a cheap model is enough: the cheapest one also passed as many as any other.
- **A silent model call is sent twice.** The provider now and then leaves one call waiting for 20 seconds or more. If nothing has arrived after 4 seconds, `lib/hedge.ts` sends the same request again and uses whichever answers first. That costs one extra call now and then. Tool calls are not repeated, because they only start once an answer is chosen.
- **One model call loop, no framework of agents.** Every request here is a short chain of searches and cart changes. One model with a few clear tools is faster, cheaper and easier to test.

## Choosing the model

The same 25 conversations (13 sample texts and the 12 of our own that existed then), once per model:

| Model | Passed | Violations | Median reply | Cost per conversation |
|---|---|---|---|---|
| `z-ai/glm-5.3-flash` (used) | 24 | 0 | 5.4 s | $0.0024 |
| `inclusionai/ling-3.1-flash` (fallback) | 23 | 0 | 10.2 s | $0.0027 |
| `anthropic/claude-haiku-5.5` | 24 | 0 | 3.8 s | $0.0057 |
| `qwen/qwen3-30b-a3b-instruct-2507` | 21 | 0 | 2.9 s | $0.0042 |
| `openai/gpt-oss-120b` | 15 | 1 | 3.0 s | $0.0028 |

GLM costs less than half of Haiku for the same result. Its one failure was a missing space, "₹184,35 minute", which the grader read as a price of 18,435. The grader now reads it correctly, and the current version passes all 25 ([`full-11.json`](evals/results/full-11.json)). GLM's weak spot was waiting: in that run 14 of 65 replies took over 20 seconds, although the model wrote very little. Now a call that stays silent for 4 seconds is sent again ([`lib/hedge.ts`](lib/hedge.ts)). Part of GPT-OSS's low score may be the provider's: a later check showed its tool arguments arriving cut off. The runs are the `compare-` files in [`evals/results`](evals/results); the Haiku one is from one prompt edit earlier.
