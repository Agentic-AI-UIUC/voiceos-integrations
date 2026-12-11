# VoiceOS Webflow integration

This integration exposes exactly ten approved Webflow actions through Composio OAuth2. The Webflow app needs `sites:read`, `sites:write`, `cms:read`, `cms:write`, `pages:read`, and `pages:write` scopes. Page updates cover title, slug, SEO, and Open Graph metadata. Webflow's primary-locale canvas DOM cannot be edited through this approved Composio action.

## Connect

1. In Composio **Platform** mode, create a project API key and an enabled Webflow OAuth2 auth config in the same project. Save the API key in VoiceOS Setup. Keep it out of chat, source files, and the manifest.
2. From the installed Webflow integration folder, run `npm run setup`. The local Connect page asks for that project API key and your Webflow OAuth auth config ID (`ac_...`). Click **Connect**, complete Webflow authorization, then click **Check status**. It also has a **Disconnect** button.
3. Reload Webflow in VoiceOS. The OAuth connection ID and per-install Composio user ID are kept under `~/.voiceos/webflow-composio/connection.json`. Composio stores and refreshes the Webflow OAuth tokens. VoiceOS never sends the API key or OAuth tokens to the model.

If an active Webflow connected account already exists in your own Composio project, you can enter its `ca_...` ID in the optional VoiceOS Setup field. No development connected account ID is bundled in the published app. Clear this field before using a new local connection.

The Connect page binds to `127.0.0.1` and checks the request origin and a per-launch token. Its API key input stays in memory and is not saved by the setup server. The API key also needs to be saved in VoiceOS Setup for tool execution. The auth config ID can be saved in VoiceOS Setup or entered on the Connect page.

## Action behavior

All ten actions use Composio. The five write actions execute in the foreground so VoiceOS can show a native review card and continue multi-step requests. Every write has a Cancel and Confirm action. Publish site and Delete collection item display their exact targets. VoiceOS shows a loading state while a call runs and a success or failure glance card when it finishes. VoiceOS does not expose a separate toast API to local MCP integrations.

Expired or revoked authorization produces a reconnect message. Composio handles refreshable OAuth tokens. A sent write that times out reports an unknown outcome so the user can inspect Webflow before retrying.

## Verification

Run `npm run build` and `npm test`. The tests check ten-tool discovery, manifest parity, version parity, native confirmations, foreground execution, network scope, and the saved account preference. Live action evidence and selected screenshots are in [qa-screenshots](qa-screenshots/README.md). The live OAuth connection was already active during that QA run, so fresh authorization and token refresh still require a published-install QA pass.

After installing from the VoiceOS share link, run:

```powershell
npm run verify:installed -- 'C:\path\to\shared-integrations\<share-id>'
```

The checker starts the installed MCP server without a Composio key, compares its ten tools and version with the manifest, checks installed Composio `0.28.0` and Ajv `8.17.1`, and verifies the missing-key response. It does not make a Webflow API call.

## Studio dependency issue

VoiceOS Studio has generated temporary Preview packages with `@composio/core: latest` and Zod 3, which fail to install. The project package pins Composio `0.28.0`. The installed and published share-link package must be checked separately from Studio Preview. Do not treat a repaired temporary Studio folder as the published build.

## Local development

The ignored `.env` file may hold your own API key, auth config ID, and connected account ID for local tests. VoiceOS does not read this repository `.env` file. Never copy it into a shared package. To launch the local Connect page with values from `.env`, use `npm run setup:env`.