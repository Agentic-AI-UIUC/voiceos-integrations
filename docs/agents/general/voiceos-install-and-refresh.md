# Installing and refreshing without the UI

:::note[Sample]
If we used this for VoiceOS, this would be the team's reference for installing and refreshing integrations by hand.
:::

VoiceOS 0.1.38 reads its integration registry from `~/Library/Application Support/VoiceOS/config.json`. Copying files into `custom-mcps/` leaves the integration unregistered.

## Register a local folder

1. Quit VoiceOS with `osascript -e 'tell application "VoiceOS" to quit'`. Wait until `pgrep -x VoiceOS` shows it has stopped. Back up `config.json` before editing it.
2. Copy the integration into its own directory under `~/Library/Application Support/VoiceOS/custom-mcps/`. Read `voiceos.integration.json` from that directory.
3. Choose a new server ID made of `int_` followed by 13 lowercase letters or digits. Use that same ID in both entries below.

| Append to | Fields to set |
| --- | --- |
| `installedIntegrations` | `manifest` is the full manifest. Set `dirPath` to the installed directory, `ownerUserId` to the config’s `installedIntegrationsSyncedOwner`, `enabled` to true, `installedAt` to the install time, `source` to `"local-folder"`, `serverId` to the new ID, and `configValues` to `{}`. |
| `customMcpServers` | Set `id` to the new server ID, `name` and `integrationId` from the manifest, `enabled` to true, and `canNotify` according to the manifest’s notification permission. Set `iconDataUrl` to the encoded icon, `disabledTools` to `[]`, and `confirmTools` to the names of manifest tools with a confirmation. Use `stdio` for `transport`, the runtime’s `command` and `args`, the installed directory for `cwd`, and `{}` for `env`. |

For SVG icons, use `data:image/svg+xml;base64,...`. A raw `#` in a URL-encoded SVG cuts off the image.

Write the updated config to a temporary file in the same directory and atomically rename it over `config.json`. Reopen VoiceOS as described below, then enter `COMPOSIO_API_KEY` in the integration settings. Saving settings creates a new server entry and points the integration at it. To clean up, quit and back up again, then remove the old server entry for this integration after checking that no `installedIntegrations` entry references its ID.

## Refresh a code or manifest change

Use the refresh script in the integration’s `AGENTS.md`. It matches the integration by manifest ID and the server by `serverId`. With VoiceOS stopped, back up the config and installed files. Copy `server.ts` and `voiceos.integration.json` into the installed folder. Replace the cached `manifest` on the integration and rebuild `confirmTools` on its current server. Save the config atomically.

The cloud agent validates arguments against each tool’s manifest `inputSchema` before calling the server. With `additionalProperties: false`, an unexpected field causes a denial. If your server never sees the call, check the cached manifest.

## Relaunch and verify

Run this from a terminal **outside any agent sandbox**. A sandboxed relaunch made every MCP server fail.

```sh
env -u ELECTRON_RUN_AS_NODE open -a /Applications/VoiceOS.app
grep "Connection settled" ~/Library/Logs/VoiceOS/main.log | tail
```

Check the new log entries for `connected` on each server. Then start a fresh VoiceOS conversation.
