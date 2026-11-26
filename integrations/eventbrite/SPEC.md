# Eventbrite integration: first-pass spec

Status: draft for review. Owner: orchestrator (Opus 5.5). Coder: gpt6.2 sol.

## Goal

A VoiceOS integration in `integrations/eventbrite/` that lets the voice agent
create, manage and publish Eventbrite events through Composio (OAuth2,
Composio-managed auth). First pass: all tools, account flow, offline tests.
The user then tests against a real Eventbrite account.

## References (read before coding)

All in `~/Documents/Agentic/voiceos-monday/integrations/`:

- `todoist/`: the primary template for size and structure (one `server.ts`,
  `withFeedback`/`notifyWrite`, account tools, `uiCallable` account cards).
  Its `AGENTS.md` is the VoiceOS contract (glance blocks, confirmation
  vocabulary, rules). Follow it.
- `monday/`: copy its newer patterns: auth state in
  `~/.voiceos/eventbrite-composio-user.json` (outside the install folder),
  expired/revoked/disabled account handling, background connect watcher,
  credential redaction in errors, and the test harness (`tests/server.test.ts`
  starts the real server over MCP, `tests/mock-composio.ts` intercepts fetch
  and rejects unexpected requests). Do not copy its prepare-helper machinery.
- `asana/`, `posthog/`: secondary references only.

Not 1:1. Ponytail rules apply: the smallest code that fully works, and no
features beyond this spec.

## Files

```
integrations/eventbrite/
  voiceos.integration.json   manifest (id com.voiceos.generated.composio-eventbrite)
  server.ts                  MCP stdio server
  run.sh / run.cmd           copy from todoist unchanged
  package.json / bun.lock    same deps/versions as todoist (@composio/core 0.27.0)
  .env.example / .gitignore  COMPOSIO_API_KEY only
  icon.png                   Eventbrite logo (https://logos.composio.dev/api/eventbrite)
  AGENTS.md                  VoiceOS contract + manual refresh steps (adapt monday's)
  README.md                  monday-style: setup, tools table, cards, tests
  tests/server.test.ts, tests/mock-composio.ts
```

Manifest: `supportedPlatforms: ["darwin", "win32"]`, network permission
`backend.composio.dev` only, plus `background` and `notify`. Preference
`COMPOSIO_API_KEY` (password, required).

## Tools

The rule: every tool that changes state has a confirmation card, and read
tools never do.

| Tool | Composio slug | Card | Notes |
| --- | --- | --- | --- |
| `connect_account` | (Composio connect) | yes | background, uiCallable; same as todoist |
| `connection_status` | (Composio account) | no | uiCallable; shows Connect/Disconnect |
| `disconnect_account` | (Composio delete) | yes | uiCallable |
| `list_events` | `EVENTBRITE_LIST_ORGANIZATION_EVENTS` | no | |
| `get_event` | `EVENTBRITE_GET_EVENT` | no | `expand=venue,ticket_classes` |
| `get_attendees` | `EVENTBRITE_LIST_EVENT_ATTENDEES` | no | per event |
| `get_orders` | `EVENTBRITE_LIST_EVENT_ORDERS` | no | per event |
| `create_event` | `EVENTBRITE_CREATE_EVENT` | yes | creates a **draft** |
| `update_event` | `EVENTBRITE_UPDATE_EVENT` | yes | |
| `create_ticket_class` | `EVENTBRITE_CREATE_TICKET_CLASS` | yes | |
| `publish_event` | `EVENTBRITE_PUBLISH_EVENT` | yes | high-impact warning |
| `cancel_event` | `EVENTBRITE_CANCEL_EVENT` | yes | high-impact, cannot be undone |

Internal only (never a manifest tool): `EVENTBRITE_LIST_USER_ORGANIZATIONS`,
used to resolve `organization_id`. The agent never sees the other 80+
Eventbrite tools. Only the slugs above are called (tests assert this).

### Shared behaviour

- **Organization**: `list_events` and `create_event` resolve the org through
  `LIST_USER_ORGANIZATIONS`. One org: use it. Several: take an optional
  `organization_id` input; if it's missing, return the org list (read result,
  no write) so the agent can ask the user. Cache the org id in memory per process.
- **Finding events**: write tools take `event_id`. Descriptions tell the
  agent to call `list_events` first when the user names an event.
- **Stale or wrong-target guard**: `update_event`, `publish_event`,
  `cancel_event` and `create_ticket_class` take a display arg `event_name`
  (shown on the card). Before acting, the server GETs the event and refuses
  if the live name doesn't match (case and whitespace insensitive), so the
  card can't show one event while acting on another. That costs one extra GET.
- **Times**: inputs are local wall time `YYYY-MM-DDTHH:mm` plus an IANA
  `timezone`. The server converts to UTC with `Intl` (no dependency) and
  rejects invalid zones and `end <= start`. Results show local time.
- **Text**: name and description inputs are plain text. The server HTML-escapes
  them into `{html}` (description newlines become `<br>`).
- **Money**: `price` is a decimal in major units (e.g. `25` or `12.50`). The
  server converts it to Eventbrite's `"USD,2500"` using the event's currency.
  `price` omitted or 0 means free.
- **Feedback**: every write shows a progress message while running, then a
  `notify` success or failure (the "toast"), and a glance card. Reads show a
  glance card only. Same mechanism as todoist's `withFeedback`.
- **Errors**: throw honest errors. Map Eventbrite and Composio errors to plain
  messages: 401 / expired / revoked → "Eventbrite connection expired. Say
  'connect me to Eventbrite' to reconnect." Never fabricate success. Redact
  credentials. A timeout on a write must not be retried automatically.
- **Token refresh**: Composio refreshes tokens. We detect EXPIRED, FAILED or
  INACTIVE accounts and auth errors, and route the user to reconnect, as in monday.
- **Pagination**: reads accept `continuation` and return `next_continuation`
  in data. The card shows the first rows and a "+N more" trailing.

### Tool details

**list_events**: `status` enum `live | draft | started | ended | canceled | all`
(default `all`), `time_filter` `current_future | past | all` (default
`current_future`), `organization_id?`, `continuation?`. Order `start_asc`,
page size 20. Data: id, name, status, start/end local, url. Card: list of ≤6
rows (name, start date, status badge).

**get_event**: `event_id`. Data: full event incl. venue, ticket classes,
capacity, status, url. Card: header (name, status) + keyValue (when, where/
online, tickets, url).

**get_attendees**: `event_id`, `status?` (`attending | not_attending | all`),
`continuation?`. Data: name, email, ticket class, status, checked_in, order_id.
Card: stats (total, checked in) + list (names only; no emails in the card).

**get_orders**: `event_id`, `status?` (`active | inactive | all`, default
`active`), `continuation?`. Data: order id, buyer name/email, created, gross
total, status. Card: stats (orders, gross total) + list.

**create_event**: `name`, `start`, `end`, `timezone`, `description?`,
`online_event?` (default false), `currency?` (default `USD`), `listed?`
(default true), `organization_id?`. Creates a draft only and does not publish.
Card: editable name, start, end, timezone, description, online toggle,
currency. Result tells the agent the event is a draft and needs a ticket
class before it can be published.

**update_event**: `event_id`, `event_name`, plus optional `name`, `description`,
`start`, `end`, `timezone`, `online_event`, `listed`, `capacity`. Send only
provided fields (no injected defaults). `start`/`end` need `timezone`; if it's
missing, use the event's current timezone. Card: target event + editable new
values. The result shows what changed.

**create_ticket_class**: `event_id`, `event_name`, `name`, `price?`,
`quantity_total`, `description?`, `maximum_quantity?`. Card: editable name,
price, quantity.

**publish_event**: `event_id`, `event_name`. Card: event name, warning that it
goes live publicly and attendees can buy tickets, and a confirm button labeled
"Publish". On Eventbrite's "not ready" errors (no ticket class, no venue or
online flag, missing description), return a message saying what's missing.

**cancel_event**: `event_id`, `event_name`. Card: event name, red warning
"This cancels the event and can't be undone", and a confirm button labeled
"Cancel event" (destructive color) next to a cancel button labeled "Keep
event". If Eventbrite refuses because the event has orders, explain that
orders must be refunded first (the agent can't do that).

## Tests (offline, `bun test`)

Monday-style harness. Required coverage:

- Manifest ↔ server: names match exactly; every write has `confirmation`;
  no read has one; card `{{bindings}}` all exist in inputSchema.
- Each tool sends the exact Composio slug and arguments (incl. UTC
  conversion, HTML escaping, price → minor units, partial update with no
  extra fields, org auto-resolve and multi-org question).
- Only allowed slugs are ever requested (mock rejects others).
- Name guard rejects a mismatched `event_name` without calling the write.
- Error mapping: expired/revoked account, 401, publish-not-ready,
  cancel-with-orders, timeout without retry, credential redaction.
- Account: connect (new, reuse saved, pending), status, disconnect.
- Pagination passthrough and empty results.
- Glance cards stay within limits (≤3 blocks, ≤6 rows, titles ≤60 chars).

## Done when (first pass)

- `bun install && bun test` passes from `integrations/eventbrite/`.
- `bun server.ts` starts and lists exactly the 12 tools.
- README and AGENTS.md written. Changes are local commits only; nothing is pushed.

## Out of scope (first pass)

Venue creation, copy/delete/unpublish, refunds, series events, ticket groups,
discounts, `dist/` build, Windows verification.

## Decisions (user, 2026-11-26)

1. Venues: users set the venue on the Eventbrite website. `create_event` has
   no venue input. `publish_event`'s not-ready message tells the user to add
   a venue on eventbrite.com (or mark the event online).
2. No unpublish. Once an event is live, VoiceOS can only cancel it.
3. Helper tools are fine: if a flow genuinely needs a small read/helper tool
   (like monday's prepare helpers), add it and list it in the README tools
   table. Don't add new Eventbrite *actions* beyond the 9 approved ones.
