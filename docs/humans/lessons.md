# Lessons from Eventbrite

:::note[Sample]
If we used this for VoiceOS, this page would collect the critical lessons from every integration, one line each. In this sample, they come from Eventbrite.
:::

## Live testing

- Let the agent test in VoiceOS itself. With Cua Driver it sees your screen and clicks and types in the apps you approve, so it tests the real cloud agent and the cards users see.
- It checks every write against the provider and cleans up. That caught bugs the offline tests missed. [How it works](../agents/general/live-testing.md)

## Bugs to avoid

- [Use one confirmed tool per write. Agents skip prepare steps.](../agents/general/pitfalls.md#skipped-prepare-tool)
- [Read back donation and visibility changes. Composio can drop them.](../agents/eventbrite/pitfalls.md#dropped-action-fields)
- [Include the API version in Eventbrite proxy paths.](../agents/eventbrite/pitfalls.md#proxy-api-version)
- [Create $0 tickets as free.](../agents/eventbrite/pitfalls.md#zero-price-tickets) [Reset old fields when switching ticket types.](../agents/eventbrite/pitfalls.md#ticket-type-changes)
- [End sales at event start and check for past dates.](../agents/eventbrite/pitfalls.md#sales-deadlines)
- [Check sales before reducing ticket capacity.](../agents/eventbrite/pitfalls.md#tickets-already-sold)
- [Verify server connections after relaunching VoiceOS outside the sandbox.](../agents/general/pitfalls.md#sandboxed-relaunch)
- [Register a copied integration before expecting VoiceOS to run it.](../agents/general/pitfalls.md#folder-without-registration)
- [Encode SVG icons as base64 data URLs.](../agents/general/pitfalls.md#broken-svg-icon)
- [Check for an orphan server after saving settings.](../agents/general/pitfalls.md#duplicate-server-after-settings)
- [Ask the agent for an exact denial and check the VoiceOS log.](../agents/general/pitfalls.md#missing-diagnostic-evidence)
- [Return a glance when the user needs to see a result card.](../agents/general/pitfalls.md#invisible-result-card)
- [Show numbers read-only and change them by voice.](../agents/general/pitfalls.md#numeric-card-inputs)
- [Target the VoiceOS island window for clicks and typing.](../agents/general/pitfalls.md#island-input-targeting)
- [Extract only the script body. Check for laptop sleep after slow tests.](../agents/general/pitfalls.md#refresh-scripts-and-timing)
