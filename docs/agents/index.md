# Before starting an integration

:::note[Sample]
If we used this for VoiceOS, this would be the page every agent reads before starting an integration. Teams adopting this workflow could link here from their root `AGENTS.md`.
:::

Read the [VoiceOS bug log](general/pitfalls.md) first, plus the bug log of any integration you build on, such as [Eventbrite](eventbrite/pitfalls.md). The [brief and review templates](../workflow/agent-team.md) help agree on scope, checks, and review criteria; the multi-agent setup there is optional.

For a live change, [refresh the installed integration](general/voiceos-install-and-refresh.md), then [test in VoiceOS](general/live-testing.md). For provider writes through Composio, check the [OAuth and proxy notes](general/composio.md).

When you find a new bug, add a heading to the [VoiceOS bug log](general/pitfalls.md) if it applies to any integration, or to `agents/<integration>/pitfalls.md` if it is provider-specific, with **Symptom**, **Cause**, **Fix**, and **Found in**. Add one sentence to the [human lessons](../humans/lessons.md) linking to that heading. Put reusable workflow tips on the page where the next agent will need them. See [site setup and contributions](docusaurus.md) for the build check.
