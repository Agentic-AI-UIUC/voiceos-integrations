# Webflow QA evidence

Tested on December 8, 2026 with the disposable **VoiceOS Webflow QA Test** site through the connected Composio Webflow OAuth2 account. The site remains available for future QA. The sample CMS item was deleted after testing.

| Approved tool | Live result |
| --- | --- |
| List sites | Returned the QA site |
| Publish site | Published the QA site to its `.webflow.io` staging subdomain. A later site read showed a new `lastPublished` timestamp |
| List collections | Returned `VoiceOS QA Items` |
| Get collection | Returned Name and Slug field definitions |
| Create collection item | Created a draft `VoiceOS QA Sample` item |
| Update collection item | Changed the draft name to `VoiceOS QA Sample Updated` |
| Delete collection item | Deleted that draft item and returned `deleted: true` |
| List pages | Returned Home and the collection template page |
| Get page content | Returned the Home page DOM response with an empty nodes array, as expected for the blank test site |
| Update page content | Updated the Home page SEO title and description |

VoiceOS Studio discovered ten tools. A live publish request displayed its confirmation card with the correct site ID and staging destination. Cancel displayed "Okay, I've cancelled that." A later VoiceOS publish displayed a success card and its completion was checked through a fresh Composio site read.

- [Integration card](webflow-integration-card.png)
- [Publish confirmation](publish-confirmation.png)
- [Cancel message](publish-cancelled.png)
- [Successful list result](list-sites-success.png)
- [Successful publish result](publish-success.png)

The five write tools have native confirmation definitions and the five read tools do not. The MCP tool list and manifest each expose exactly the ten approved tools. `npm test` passed five checks, including a regression test for the saved connected account preference.

Remaining limits of this QA run: OAuth connection was already active, so token expiry and reconnect were not forced. The free blank site's DOM has no content nodes to inspect. VoiceOS displayed status cards, while a separate toast surface was not observed. `update_page_content` supports page metadata and SEO through the approved Composio tool, not canvas DOM edits.

## VoiceOS Preview continuation

In the VoiceOS Preview on December 8, 2026, `list_collections`, `get_collection`, `list_pages`, `get_page_content`, `create_collection_item`, `update_collection_item`, and `delete_collection_item` produced successful cards. The draft item created for Preview was updated and then deleted. The delete review card displayed the exact collection and item IDs. Cancel displayed "Okay, I've cancelled that." A second delete request was confirmed and returned `deleted: true` in Builder logs.

`update_page_content` initially had a VoiceOS agent routing issue. Two Preview prompts to change the Home page SEO description led the agent to say it had no page SEO tool, and Builder logs showed no action call. I clarified the tool descriptions in the MCP server and manifest, refreshed the stale cached VoiceOS manifest, and opened a fresh Studio Preview session. The same SEO request then displayed a review card with the page ID and `seo.description`. Confirming it completed with a success card. All ten approved tools have now run successfully through VoiceOS Preview or the prior direct Composio live tests.

Studio generated a fresh runtime copy with `@composio/core: latest` and Zod 3, which caused npm dependency resolution errors. The active Studio copy was repaired with the pinned source package and then discovered ten tools. A later fresh Studio copy may need the same package repair until VoiceOS stops regenerating the incompatible dependency declaration.

## Version 1.0.2 publication changes

The live action screenshots above were captured on 1.0.1. Version 1.0.2 retains the same ten Composio actions and confirmation cards. It removes background execution from all write actions, removes the test connected account ID and project-specific auth config fallback from shared setup, and adds an auth config field to the local OAuth Connect page. VoiceOS provides success and failure cards rather than a separate toast API.

## Published 1.0.2 verification

Share link: https://api.voiceos.com/integration-share/2fB-M7Lzgwzh/page

A fresh VoiceOS share-link install on December 10, 2026 showed Webflow 1.0.2 with ten actions. The installed package resolved @composio/core 0.28.0 and Ajv 8.17.1. The verify-installed.mjs check passed, including MCP discovery of only the ten approved tools and the missing-key response. The published package included no .env file or project-specific connected account ID. This install check did not repeat live OAuth authorization or write calls.

## Version 1.0.3 review fixes

On December 11, 2026, VoiceOS Preview discovered 13 actions: the ten approved Webflow actions and three account controls. The Connect, Disconnect, Delete, Page update and Publish cards below are from 1.0.3. The live Publish request displayed the site name and staging URL, and Cancel returned "Okay, I've cancelled that." The Delete card displayed the collection and item names as read-only text. A deliberately invalid collection ID produced the error result shown below.

- [Version 1.0.3 app card](webflow-103-integration-card.png)
- [Connect confirmation](webflow-103-connect-card.png)
- [Disconnect confirmation](webflow-103-disconnect-card.png)
- [Delete confirmation with Cancel](webflow-103-delete-card.png)
- [Update page content confirmation](webflow-103-page-update-card.png)
- [Publish confirmation with site name and URL](webflow-103-publish-card.png)
- [Publish Cancel result](webflow-103-publish-cancel.png)
- [Error result](webflow-103-error-result.png)

The Connect card was confirmed while the existing OAuth account was active, and VoiceOS returned "Webflow is connected and ready to use." A fresh OAuth authorization link was covered by a mocked Composio flow test. It was not reauthorized in VoiceOS during this run. The disposable site's Home page SEO title was changed, read back, restored and read back through the 1.0.3 MCP server. A draft CMS item was created, updated, read and deleted through the same server. `npm test` passed 13 checks. Studio Preview still generated the known incompatible `@composio/core: latest` and Zod 3 package, so its temporary draft package was replaced with the pinned project package before capturing these screenshots. This Preview issue does not affect the 1.0.3 source package.

Webflow 1.0.3 was published in VoiceOS on December 11, 2026. VoiceOS confirmed that the existing [share link](https://api.voiceos.com/integration-share/2fB-M7Lzgwzh/page) now serves 1.0.3. The publication included only `icon.png`, `package.json`, `server.ts`, `voiceos.integration.json` and `widgetKit.ts`.

## Version 1.0.4 card formatting

VoiceOS Preview discovered the same 13 actions on December 11, 2026. The Page update card displayed only the changed title and SEO description as separate readable lines. The Create and Update collection item cards displayed field names and values instead of raw JSON. The Create request was confirmed on the disposable QA site, and the Update request was cancelled. The resulting draft item was deleted after the test.

- [Page update with only changed fields](webflow-104-page-update-card.png)
- [Create item with readable fields](webflow-104-create-card.png)
- [Update item with readable fields](webflow-104-update-item-card.png)

The root README's added install-link section was removed from this PR. Composio returns a validation error for malformed collection IDs and a "not found" error for a well-formed missing ID. The latter now becomes "No collection with that ID." The fresh OAuth browser flow remains for QA to verify.

Webflow 1.0.4 was published to the existing [VoiceOS share link](https://api.voiceos.com/integration-share/2fB-M7Lzgwzh/page) on December 11, 2026. The published package contains the five intended runtime files and no local credentials.

## Version 1.0.5 QA checks

On December 19, 2026, the installed project's files and manifest identified themselves as 1.0.5, while VoiceOS still displayed 1.0.4 from its cached `installedIntegrations` manifest. After updating that cached record and restarting VoiceOS, the app card displayed 1.0.5 and 13 actions. This was a local cache repair, not a new publication.

- [Version 1.0.5 app card](webflow-105-version-card.png)
- [Auth config setup guidance](webflow-105-setup-auth-config.png)
- [Connect confirmation](webflow-105-connect-confirmation.png)
- [Bad collection error card](webflow-105-error-card.png)

The Connect confirmation was cancelled without changing the existing OAuth connection. A live read using a well-formed nonexistent collection ID returned `No collection with that ID.` The first 1.0.5 error card displayed only `Failed`, so the card header was changed to display the error message. The screenshot shows the result after that correction. The repo test suite passed 15 checks. A fresh OAuth authorization and the other 1.0.5 changes still need live QA.

Studio Preview again generated an incompatible temporary `package.json` with Composio `latest` and Zod 3. The temporary Preview copy was given the pinned project package before this test. This does not verify a fresh share-link install.

## Published 1.0.5 share-link test

On December 19, 2026, the [share page](https://api.voiceos.com/integration-share/2fB-M7Lzgwzh/page) displayed Webflow 1.0.5 with 13 actions. Opening its Add to VoiceOS link offered an Update because this VoiceOS profile already had Webflow installed. The Update completed, and the shared install at `shared-integrations/2fB-M7Lzgwzh` contained version 1.0.5 with `@composio/core` 0.28.0 and Ajv 8.17.1 installed. `npm run verify:installed -- <shared install>` passed the manifest, tool discovery, dependency and missing-key checks.

A read-only `List sites` call from that installed server succeeded through Composio and returned one site. The test process used the existing local `.env` key without printing it. VoiceOS stores its Setup key encrypted in `config.json`, so the test process could not reuse the saved ciphertext directly. This check confirms the shared package's read path, not a new OAuth authorization or a clean-profile install.

## Version 1.0.6 UI polish

On December 20, 2026, the owned VoiceOS app displayed version 1.0.6 with 13 actions. These screenshots are from the VoiceOS app, outside Studio Preview. They show short user-facing descriptions, the three-step setup guide, and the absence of a connected account ID field.

- [Setup guide and version card](webflow-106-setup-guide.png)
- [Setup fields](webflow-106-setup-fields.png)
- [Webflow action descriptions](webflow-106-actions.png)
- [Account action descriptions](webflow-106-account-actions.png)

The initial Studio Preview checks showed the revised error and account cards. The installed VoiceOS checks below provide the requested evidence outside Preview.

`npm test` passed all 15 checks. `npm run verify:installed` passed against the owned app folder.

### Installed VoiceOS checks on 1.0.6

The published 1.0.6 share link installed under Shared with me with 13 actions. The installed package uses `@composio/core` 0.28.0 and Ajv 8.17.1. Its MCP server reported version 1.0.6 and a read-only List sites call succeeded through Composio.

- [Connect confirmation with Cancel](webflow-106-shared-connect-card.png)
- [Pending card with Open Webflow sign-in link](webflow-106-shared-pending-card.png)
- [Connected card](webflow-106-connected-voiceos.png)
- [Additional owned 1.0.6 Connect card](webflow-106-owned-connect-card.png)
- [Additional plain-sentence answer](webflow-106-owned-plain-answer.png)
- [Disconnect confirmation with Cancel](webflow-106-shared-disconnect-card.png)
- [Error card](webflow-106-shared-error-card.png)
- [Plain-sentence agent answer to a normal question](webflow-106-shared-error-answer.png)

These screenshots were captured in VoiceOS Agent Mode, outside Studio Preview. Connect and Disconnect were cancelled. For the Pending check, an isolated temporary Composio account was used. Clicking the link opened the Webflow login page in Chrome. Webflow completed authorization automatically after the link opened, so this also exercised the live OAuth handoff. The temporary account was deleted and the original active account was restored. The Connected screenshot is from the owned 1.0.6 app in VoiceOS. The error check used an ordinary question about a nonexistent collection, and the agent replied in a plain sentence.

## Published 1.0.7

On December 20, 2026, VoiceOS showed Webflow under My Apps with version 1.0.7, 13 actions, and the plain-language summary. The local owned build passed `npm run verify:installed`, and all 15 tests passed. The publish dialog listed only icon.png, package.json, server.ts, voiceos.integration.json, and widgetKit.ts. After publishing, the app card changed from Publish to Share, and the public share page showed v1.0.7.

- [Published 1.0.7 My Apps card](webflow-107-my-apps-card.png)

The live account and initial error screenshots above were captured from installed 1.0.6. The 1.0.7 code change is the app summary and version bump. A fresh 1.0.7 share-link installation was performed. Its package and manifest report 1.0.7, with ten approved provider actions plus three account actions, Composio 0.28.0, and Ajv 8.17.1. `npm run verify:installed` passed against that shared folder. A read-only List sites call in Agent Mode also succeeded. The shared install temporarily reclassified Webflow under Shared with me, so the owned My Apps entry was restored afterward.

- [Published 1.0.7 share page](webflow-107-share-page.png)
- [Live 1.0.7 Agent Mode long-error card](webflow-107-long-error-card.png)

The long-error check used a temporary local ownership mismatch with the original config and account state backed up. Agent Mode displayed the full message, “Webflow account ownership could not be verified. Reconnect in Setup.” The original connection state was restored after the screenshot.

A separate read-only malformed collection ID check returned the generic text “Webflow or Composio reported an error.” The clearer long-error screenshot above uses a controlled ownership mismatch. The original account state and legacy override were restored after the test, and VoiceOS again showed Webflow under My Apps at 1.0.7.
## Version 1.0.8 malformed collection-ID error

Composio's live response to `WEBFLOW_GET_COLLECTION` with `not-a-valid-collection-id` has status 400 and the validation detail `Provided IDs are invalid: Collection ID`. The server now returns `Invalid Webflow collection ID. List collections and choose a valid one.` in the tool result and failure card. Other validation errors still use the existing general handling. A focused MCP test covers the result and card, all 16 tests pass, and a live read-only Composio call returned the new message.

The owned VoiceOS app showed version 1.0.8 with 13 actions. A normal Agent Mode request for the malformed collection produced the revised error card outside Studio Preview. The public share page reports v1.0.8. A fresh installation from that link passed `npm run verify:installed`, confirming package and manifest version 1.0.8, ten provider actions and three account actions, Composio 0.28.0, and Ajv 8.17.1. The owned My Apps entry was restored after the shared-install check.

- [Installed VoiceOS 1.0.8 malformed-ID card](webflow-108-malformed-id-card.png)
- [Published 1.0.8 share page](webflow-108-share-page.png)
