# VoiceOS Webflow integration

This integration exposes exactly ten Webflow actions through Composio's `webflow` OAuth2 toolkit. The Webflow app needs `sites:read`, `sites:write`, `cms:read`, `cms:write`, `pages:read`, and `pages:write` scopes. The OAuth auth config used during development is `ac_zV4rC7Q0tOMo`; set `COMPOSIO_AUTH_CONFIG_ID` in VoiceOS Setup to use another project config.

## Connect

1. Save a Composio **project API key** in the VoiceOS `COMPOSIO_API_KEY` password preference. Never put it in the manifest or chat.
2. Run `npm run setup` from this folder. Enter the same project key in the local password field and click **Connect**. Authorize Webflow in the new browser tab, then click **Check status** until connected.
3. Reload this integration in VoiceOS. The connection state is stored per local install under the user's home directory, not in the repository. The `pg-test-...` Composio dashboard user is for Playground testing and is not reused.

The setup page can also disconnect. It binds to `127.0.0.1` and checks origin and a per-launch request token. The key remains in the page's memory and is never persisted by the setup server. Composio holds Webflow OAuth tokens and refreshes them.

## Verification

Run `npm test`. The checks cover MCP discovery, manifest parity, native confirmations, and key setup. Live execution requires the user's project key and account; it has not been verified by offline tests. Each provider call validates input against the pinned Composio tool schema and sends a write only once. If a sent write times out, inspect Webflow before retrying.

The approved page update action edits page title, slug, SEO, and Open Graph metadata through Composio. The integration rejects a schema mismatch before execution.

For a quick local test, save the active connected account ID in the optional VoiceOS WEBFLOW_CONNECTED_ACCOUNT_ID field. The integration retrieves the account, checks its owner, Webflow toolkit, OAuth2 scheme, and ACTIVE status before use. Use the same Composio project for the API key and account ID. The local Connect page is preferred for each end user's own connection.

## Composio project key

In Composio, choose **Platform**, select the same project that owns the Webflow auth config and account, then open **Settings > API Keys > Create API Key**. For a scoped key, give **Auth configs: Read**, **Connected accounts: Read and write** (needed by the local Connect/Disconnect page), **Tools: Read**, and **Tool execution (Legacy): Write**. Save the new secret directly in VoiceOS Setup. Do not use a For You consumer key.


## Local .env

The ignored .env file has empty COMPOSIO_API_KEY and the current Webflow auth config and connected account IDs. Fill only the key, then run npm run setup:env for the local Connect page. VoiceOS does not read this repository .env file; also enter the key and account ID in the installed integration's VoiceOS Setup fields. Never copy .env into the Studio installation or a shared package.


## Studio reopening and published install check

VoiceOS Studio may regenerate a temporary Webflow folder with `@composio/core: latest` and package version `1.0.0`. That conflicts with Zod 3 and does not reflect the pinned project package. Before publishing, confirm the project `package.json` and `voiceos.integration.json` both say version `1.0.1`, and that `@composio/core` is exactly `0.28.0` and `ajv` is exactly `8.17.1`. Do not rely on a repaired temporary Studio folder persisting after reopen.

After publishing and installing from the share link, run:

```powershell
npm run verify:installed -- 'C:\path\to\installed\webflow-folder'
```

The checker starts the installed MCP server without a Composio key, checks the ten tool names and MCP version, verifies the installed dependency versions, and checks the missing-key response. It does not execute a Webflow API call. The existing local install `webflow-manager-793b6010` passed this check. A future share-link install has not yet been checked.