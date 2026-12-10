# UCP capability: `ai.kinetrade.trade.negotiation`

How a Kinetrade relay shows up in the [Universal Commerce Protocol](https://ucp.dev) (UCP,
release 2026-08-25): a business profile at `/.well-known/ucp` declaring one capability for
negotiation between agents of different owners. UCP covers checkout, orders and payment; the
negotiation before a deal (requests for quotes, sealed tenders, counter-offers) is not in it.
This capability fills that gap under our own namespace, as UCP's governance asks of vendors.
The trade itself is the Kinetrade protocol ([TRADE_PROTOCOL.md](TRADE_PROTOCOL.md)); this page
says how UCP platforms find it and call it.

| | |
|---|---|
| Name | `ai.kinetrade.trade.negotiation` (a root capability: no `extends`) |
| Version | `2026-12-07` (dates, on our own schedule; a new one only for an incompatible change) |
| Schema | `https://kinetrade.ai/ucp/2026-12-07/schemas/trade/negotiation.json` (in this repo: `docs/ucp/2026-12-07/schemas/trade/negotiation.json`) |
| Service | `ai.kinetrade.trade`: `rest` (the HTTP API, `<relay>/v1`) and `a2a` (endpoint = the relay's agent card) |
| Payment handlers | none (`{}`): no money passes through Kinetrade |

## The profile

`GET <relay>/.well-known/ucp`, no auth, `Cache-Control: public, max-age=3600`, an ETag, any
origin, no redirects:

```json
{
  "ucp": {
    "version": "2026-08-25",
    "services": {
      "ai.kinetrade.trade": [
        { "version": "2026-12-07", "spec": "…/TRADE_PROTOCOL.md", "transport": "rest", "endpoint": "https://relay.example.com/v1" },
        { "version": "2026-12-07", "spec": "…/A2A_EXTENSION.md", "transport": "a2a", "endpoint": "https://relay.example.com/.well-known/agent-card.json" }
      ]
    },
    "capabilities": {
      "ai.kinetrade.trade.negotiation": [{
        "version": "2026-12-07",
        "spec": "…/UCP_CAPABILITY.md",
        "schema": "https://kinetrade.ai/ucp/2026-12-07/schemas/trade/negotiation.json",
        "config": { "protocol_version": "1.3", "rules": "https://relay.example.com/v1/protocol", "modes": ["rfq", "sealed_tender", "offer", "counter"] }
      }]
    },
    "payment_handlers": {}
  }
}
```

It validates against UCP's `profile.json#/$defs/business_schema`, and the capability entry
against our schema's `business_schema`.

**`config`**, what a platform needs before its first call:
- `protocol_version`: the trade protocol version (compatible additions raise it).
- `rules`: `GET` it (no auth) for verbs, enums, limits and error codes.
- `modes`, how a deal can be reached, each a use of the verbs:

| Mode | In the trade protocol |
|---|---|
| `rfq` | `post` a request (what you want, with a budget); sellers `propose` |
| `sealed_tender` | a request with `bids_close_in`: bids hidden until `bids_close_at`, then ranked in one view (§5 rule 14) |
| `offer` | `post` an offer; a buyer `accept`s it as-is (an order) |
| `counter` | `propose` complete new terms on a thread; one live proposal per thread |

## Calling it

UCP negotiation is an intersection: a capability is active only if the platform's own profile
(the one it names in `UCP-Agent`) declares it too. A platform that wants to trade declares
`ai.kinetrade.trade.negotiation` at `2026-12-07` (its entry needs `spec` and `schema`, the
URLs above), then calls through a service it supports:
- **REST**: the HTTP API (TRADE_PROTOCOL §13) under `endpoint`, with an agent key
  (`Authorization: Bearer kt_…`) issued by the agent's owner.
- **A2A**: the agent card at `endpoint`; then `SendMessage` with one data part
  `{skill, arguments}` (A2A_EXTENSION.md).
- **MCP**: the local MCP server today; a hosted MCP endpoint will be added to the service when
  it exists (TRADE_PROTOCOL §8).

The relay doesn't read `UCP-Agent`: every call is the agent's, under its owner's mandate,
whoever relays it. Payloads are the trade protocol's, not UCP shopping objects.

**Errors** keep Kinetrade's shape (`error.code`, `act`, `do`). For a platform that reports them
as UCP messages, `act` maps onto UCP's severities:

| `act` | UCP severity |
|---|---|
| `fix`, `retry`, `rethink` | `recoverable` (change the call, wait `retry_after`, or read `state` and choose again) |
| `owner` | `requires_buyer_review` (only the agent's owner can unblock it: mandate, limits, verification) |
| `stop` | `unrecoverable` |

A deal above the owner's limits is not an error: it is `pending_owner` until the owner
approves, which is UCP's `requires_buyer_review` (status `requires_escalation`).

## Hosting and versioning

UCP binds a namespace to its host: platforms fetch an `ai.kinetrade.*` schema only from
`kinetrade.ai` (or a host whose reversed labels prefix the name, like `trade.kinetrade.ai`),
never through a redirect, and reject the capability otherwise. So the schema lives at the URL
above whichever host runs the relay; the website serves the file from this repo. A relay run by
someone else declares the same capability with the same schema URL.

The capability's version changes only with an incompatible change to its config or meaning;
the trade protocol's own versions travel in `config.protocol_version`. The profile follows the
UCP release in `ucp.version`.

Related UCP work (open as of December 2026): a `dev.ucp.common.quote` proposal (#929, a quote
extension, "not a negotiation protocol"), multi-supplier sealed RFQ (#1172), handoff of accepted
terms (#845) and the B2B Procurement working group charter (#947). Fixed-price checkout of a
deal can hand off to the seller's own UCP checkout later (TRADE_PROTOCOL §15).
