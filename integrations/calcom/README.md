# Cal.com for VoiceOS

Manage bookings, booking links (event types), and availability through Composio.

## Setup

Enter your Composio API key in VoiceOS, ask “connect Cal.com”, and follow the sign-in link. Each install uses a private identity saved under `~/.voiceos/calcom-user-id`. After upgrading from 1.0, connect once in VoiceOS to link the account to this install.

## Tools

- `connect_account`, `connection_status`, and `disconnect_account` manage the link for this install.
- `get_bookings`: upcoming, past, or cancelled meetings; optional attendee filter.
- `create_booking`: book a meeting for an attendee after confirmation.
- `cancel_booking`: cancel a booking by UID after confirmation.
- `reschedule_booking`: move a booking after confirmation.
- `get_event_types`: list booking links and their durations.
- `get_availability`: find available slots for an event type and date range.
- `create_event_type`: create a booking link after confirmation.

Meeting and event-type rows expand to show full details. Event-type buttons open
that event type's Cal.com settings. Meeting buttons open Cal.com's bookings page;
the destination can require sign-in or completed account onboarding.

## Development and verification

```sh
bun install --frozen-lockfile
bun test
bun server.ts
```

Mac and Windows launchers are included. Live UI verification was performed on Mac;
Windows execution has not yet been verified. The automated tests cover real MCP handlers with mocked HTTP,
strict dates and offsets, both DST boundaries, 23/25-hour availability days,
MCP input validation, booking-identity checks, provider/auth/network failures,
uncertain write outcomes, and card/confirmation rendering. These simulated cases
are separate from the live Mac evidence below.

Live Mac testing on November 14, 2026 exercised all seven tools: listing bookings
and event types, availability, creating an event type, and creating → rescheduling
→ cancelling a disposable QA booking. Fresh lookups verified the moved time and
that no upcoming QA booking remained after cancellation. Screenshots include each
write confirmation/result and an invalid-email provider error. The QA event type
`voiceos-qa-20261114` remains for reviewer testing. See [live test evidence](screenshots/README.md).

## Release 1.1.0

The [published VoiceOS integration](https://api.voiceos.com/integration-share/GvVBLLHArsr5/page) includes seven scheduling tools and three account tools. Disconnecting the account and cancelling a booking both use native confirmation cards with a Cancel button. Windows QA is pending.

## Validation and timezone behavior

- Booking timestamps require ISO 8601 with `Z` or an explicit UTC offset.
  Offset-free dates, impossible calendar dates, and invalid times are rejected.
- Explicit offsets identify instants; the cards display the Mac's local timezone.
  Both fall-back occurrences remain distinct. Named-zone wall-time input is not
  a tool parameter: the voice agent must resolve the intended offset.
- Event type IDs/slugs must exist in the accessible list and match the requested
  duration. Unknown numeric IDs no longer invent a default duration.
- Cancel/reschedule require the exact title and current start from `get_bookings`.
  The server fetches the UID again and rejects changed/mismatched, cancelled, or
  already-moved bookings before writing. This is a preflight check, not an atomic
  provider-side compare-and-swap; concurrent external edits remain possible.
- `bun syncConfirmationDates.ts` regenerates embedded date hints from the server
  validator. Run it after changing date validation.

The expanded live sweep verified Tokyo → Chicago date rollover, occupied-slot
rejection, missing-offset rejection, explicit-link duration mismatch rejection,
UTC rescheduling, guarded cancellation, and an empty upcoming QA lookup. Live DST
Sunday availability queries returned no slots; exact DST-hour behavior is covered
by automated tests, not by successful live bookings during those hours.
