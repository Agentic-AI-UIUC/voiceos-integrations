# Eventbrite integration — 1.0.0

Full setup, usage, troubleshooting, and testing guide: [docs/index.md](docs/index.md).

## Platform and setup

The manifest targets macOS and Windows with `run.sh` and `run.cmd`. Live VoiceOS checks covered connection, event listing, details, creation and updates, plus ticket listing, creation, updates, hiding and type changes. Publishing, unpublishing, cancellation, and orders and attendees with real data still need live checks.

Enter your Composio project’s `COMPOSIO_API_KEY` in VoiceOS’s Eventbrite integration settings. Say “connect me to Eventbrite,” approve the confirmation, and finish OAuth in your browser. Say “show my Eventbrite connection” to check the link. Composio manages OAuth tokens. The integration stores its user ID and connection references in `~/.voiceos/eventbrite-composio-user.json`.

## Tools

VoiceOS exposes 23 tools: 15 user-facing tools and eight lookup or confirmation helpers.

| VoiceOS tool | Composio action | Purpose |
| --- | --- | --- |
| `connect_account` | Account authorization | Open or verify the OAuth connection |
| `connection_status` | Account lookup | Show connection status |
| `disconnect_account` | Account deletion | Remove the integration’s Eventbrite connection |
| `list_events` | `EVENTBRITE_LIST_ORGANIZATION_EVENTS` | Browse events |
| `find_event` | `EVENTBRITE_LIST_ORGANIZATION_EVENTS` | Find exact names first, then names containing the query |
| `get_event` | `EVENTBRITE_GET_EVENT` | Read event details, venue, and ticket classes |
| `get_attendees` | `EVENTBRITE_LIST_EVENT_ATTENDEES` | Count registrations and check-ins or look up a person by name |
| `get_orders` | `EVENTBRITE_LIST_EVENT_ORDERS` | Show the order count and gross by currency |
| `create_event` | Internal organization lookup when needed | Validate and prepare the create card |
| `confirm_event_create` | `EVENTBRITE_CREATE_EVENT` | Create a draft |
| `update_event` | `EVENTBRITE_GET_EVENT` | Validate the target and prepare the update card |
| `confirm_event_update` | `EVENTBRITE_UPDATE_EVENT` | Change selected event fields |
| `list_ticket_classes` | `EVENTBRITE_LIST_TICKET_CLASSES` | Read ticket types, availability, and sales |
| `create_ticket_class` | `EVENTBRITE_GET_EVENT` | Validate and prepare the ticket card with a formatted price |
| `confirm_ticket_create` | Composio proxy | Add a Free, Paid, or Donation ticket class |
| `update_ticket_class` | `EVENTBRITE_GET_EVENT`, `EVENTBRITE_LIST_TICKET_CLASSES` | Validate and prepare the update card with each change as before → after |
| `confirm_ticket_update` | Composio proxy | Edit a class, switch its type, or change visibility |
| `publish_event` | `EVENTBRITE_GET_EVENT` | Check tickets and prepare the venue warning |
| `confirm_event_publish` | `EVENTBRITE_PUBLISH_EVENT` | Publish an event for ticket sales |
| `unpublish_event` | `EVENTBRITE_LIST_EVENT_ORDERS` | Check for orders before opening the unpublish card |
| `confirm_event_unpublish` | `EVENTBRITE_UNPUBLISH_EVENT` | Return an event without orders to draft |
| `cancel_event` | `EVENTBRITE_LIST_EVENT_ORDERS` | Check for orders before opening the cancel card |
| `confirm_event_cancel` | `EVENTBRITE_CANCEL_EVENT` | Cancel an event permanently |
| Internal organization lookup | `EVENTBRITE_LIST_USER_ORGANIZATIONS` | Resolve the organization for listing or creating events |

The server can execute only the 11 allowlisted Composio action slugs in the table. Account tools use Composio’s separate OAuth and connected-account APIs. VoiceOS remembers your organization until you disconnect. Ask for “the other org” to choose again.

Attendee cards always show totals. Only a first or full name lookup sends matching names and check-in statuses to the voice agent. Emails stay out. Searches scan up to 20 pages and flag incomplete results.

## Confirmation cards

Writes show progress and return a result on the confirmation card. Only account connection and disconnection send notifications. Event creation and updates use preparation tools to format local times for review. Ticket creation and updates each open a confirmation card directly. On create cards, edit the name and description. Other ticket rows are read-only and optional rows appear only when set. Event updates warn about capacity below sales or a live schedule change affecting ticket holders. Ticket updates show the reviewed sold count and stop if it changes. If asked to delete a ticket class, the agent offers to hide it.

Create a draft, add a ticket class, and then publish. An in-person event can publish with its venue to be announced. The Publish card warns about going live, ticket availability based on sales settings and any venue still to be announced. The draft, event details and published result link to the editor while the venue is pending. The Cancel card warns that cancellation is irreversible. If the event has active orders, VoiceOS gives you the edit link to refund them without opening an unpublish or cancel card. [Eventbrite API reference](https://www.eventbrite.com/platform/new/api)

## Automated tests

From `integrations/eventbrite/`, run:

```sh
bun install
bun test
```

The tests run the MCP server and real Composio SDK with offline fixtures. They cover manifest and card bindings, account flows, exact action payloads and allowlisting, pagination and glance limits, time and price conversion, stale event names, provider errors, notifications, and single-attempt writes on timeout. See [AGENTS.md](AGENTS.md) for the manual VoiceOS checks.
