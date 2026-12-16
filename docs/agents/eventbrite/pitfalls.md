# Eventbrite bug log

:::note[Sample]
If we used this for VoiceOS, each integration would have a folder like this one for its provider-specific bugs.
:::

Bugs specific to the Eventbrite API and its Composio actions. General VoiceOS bugs are in the [VoiceOS bug log](../general/pitfalls.md).

## Dropped action fields

- **Symptom** — Setting `donation` produced `NO_COST`. `hidden` couldn't be set through Composio's ticket actions at all.
- **Cause** — Composio’s action schema uses `additionalProperties: false` and silently drops unrecognized fields before Eventbrite sees them.
- **Fix** — Use `composio.tools.proxyExecute` for those fields, restrict it to exact provider paths, and read the ticket back.
- **Found in** — Eventbrite

## Proxy API version

- **Symptom** — An Eventbrite API path failed through the proxy.
- **Cause** — The proxy base URL omits the version prefix.
- **Fix** — Start each allowed Eventbrite proxy path with `/v3/`.
- **Found in** — Eventbrite

## Zero-price tickets

- **Symptom** — Creating a ticket with `cost: "USD,0"` produced `NO_COST`.
- **Cause** — Eventbrite treats free tickets as a ticket type. A zero cost alone does not select it.
- **Fix** — For a new $0 ticket, send `free: true`. Changing an existing paid ticket also requires the next entry’s price reset.
- **Found in** — Eventbrite

## Ticket type changes

- **Symptom** — Eventbrite rejected switches between paid, free, and donation tickets. This surfaced only in live testing.
- **Cause** — Changing the type left the old price or donation state on the existing ticket.
- **Fix** — For Paid → Free or Donation, also send `cost: "<CUR>,0"` using the event currency. For Donation → Paid or Free, send `donation: false` and `quantity_total` along with the new type’s fields.
- **Found in** — Eventbrite

## Sales deadlines

- **Symptom** — Sales closed an hour before the event. A reviewer also flagged that a past event start would give a past default deadline (Eventbrite would return HTTP 400); not seen live.
- **Cause** — Eventbrite defaults sales end to one hour before event start. Defaulting it to a past event start also yields a past deadline.
- **Fix** — Default sales end to the event start. Check the resulting deadline before submitting and request a valid time if it’s in the past.
- **Found in** — Eventbrite

## Tickets already sold

- **Symptom** — Not hit live. This is a preventive check: lowering capacity below tickets already sold would leave the class oversold.
- **Cause** — The requested total was below the number already sold.
- **Fix** — Read the sold count and validate the new total before writing.
- **Found in** — Eventbrite

