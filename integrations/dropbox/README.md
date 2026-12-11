# Dropbox VoiceOS integration

Source version 2.0.29. Build: dropbox-composio-v31-local-upload-time. Exactly 14 approved Dropbox actions through Composio OAuth2, plus three account tools: connect, status, and disconnect. The ten acting tools have Cancel and Confirm controls. All 17 manifest tools declare an input schema for VoiceOS publishing. Writes run in the foreground so multi-step requests can continue. Upload uses an Overwrite toggle, off by default; its native card keeps one Cancel and one Upload File button. A local upload path beginning with `~/` or `~\` expands to the user's home folder before realpath and the allowed-folder check. Modified dates display in the VoiceOS renderer's local time zone with a zone label. Manifest action descriptions are at most 100 characters, while the server retains detailed agent routing guidance. See [December 6 upload toggle QA](docs/QA-2026-12-06-UPLOAD-TOGGLE.md).

VoiceOS integration share link: https://api.voiceos.com/integration-share/sP1smIT5hsor/page. VoiceOS confirmed publication of v2.0.29 to this link. The updated v2.0.29 shared installation passed `scripts/verify-installed.mjs`, including exact installed Composio 0.28.0 and AJV 8.17.1 pins. See [December 10 Windows QA](docs/QA-2026-12-10-TILDE-TIME.md). The 2.0.28 shared installation passed `scripts/verify-installed.mjs`, including exact installed Composio 0.28.0 and AJV 8.17.1 pins; a first-launch log is **not required** for dependency verification. See [December 6 release evidence](docs/QA-2026-12-06-UPLOAD-TOGGLE.md) and [November 30 Windows QA](docs/QA-2026-11-30-PUBLISH.md).

Studio Preview can install dependencies from its separate draft even when the server logs the reviewed build marker. Preview installs are not evidence of the published package's dependencies. The reviewed package pins `@composio/core@0.28.0` and `ajv@8.17.1`. Run `node scripts/verify-installed.mjs <shared-integrations/share-id>` against a fresh shared install; it checks the package, installed dependency versions, manifest, and portable MCP startup. Set `DROPBOX_QA_RUNTIME` to VoiceOS's bundled Bun when that executable exists. The December 6 VoiceOS build used its built-in Node runtime and no longer included the former `resources/bun-runtime/bun.exe`, so 2.0.28 was verified with Node 24. `verify-install-log.mjs` is retained for historical checks but is not required.

The root server.ts is the portable runtime: all local helpers are bundled. Keep it with voiceos.integration.json, package.json, icon.png, and the generated launchers when deploying to VoiceOS. The editable code, OAuth setup utility, build scripts, and the offline/browser regression suite are in source/.

## Development

Run npm ci at the root and npm install --prefix source --no-package-lock for the test dependencies. The root package-lock.json is the only tracked lockfile; CI's Bun install may create an untracked bun.lock temporarily. Run npm test for the regression suite, and npm run build to regenerate the root portable server and matching manifest. Rebuild after editing source/; changes there do not modify the deployed bundle automatically. Node 24 is required for the build scripts; the current VoiceOS install uses its built-in Node runtime.

## Account setup

Enter COMPOSIO_API_KEY in VoiceOS Setup, then ask VoiceOS to connect Dropbox. Approve the native confirmation card and complete Composio OAuth2 consent in the opened browser. Ask for Dropbox connection status to verify, or ask to disconnect Dropbox when needed. The status card has no direct tool buttons. For the manual fallback, enter an active COMPOSIO_CONNECTED_ACCOUNT_ID in Setup. No separate user ID is required: the selected account owner is retrieved from Composio. Never commit API keys, OAuth tokens, connection.json, or catalog snapshots.

A local OAuth setup screen is embedded in the portable server. From the integration folder, run `npm run setup` (or `node server.ts --setup`) and open the printed localhost URL. Connect or disconnect through Composio there. After authorization, Check connection displays the active account ID; copy it into VoiceOS Setup with your API key and Reload. The page saves only connection identifiers in the local ignored `connection.json`. The VoiceOS host does not currently launch this page from its Setup panel.

## Deployment

Updating repository files does not update VoiceOS automatically. Back up the selected installed folder and deploy the root runtime files, preserving its generated identity and runtime. VoiceOS also caches the installed manifest separately, so its displayed version and action count must match the new manifest. Do not copy credentials or a complete user config into this repository.

Historical 2.0.2 and 2.0.3 checks covered early reads, feedback, and startup. The later Windows 2.0.10 run exercised all 14 tools; the 2.0.11 limit-10 revisions fix has separate live evidence in [the QA report](docs/QA-2026-11-10.md).

## Canonical source and maintenance

This folder is the canonical Dropbox checkout. Edit source/, then run npm run build and npm test here.

After building, reusable maintenance commands are:

- node scripts/deploy-portable.mjs "<installed Dropbox folder>" — backs up and deploys the portable release.
- node scripts/verify-installed.mjs "<installed Dropbox folder>" — checks startup, version and 17-tool manifest parity. Set DROPBOX_QA_RUNTIME to the bundled Bun executable only when that runtime exists.

Do not commit generated credential/account state or VoiceOS config backups.

## November 9 review

See [review details and evidence limits](docs/REVIEW-2026-11-09.md). Release 2.0.4 applies the Excel confirmation-footer fixes, scrollable result cards, edited-field bridge checks, readable background failures, cancellation and request guards. Run npm run build and npm test from this folder. Live Dropbox actions require separate manual QA; the test suite does not prove token lifecycle or every provider action.

## Upload and branding follow-up

Version 2.0.5 fixes the local-file staging pipeline and overlapping card marks. See [repair details](docs/FIX-2026-11-09-UPLOAD-BRANDING.md), [icon provenance](ICON-SOURCE.md), and [offline card screenshot](docs/screenshots/cards-2.0.5-offline.png). Local file uploads support up to 50 MiB, with exact paths entered without surrounding brackets. SDK staging and the final approved Dropbox upload are separate phases; only the final action changes Dropbox.

## Word document reading

Version 2.0.6 reads text from .docx documents up to 20 MiB. Ask Read a file normally; no conversion or pasted document text is required. Plain text is extracted locally and appears in the card and agent result. See [Word reader and log review](docs/WORD-READING-2026-11-09.md) for limits and verification. Older binary-retrieval-only notes describe historical versions.


## Current native confirmations and live QA

All eight Dropbox writes and both account mutations use native card roots with Cancel and action-specific confirmation. Upload uses a native Overwrite toggle, off by default, and the same footer actions as the other writes. Uploads accept existing local files only under Desktop, Documents, Downloads, Pictures, Movies/Videos, or Music in the user's home folder. VoiceOS passes an edited `overwrite` value through the confirmation bridge; the server treats a missing value as false. All other write-card arguments are free-form paths, revision IDs, or links. Revision IDs and raw ISO dates remain in model data but not visible result cards. See [live QA evidence](docs/QA-2026-11-10.md) and [upload toggle QA](docs/QA-2026-12-06-UPLOAD-TOGGLE.md). VoiceOS QA passed all 14 Dropbox actions on Mac and Windows. Upload notifications identify phases, not measured byte percentages.
