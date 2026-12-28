# Eventbrite integration: first-pass spec

Live verification status is in the [README](README.md#platform-and-setup).

## Goal

A VoiceOS integration in `integrations/eventbrite/` that lets the voice agent
create, manage and publish Eventbrite events through Composio (OAuth2,
Composio-managed auth). First pass: all tools, account flow, offline tests.

## References (read before coding)

All in `~/Documents/Agentic/voiceos-monday/integrations/`:

- `todoist/`: the primary template for size and structure (one `server.ts`,
  `withFeedback`/`notifyWrite`, account tools).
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
| `connect_account` | (Composio connect) | yes | background OAuth watcher |
| `connection_status` | (Composio account) | no | plain status blocks |
| `disconnect_account` | (Composio delete) | yes | voice-only |
| `list_events` | `EVENTBRITE_LIST_ORGANIZATION_EVENTS` | no | |
| `find_event` | `EVENTBRITE_LIST_ORGANIZATION_EVENTS` | no | search by name |
| `get_event` | `EVENTBRITE_GET_EVENT` | no | `expand=venue,ticket_classes` |
| `get_attendees` | `EVENTBRITE_LIST_EVENT_ATTENDEES` | no | per event |
| `get_orders` | `EVENTBRITE_LIST_EVENT_ORDERS` | no | per event |
| `create_event` | (organization lookup) | no | validates inputs and prepares the confirmation |
| `confirm_event_create` | `EVENTBRITE_CREATE_EVENT` | yes | creates a **draft** |
| `update_event` | `EVENTBRITE_GET_EVENT` | no | validates target and prepares the confirmation |
| `confirm_event_update` | `EVENTBRITE_UPDATE_EVENT` | yes | |
| `list_ticket_classes` | `EVENTBRITE_LIST_TICKET_CLASSES` | no | availability, IDs and names |
| `create_ticket_class` | `EVENTBRITE_GET_EVENT` | no | validates inputs and prepares the confirmation |
| `confirm_ticket_create` | Composio proxy | yes | Free, Paid or Donation |
| `update_ticket_class` | `EVENTBRITE_GET_EVENT`, `EVENTBRITE_LIST_TICKET_CLASSES` | no | validates target and prepares the confirmation |
| `confirm_ticket_update` | Composio proxy | yes | edit or hide a class |
| `publish_event` | `EVENTBRITE_GET_EVENT` | no | check tickets and venue |
| `confirm_event_publish` | `EVENTBRITE_PUBLISH_EVENT` | yes | high-impact warning |
| `unpublish_event` | `EVENTBRITE_LIST_EVENT_ORDERS` | no | check for active orders |
| `confirm_event_unpublish` | `EVENTBRITE_UNPUBLISH_EVENT` | yes | return to draft |
| `cancel_event` | `EVENTBRITE_LIST_EVENT_ORDERS` | no | check for active orders |
| `confirm_event_cancel` | `EVENTBRITE_CANCEL_EVENT` | yes | high-impact, cannot be undone |

Internal only (never a manifest tool): `EVENTBRITE_LIST_USER_ORGANIZATIONS`,
used to resolve `organization_id`. The server allowlists 11 Composio action slugs.

### Shared behaviour

- **Organization**: `list_events`, `find_event` and `create_event` resolve the org through
  `LIST_USER_ORGANIZATIONS`. A lone organization is selected automatically.
  An explicit `organization_id` always wins, even with `change_organization: true`.
  Saving the choice is best-effort. Without an ID, reuse the saved organization
  while available, or return choices if it disappears or the user asks to switch.
  Once verified, the saved choice is cached for that account. Switching accounts,
  requesting organization choices, or a failed action targeting the cached organization
  triggers a fresh lookup. Disconnect clears the selection.
- **Finding events**: `find_event` returns exact names first, then names containing the query.
  For a vague reference, the agent may reuse the event the user is working on.
- **Stale or wrong-target guard**: `update_event`, `publish_event`,
  `unpublish_event`, `cancel_event`, and both ticket writes take `event_id` and a display arg
  `event_name`. The server reads the event and compares the live name,
  ignoring case and whitespace differences. `confirm_event_update` rechecks the
  target stored in the reviewed draft before writing.
- **Times**: inputs accept local wall time as `Dec 20, 2026 7:00 PM` or `YYYY-MM-DDTHH:mm` with an IANA
  `timezone`. The server converts to UTC with `Intl` (no dependency) and
  rejects invalid zones and `end <= start`. Confirmation cards show a
  formatted local range. Results show local time.
- **Event previews**: preparation tools return model-readable JSON without
  confirmation, progress, or notifications. The write tools compare the
  submitted preview to the stored one and consume its draft ID before writing.
  Drafts expire after 15 minutes or on server restart.
- **Text**: name and description inputs are plain text. The server HTML-escapes
  them into `{html}` (description newlines become `<br>`).
- **Money**: `price` is a decimal in major units (e.g. `25` or `12.50`). The
  server converts it to Eventbrite's `"USD,2500"` using the event's currency.
  Paid tickets require a positive price.
- **Feedback**: every write shows progress and returns a card result. List and detail reads show a glance card. Search and preparation return data only. Same mechanism as todoist's `withFeedback`.
- **Errors**: throw honest errors. Map Eventbrite and Composio errors to plain
  messages: 401 / expired / revoked → "Eventbrite connection expired. Say
  'connect me to Eventbrite' to reconnect." Never fabricate success. Redact
  credentials. A timeout on a write must not be retried automatically.
- **Token refresh**: Composio refreshes tokens. We detect EXPIRED, FAILED or
  INACTIVE accounts and auth errors, and route the user to reconnect, as in monday.
- **Pagination**: paged listings such as `list_events` accept `continuation` and return `next_continuation`
  in data. If Eventbrite reports `has_more_items: true` without a continuation
  cursor, the read fails. An incomplete order scan cannot open an unpublish or cancellation card.
  The card shows the first rows and a "+N more" trailing.

### Tool details

**list_events**: `status` enum `live | draft | started | ended | canceled | all`
(default `all`), `time_filter` `current_future | past | all` (default
`current_future`), `organization_id?`, `continuation?`. Order `start_asc`,
page size 20. Data: id, name, status, start/end local, url. Card: list of ≤6
rows (name, start date, status badge).

**get_event**: `event_id`. Data: full event incl. venue, ticket classes,
capacity, status, url. Card: header (name, status) + keyValue (when, where/
online, tickets, url).

**get_attendees** takes `event_id`, optional `name` and optional `status` (`attending | not_attending | all`).
Returns `total`, `checked_in`, `checked_in_complete`, and a message. Only a named lookup
adds `matches` (name and checked-in flag only) and `matches_complete` for the agent.
Match first or full names ignoring case and extra whitespace across the same pages.
Never return emails. Keep the card and totals independent of the name filter.
Ask for clarification on multiple matches. Missing names or a truncated scan make
the search incomplete, so an empty result cannot establish absence.

**get_orders** takes `event_id` and optional `status` (`active | inactive | all`, default
`active`). Returns `total`, `gross` (amount by currency), `gross_complete`, and a message.

Both tools use the first page's total and scan up to 20 pages with the same filter.
If more pages remain, the card and message show the scanned check-ins or amount
as a lower bound. A repeated cursor stops the scan with an error. Missing gross
amounts make the amount unavailable. For individual orders, use Eventbrite on the web.

**create_event**: `name`, `start`, `end`, `timezone`, `description?`,
`online_event?` (default false), `currency?` (default `USD`), `listed?`
(default true), `organization_id?`. Validates times and resolves the
organization. Returns `confirm_event_create_arguments` or organization choices.

**confirm_event_create**: `draft_id`, `preview`, `name`, and `description?`. Pass the
prepared arguments unchanged to open the card. Name and description are
editable. When, Format, Visibility, and Currency are read-only. Creates an
Eventbrite draft and returns its edit link. An in-person event can publish with the venue to be announced.

**update_event**: `event_id`, `event_name`, plus optional `name`, `description`,
`start`, `end`, `timezone`, `online_event`, `listed`, `capacity` (minimum 1). Send only
requested fields. Uses the current event timezone for start or end when the
request omits it. Returns `confirm_event_update_arguments`.

**confirm_event_update**: `draft_id` and `preview`. Pass the prepared arguments
unchanged to open the card. The card shows the target event and only the
requested changes (name, description, time, format, visibility, capacity),
all read-only. To add or revise a change, prepare again with only the new
change: the server merges it into the newest unconfirmed update card for the
same event from the last 10 minutes and retires that card. (VoiceOS aborts the
paused turn on a spoken revision, so the agent cannot rely on the old
`draft_id`; `replaces_draft_id` still works when it has it.) `start_fresh: true`
drops pending cards, and confirming an update clears the event's other cards. The server writes the drafted values, verifies the target again, and
reports the updated fields. The preview warns if capacity falls below tickets sold or a live schedule change affects existing ticket holders.

**create_ticket_class** takes the event ID and name, ticket name, type and quantity,
validates them, and returns `confirm_ticket_create_arguments` (`draft_id`, `preview`,
name, description). **confirm_ticket_create** shows the card: only name and description
are editable. The price is formatted in the event currency ("$25.00"). Optional rows for
sales dates and per-order limits appear when set.

**update_ticket_class** takes the event and class IDs and names, validates the changes,
and returns `confirm_ticket_update_arguments`. **confirm_ticket_update** shows the card:
both targets, and each requested change as before → after ("Quantity 10 → 8",
"Price $20.00 → $25.00"). If tickets were sold, the card says how many and that buyers keep
what they paid. To revise it, cancel and call update_ticket_class again
with all changes. For a deletion request, offer to hide the class with
`visibility: Hidden` and wait for the user to agree.

**publish_event** checks the event ID and name and requires at least one ticket class.
Use the ticket list if the expansion is missing. A pending in-person venue is allowed.
The draft result, event details and successful publish include the edit link while the venue is pending.

**confirm_event_publish** requires the single-use draft and reviewed preview. Show the
event name and date, the go-live and ticket availability warning and a read-only TBA warning only for
in-person events without a venue. Recheck the target, date, tickets and TBA state
before publishing. Explain any provider rejection and link to the editor for venue errors.

**unpublish_event** and **cancel_event** take the event ID and name. Each checks all order pages
with `status: "active"` until it finds an order, then returns refund guidance and the event
edit link. Otherwise it returns a single-use draft with the event name and date.

**confirm_event_unpublish** and **confirm_event_cancel** take the reviewed `draft_id` and `preview`.
Both cards show the event name and local date. Unpublish warns that ticket sales stop.
Cancel warns that cancellation is irreversible. The server rechecks the name and date
before writing and gives refund guidance if new orders block the action.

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
- `bun server.ts` starts and lists exactly the 23 tools.
- README and AGENTS.md written. Changes are local commits only; nothing is pushed.

## Out of scope (first pass)

Venue creation, copy/delete, refunds, series events, ticket groups,
discounts, `dist/` build, Windows verification.

## Decisions (user, 2026-11-26)

1. Venues: users set the venue on the Eventbrite website. `create_event` has
   no venue input. If Eventbrite returns `NO_VENUE`, the error message asks the user to add
   a venue on eventbrite.com (or mark the event online).
2. Unpublish is allowed while the event has no orders. It returns the event to draft and stops ticket sales. If orders block unpublishing, refund them before unpublishing.
3. Helper tools are fine: if a flow genuinely needs a small read/helper tool
   (like monday's prepare helpers), add it and list it in the README tools
   table. Don't add new Eventbrite *actions* beyond the 11 allowlisted slugs.
4. Times are read-only on create and update confirmation cards. Ask by voice
   to change a time and prepare a new preview before confirming. Update cards
   list only the requested changes, read-only, like Todoist's update cards.
5. Ticket creation and updates each use one confirmed tool. The VoiceOS cloud
   agent skips ticket preparation steps, so its schema check rejects a write that
   expects prepared arguments.
6. Composio's ticket write actions strip `donation` and `hidden`. Use
   `composio.tools.proxyExecute` only for `POST /v3/events/{id}/ticket_classes/`
   (create) and `POST /v3/events/{id}/ticket_classes/{class_id}/` (update).
   Both paths require the `/v3` prefix.
7. For a $0 ticket, use Free and send `free: true`. Switching from Paid to
   Free or Donation clears the old price with `cost: "<CUR>,0"`. Switching
   from Donation to Paid or Free sends `donation: false` and `quantity_total`.
8. Ticket sales dates accept `Dec 11, 2026 8:00 PM` or `YYYY-MM-DDTHH:mm`
   in the event timezone. On creation, sales end defaults to the event start.
   The per-order maximum is sent as `maximum_quantity`. Total quantity cannot
   drop below the number already sold.
9. All three account tools (`connect_account`, `connection_status`, and
   `disconnect_account`) are voice-only and omit `uiCallable`.
10. The VoiceOS cloud agent calls the natural verb first. `create_event`,
    `update_event`, `publish_event`, `unpublish_event`, and `cancel_event` prepare a draft without opening a card.
    Only the corresponding `confirm_event_*` tool opens the card and writes.
11. Connect and disconnect send result notifications. Pending authorization keeps
    its background watcher. Event and ticket writes report success or failure
    on the card without a toast.
