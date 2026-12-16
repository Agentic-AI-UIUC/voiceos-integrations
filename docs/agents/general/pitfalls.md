# VoiceOS bug log

:::note[Sample]
If we used this for VoiceOS, this log would hold bugs from every integration that apply to VoiceOS in general. In this sample, all entries come from Eventbrite.
:::

Bugs that apply to any VoiceOS integration, found while building Eventbrite. Provider-specific bugs live in that integration's folder, such as the [Eventbrite bug log](../eventbrite/pitfalls.md).

## Skipped prepare tool

- **Symptom** — VoiceOS denied the write before the server ran. The full message was `Arguments do not match the tool's original schema: / required; / additionalProperties`.
- **Cause** — The cloud agent (`gemini-3-flash` during testing) skipped the prepare tool and passed raw arguments to the write. VoiceOS checked them against the manifest’s `inputSchema`.
- **Fix** — Use one confirmed tool per write and bind the card to its raw arguments, as in Todoist. Ask the agent for the exact denial text.
- **Found in** — Eventbrite

## Sandboxed relaunch

- **Symptom** — Every MCP server showed `state: 'error'`, and VoiceOS said the integration “isn’t available.” A process check missed it.
- **Cause** — VoiceOS inherited the sandboxed launch context. Servers start lazily, so the app process alone says little about their connections.
- **Fix** — [Relaunch outside the sandbox](voiceos-install-and-refresh.md#relaunch-and-verify) and check fresh `Connection settled` entries for `connected` on each server.
- **Found in** — Eventbrite

## Folder without registration

- **Symptom** — VoiceOS ignored a folder copied into `custom-mcps/`.
- **Cause** — VoiceOS 0.1.38 runs integrations registered in `config.json`.
- **Fix** — [Register the folder](voiceos-install-and-refresh.md#register-a-local-folder) in both config lists using the same server ID.
- **Found in** — Eventbrite

## Broken SVG icon

- **Symptom** — The integration icon appeared as a broken image.
- **Cause** — A raw `#` in the URL-encoded SVG cut the data URL short.
- **Fix** — Use a `data:image/svg+xml;base64,...` URL for `iconDataUrl`.
- **Found in** — Eventbrite

## Duplicate server after settings

- **Symptom** — Saving settings left a second server without the API key.
- **Cause** — VoiceOS created a new `customMcpServers` entry and repointed the integration, leaving the hand-made server behind.
- **Fix** — After backing up, remove the old entry for this integration only after verifying no installed integration references its ID.
- **Found in** — Eventbrite

## Missing diagnostic evidence

- **Symptom** — The config held an unreadable key, and local searches turned up neither the full denial nor the tool arguments.
- **Cause** — `config.json` encrypts `COMPOSIO_API_KEY`. The app bundle lacks the cloud denial text and `voiceos.db` stores no tool inputs or outputs.
- **Fix** — Ask the agent for the exact message, tool, and arguments. Read [the relevant main.log entries](live-testing.md#trace-a-failed-call).
- **Found in** — Eventbrite

## Invisible result card

- **Symptom** — A successful data-only tool showed no card.
- **Cause** — VoiceOS renders a result card only when the tool returns a glance.
- **Fix** — Return a glance for visible results. Use at most three blocks and five `keyValue.pairs` per key-value block. Confirmation `keyValue.rows` have no cap.
- **Found in** — Eventbrite

## Numeric card inputs

- **Symptom** — Edited quantities arrived as strings, including blank strings.
- **Cause** — Confirmation cards offer text inputs and have no number-only input.
- **Fix** — Keep numeric fields read-only on the card. Let the user change them by voice and review the revised values.
- **Found in** — Eventbrite

## Island input targeting

- **Symptom** — Window discovery missed the island, and an intended island click opened images in Paradev. Typing with the island closed could reach another app.
- **Cause** — The `VoiceOS Agent` window needs PID-scoped discovery and has an empty accessibility tree. Desktop-scope input can reach the window underneath.
- **Fix** — [Capture the island](live-testing.md#drive-the-voiceos-island) with PID and window ID. Use the same target for clicks and `type_text`, and confirm the island is open first.
- **Found in** — Eventbrite

## Refresh scripts and timing

- **Symptom** — The extracted refresh script failed to parse. A separate test run took 600 seconds.
- **Cause** — The `awk` extraction included a Markdown fence. The laptop slept during the slow run.
- **Fix** — Match the fenced code block with a regex, extract its body, and dedent it. Rerun with the laptop awake before diagnosing a regression.
- **Found in** — Eventbrite
