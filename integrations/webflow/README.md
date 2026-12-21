# VoiceOS Webflow integration

[Install Webflow 1.0.8 in VoiceOS](https://api.voiceos.com/integration-share/2fB-M7Lzgwzh/page). This version gives a clear error for malformed collection IDs.

Webflow has ten approved provider actions through Composio OAuth2. Three separate account actions let users connect, check status, and disconnect from VoiceOS. The app needs `sites:read`, `sites:write`, `cms:read`, `cms:write`, `pages:read`, and `pages:write` Webflow scopes. Page updates cover title, slug, SEO, and Open Graph metadata. The approved page action cannot edit primary-locale canvas DOM.

## Connect in VoiceOS

1. In Composio Platform mode, create a project API key and a Webflow OAuth2 auth config in the same project. Webflow does not have Composio-managed OAuth, so set up your own Webflow OAuth app and callback in Composio.
2. Save the Composio project API key and Webflow auth config ID (`ac_...`) in the integration's VoiceOS Setup. The auth config ID can also be supplied when asking VoiceOS to connect. Never put the API key in chat or source files.
3. Ask VoiceOS to **Connect Webflow**. Approve its native card, open the returned HTTPS authorization link, and complete Webflow consent. Ask for **Webflow connection status** to confirm it is active. Ask VoiceOS to **Disconnect Webflow** when needed and approve its separate card. Disconnecting does not delete site content.

The connected account ID is managed internally and does not appear in VoiceOS Setup. Existing installs can still use their saved account ID until they reconnect. An in-app disconnect suppresses that legacy ID. The local `npm run setup` page remains a development fallback. Account state lives under `~/.voiceos/webflow-composio/connection.json`. Composio stores and refreshes OAuth tokens. The API key and tokens are never passed to the model.

## Review and action behavior

All five provider writes run in the foreground and have native Cancel and Confirm cards. The cards show read-only site, collection, item, or page names. Publish also shows destination URLs. Before a write, the server fetches the target through Composio and checks those labels against Webflow. A missing or stale label stops the write. IDs remain fixed arguments and cannot be edited on the card.

Create item, Update item, and Update page content also require a `change_summary` with one readable `Field: value` line per supplied change. The server checks that the lines match the write arguments before sending them to Composio. It removes this display-only summary from the provider request.

The agent should first use **List sites** for a site name, staging URL, and custom domains, **Get collection** for a collection or item name, and **List pages** for a page name. `Get collection` accepts an optional item ID to return that item's name. These extra metadata reads are internal to the same ten provider actions. VoiceOS shows loading and success or failure cards. Local MCP integrations do not have a separate toast API.

Expired or revoked Webflow authorization gives a reconnect message. An invalid Composio project key gives a different Setup message. A write that times out after being sent reports an unknown outcome, so the user can inspect Webflow before retrying.

## Verification

Run `npm run build` and `npm test`. The tests cover provider and account tool discovery, version and manifest parity, native Cancel cards, read-only labels, OAuth state, label validation, and error messages. Screenshots and live QA notes are in [qa-screenshots](qa-screenshots/README.md).

After installing from the VoiceOS share link, run:

```powershell
npm run verify:installed -- 'C:\path\to\shared-integrations\<share-id>'
```

The checker starts the installed MCP server without a key, checks its ten provider actions and three account actions, verifies pinned Composio `0.28.0` and Ajv `8.17.1`, and checks the missing-key response. Both the owned 1.0.8 app and a fresh 1.0.8 share-link installation passed this verifier. A read-only List sites call also succeeded from the installed app in Agent Mode.

## Studio dependency issue

VoiceOS Studio has generated temporary Preview packages with `@composio/core: latest` and Zod 3, which fail to install. The project pins Composio `0.28.0`. Check a fresh published share-link install separately from Studio Preview.

## Local development

The ignored `.env` file can hold local test credentials. VoiceOS does not read the repository `.env`. Never copy it into a shared package. To launch the local fallback Connect page with `.env`, use `npm run setup:env`.
