# Eventbrite integration — 1.0.0

Full setup, usage, troubleshooting, and testing guide: [docs/index.md](docs/index.md).

## Platform and setup

The manifest targets macOS and Windows with `run.sh` and `run.cmd`. Live VoiceOS verification is pending.

Enter your Composio project’s `COMPOSIO_API_KEY` in VoiceOS’s Eventbrite integration settings. Say “connect me to Eventbrite,” approve the confirmation, and finish OAuth in your browser. Say “show my Eventbrite connection” to check the link. Composio manages OAuth tokens. The integration stores its user ID and connection references in `~/.voiceos/eventbrite-composio-user.json`.

## Tools

| VoiceOS tool | Composio action | Purpose |
| --- | --- | --- |
| `connect_account` | Account authorization | Open or verify the OAuth connection |
| `connection_status` | Account lookup | Show connection status and account controls |
| `disconnect_account` | Account deletion | Remove the integration’s Eventbrite connection |
| `list_events` | `EVENTBRITE_LIST_ORGANIZATION_EVENTS` | Browse or find events by name |
| `get_event` | `EVENTBRITE_GET_EVENT` | Read event details, venue, and ticket classes |
| `get_attendees` | `EVENTBRITE_LIST_EVENT_ATTENDEES` | Read attendees and check-ins |
| `get_orders` | `EVENTBRITE_LIST_EVENT_ORDERS` | Read ticket orders and totals |
| `prepare_create_event` | Internal organization lookup when needed | Validate and prepare the create card |
| `create_event` | `EVENTBRITE_CREATE_EVENT` | Create a draft |
| `prepare_update_event` | `EVENTBRITE_GET_EVENT` | Validate the target and prepare the update card |
| `update_event` | `EVENTBRITE_UPDATE_EVENT` | Change selected event fields |
| `create_ticket_class` | `EVENTBRITE_CREATE_TICKET_CLASS` | Add a paid or free ticket class |
| `publish_event` | `EVENTBRITE_PUBLISH_EVENT` | Publish an event for ticket sales |
| `cancel_event` | `EVENTBRITE_CANCEL_EVENT` | Cancel an event permanently |
| Internal organization lookup | `EVENTBRITE_LIST_USER_ORGANIZATIONS` | Resolve the organization for listing or creating events |

The server can execute only the 10 allowlisted Composio action slugs in the table. Account tools use Composio’s separate OAuth and connected-account APIs. Organization lookup runs internally, and the integration asks you to choose if multiple organizations are available.

## Confirmation cards

Writes use native confirmation cards, show progress, and send a result notification. Reads show glance cards without confirmation. Preparation tools return the arguments for the create and update cards. Those cards show formatted local times. The create card keeps name and description editable. The update card lists only the requested changes; ask by voice to add or revise one. Event updates, ticket creation, publishing, and cancellation verify the displayed event name before writing.

Create a draft, add a ticket class, and then publish. Set a venue on eventbrite.com for in-person events. The Publish card warns about going live and enabling ticket sales. The Cancel card warns that cancellation is irreversible. If Eventbrite blocks cancellation because the event has orders, refund them on eventbrite.com first. [Eventbrite API reference](https://www.eventbrite.com/platform/new/api)

## Automated tests

From `integrations/eventbrite/`, run:

```sh
bun install
bun test
```

The tests run the MCP server and real Composio SDK with offline fixtures. They cover manifest and card bindings, account flows, exact action payloads and allowlisting, pagination and glance limits, time and price conversion, stale event names, provider errors, notifications, and single-attempt writes on timeout. See [AGENTS.md](AGENTS.md) for the manual VoiceOS checks.
