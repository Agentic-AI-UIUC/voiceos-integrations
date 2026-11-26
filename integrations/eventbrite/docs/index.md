---
title: Eventbrite
sidebar_label: Eventbrite
description: Create, manage, and publish Eventbrite events from VoiceOS through Composio OAuth2.
---

# Eventbrite

Lets the VoiceOS agent create, update, publish, and cancel Eventbrite events,
add ticket classes, and read events, attendees, and orders. Requests go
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
   when the connection is ready. Say "show my Eventbrite connection" to see
   its status, with Connect and Disconnect buttons.

The integration saves its Composio user ID and connection ID in
`~/.voiceos/eventbrite-composio-user.json`. That file lives outside the install
folder, so reinstalling keeps the connection.

## Everyday use

Eventbrite won't publish an event without a ticket class, so the order is:
create a draft, add a ticket class, then publish.

| Say something like | Tool | Card |
| --- | --- | --- |
| "What events do I have coming up?" | `list_events` | none |
| "Show me the details for the printmaking workshop" | `get_event` | none |
| "Who's coming to the printmaking workshop?" | `get_attendees` | none |
| "How many orders does it have?" | `get_orders` | none |
| "Create an event called Printmaking Workshop on December 5 from 6:30 to 8 pm Chicago time" | `create_event` | editable |
| "Add a 25 dollar general admission ticket with 30 spots" | `create_ticket_class` | editable |
| "Move it to 7 pm" / "Rename it to Holiday Printmaking" | `update_event` | editable |
| "Publish the printmaking workshop" | `publish_event` | warning |
| "Cancel the printmaking workshop" | `cancel_event` | strong warning |

Notes:

- **Times** are local wall time plus a timezone such as `America/Chicago`.
  The server converts them to UTC and handles daylight saving. A time that
  happens twice on the night clocks fall back is rejected, so pick another time.
- **Prices** are in major units, so `25` means 25.00 in the event's currency.
  Omit the price or use 0 for a free ticket.
- **Venues** are set on eventbrite.com. Mark an event online, or add its venue
  on the website, before publishing.
- **Listed and online** settings on an existing event change by voice only.
  The update card leaves them out, so an untouched switch can't change them.
- **Unpublishing** isn't supported. Once an event is live, VoiceOS can only
  cancel it.
- **Multiple organizations**: if your account has several, the agent asks which
  one to use the first time.

## Confirmation cards

Every action that changes something shows a card first. Reads never do.

- Create, update, and ticket cards let you edit values before confirming.
  Blank fields count as "leave unchanged".
- Update, ticket, publish, and cancel cards show the event name. Before
  acting, the server checks that the event ID still has that name and stops
  if it doesn't. This guards against acting on the wrong event.
- Publish warns that the event goes live and tickets go on sale. Cancel warns
  that it can't be undone, and its buttons are **Keep event** and
  **Cancel event**.

After each write, VoiceOS shows a progress message, then a success or failure
notification.

## Troubleshooting

| Message | What to do |
| --- | --- |
| "Eventbrite connection expired…" | Say "connect me to Eventbrite". Composio refreshes tokens on its own, so this means the access was revoked or expired for good. |
| "Finish authorizing Eventbrite in your browser…" | Complete the Eventbrite sign-in page, then ask for the connection status. |
| "Add at least one ticket class before publishing." | Add a ticket class, then publish again. |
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
Composio action outside the 10 allowed ones fails the suite.

### Manual (live account)

Use an event you don't mind changing:

1. Connect, check the status card, disconnect, and reconnect.
2. Run the four reads and confirm that real responses render.
3. Create a draft, add a ticket class, and update the name and time. Leave
   some card fields blank and type a number into one.
4. Try to publish before adding a ticket class to see the guidance, then
   publish, then cancel.
5. Change "listed" or "online" by voice.

Copy changes into the installed app with the refresh procedure in
[AGENTS.md](../AGENTS.md).
