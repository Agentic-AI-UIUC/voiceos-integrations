---
title: Eventbrite
sidebar_label: Eventbrite
description: Create, manage, and publish Eventbrite events from VoiceOS through Composio OAuth2.
---

# Eventbrite

Lets the VoiceOS agent create, update, publish, unpublish, and cancel Eventbrite events,
list, create, update, and hide ticket classes, and read event details, registration and check-in counts, and order totals. Requests go
through Composio, which holds the Eventbrite OAuth2 token. The integration
never sees the token.

For the tool list, see the [README](../README.md). For the VoiceOS contract and
the refresh procedure, see [AGENTS.md](../AGENTS.md).

## Setup

1. **Composio key.** In the [Composio dashboard](https://app.composio.dev),
   copy your project API key.
2. **Install.** In VoiceOS, go to Dashboard → Agent → Integration Studio → My
   Integrations → **Install from folder**, then pick `integrations/eventbrite/`.
3. **Settings.** Paste the key into the Eventbrite integration's
   `COMPOSIO_API_KEY` field.
4. **Connect.** Say "connect me to Eventbrite", approve the card, and finish
   signing in on the Eventbrite page that opens. VoiceOS sends a notification
   when the connection is ready. Say "show my Eventbrite connection" to check
   its status.

The integration saves its Composio user ID and connection ID in
`~/.voiceos/eventbrite-composio-user.json`. That file lives outside the install
folder, so reinstalling keeps the connection.

## Everyday use

Eventbrite won't publish an event without a ticket class, so the order is:
create a draft, add a ticket class, then publish.

| Say something like | Tool | Card |
| --- | --- | --- |
| "What events do I have coming up?" | `list_events` | none |
| "Find my printmaking workshop" | `find_event` | none |
| "Show me the details for the printmaking workshop" | `get_event` | none |
| "How many people registered for the printmaking workshop?" | `get_attendees` | none |
| "Did Jamie Park check in?" | `get_attendees` | none |
| "How many orders does it have?" | `get_orders` | none |
| "Create an event called Printmaking Workshop on December 5 from 6:30 to 8 pm Chicago time" | `create_event` → `confirm_event_create` | editable name and description, formatted time |
| "Add a 25 dollar general admission ticket with 30 spots" | `create_ticket_class` → `confirm_ticket_create` | editable name and description, formatted price |
| "How many general admission tickets are left?" | `list_ticket_classes` | none |
| "Hide general admission" | `update_ticket_class` → `confirm_ticket_update` | each requested change as before → after |
| "Move it to 7 pm" / "Rename it to Holiday Printmaking" | `update_event` → `confirm_event_update` | lists only the requested changes |
| "Publish the printmaking workshop" | `publish_event` → `confirm_event_publish` | warning |
| "Undo that publish" | `unpublish_event` → `confirm_event_unpublish` | stops sales and returns the event to draft |
| "Cancel the printmaking workshop" | `cancel_event` → `confirm_event_cancel` | strong warning |

Notes:

- **Event names** match exactly first, then by partial name. For a vague reference
  like "that workshop", the agent can reuse the event you are working on.
- **Times** are local wall time plus a timezone such as `America/Chicago`.
  The server converts them to UTC and handles daylight saving. A time that
  happens twice on the night clocks fall back is rejected, so pick another time.
  Say the revised time to get a new confirmation card before approving.
- **Attendees and orders** show aggregate totals. If more than 20 pages are available, check-ins and gross amounts are reported as lower bounds. Ask about a person by first or full name for a spoken answer. Only matches go to the agent, without emails. If several people match, give the full name. VoiceOS tells you if the search was incomplete. Check individual orders on Eventbrite.
- **Prices** are in major units, so `25` means 25.00 in the event's currency.
  Choose Free for a $0 ticket or Donation for a ticket without a fixed price.
- **Venues** are set on eventbrite.com. You can publish with the venue to be announced and add it later using the edit link in the draft result, event details or publish result.
- **Listed and online** settings on an existing event change by voice only.
  The update card shows the requested settings and warns if a live time change affects ticket holders or capacity falls below tickets sold. Capacity must be at least 1.
- **Unpublishing** returns an event without orders to draft. If it has active orders,
  VoiceOS gives you the event edit link and refund instructions instead of opening the confirmation card.
- **Multiple organizations**: if your account has several, the agent asks which
  one to use and remembers the choice until you disconnect. Say “use the other org” to switch.

## Confirmation cards

Every action that changes something shows a card first. Reads never do.

- The event create card lets you edit the name and description. Times appear as
  formatted local ranges and change by voice.
- The event update card lists only the changes you asked for. To add or revise one,
  say it ("also change the description"), and a new card shows every pending
  change. The previous card stops working. If you cancel a card and then ask
  for a different change, the agent starts fresh; if an old change ever shows
  up again, cancel and say "start over".
- Ticket creation and updates each open one card. On create, edit the name
  and description. Other rows are read-only and optional rows appear when set.
  On update, review only the requested changes. Cancel and ask again to revise
  either card. If another ticket sells before an update, review the new count and confirm again. If you ask to delete a class, the agent offers to hide it.
- Update, ticket, publish, unpublish, and cancel cards show the event name. Before
  acting, the server checks that the event ID still has that name and stops
  if it doesn't. This guards against acting on the wrong event.
- Publish requires at least one ticket class. It warns that tickets go on sale and tells you if attendees will see TBA for the venue. Cancel warns
  that it can't be undone, and its buttons are **Keep event** and
  **Cancel event**. VoiceOS checks for active orders before opening that card.

VoiceOS shows progress during a write and the result on the card. Only connecting and disconnecting send notifications.

## Troubleshooting

| Message | What to do |
| --- | --- |
| "Eventbrite connection expired…" | Say "connect me to Eventbrite". Composio refreshes tokens on its own, so this means the access was revoked or expired for good. |
| "Finish authorizing Eventbrite in your browser…" | Complete the Eventbrite sign-in page, then ask for the connection status. |
| "Add at least one ticket class before publishing." | Add a ticket class, then publish again. |
| "Complete tax settings before publishing." | Open **Edit on Eventbrite**, complete the event’s tax settings, then ask VoiceOS to publish again. |
| "Add a venue on eventbrite.com or mark the event online…" | Set the venue on the website, or say "make it an online event". |
| "Refund the event's orders on eventbrite.com before canceling." | Eventbrite won't cancel an event that has orders. Refund them on the website first. |
| "The Eventbrite event no longer matches the confirmed name…" | The event was renamed or the agent picked the wrong one. Ask it to list your events again. |
| "Eventbrite took too long to respond…" | The change may or may not have gone through. Check Eventbrite before retrying; the integration never retries a write on its own. |
| "Eventbrite returned an unexpected response." | The response shape changed. Details are in the VoiceOS MCP logs (stderr). |

## Testing

### Automated

From `integrations/eventbrite/`:

```sh
bun install
bun test
```

The suite starts the real MCP server with the real Composio SDK and uses
offline fixtures. The mock blocks any request it doesn't expect, so a call to a
Composio action outside the 11 allowed ones fails the suite.

### Manual (live account)

Verified in VoiceOS with a live account: connect, list and get events, create
and update events, and list, create, update and hide tickets, including type
switches. Publish, unpublish and cancel still need a disposable event. Orders and
attendees still need checks against real data.

Copy changes into the installed app with the refresh procedure in
[AGENTS.md](../AGENTS.md).
