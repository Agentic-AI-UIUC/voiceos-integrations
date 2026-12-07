# Dropbox 2.0.28 upload toggle QA (Windows, December 6, 2026)

Published link: https://api.voiceos.com/integration-share/sP1smIT5hsor/page (v2.0.28). The installed draft and published package use `dropbox-composio-v30-upload-toggle`.

The Upload File card now says “If the file already exists, upload stops unless Overwrite is on.” It shows the local file path once, an Overwrite toggle off by default, and the native Cancel / Upload File footer. The Windows native select, whose popup had unreadable white text and covered the footer, is gone.

[Initial Windows default-off toggle screenshot](screenshots/qa-2026-12-06/upload-toggle-default-off-initial.png) shows the toggle and unobstructed footer. It predates the final copy edits, so the older help text and duplicate selected-file line are visible in that image. The final copy is verified in the manifest and local tests below.

Live VoiceOS Preview used `C:\Users\prera\Documents\VoiceOS Dropbox overwrite QA.txt` and `/VoiceOS Review QA 01/overwrite-toggle-qa.txt`:

1. Uploaded baseline text with `overwrite: false`: completed; Dropbox read back `VoiceOS Dropbox overwrite QA baseline 2026-12-06`.
2. Changed the local file to `VoiceOS Dropbox overwrite QA replacement 2026-12-06`. Confirmed the upload card with Overwrite off: VoiceOS reported a destination conflict; a Dropbox read still returned the baseline text.
3. Opened a new upload card with `overwrite: false`, switched the toggle on in the card, and confirmed. VoiceOS's tool log showed `overwrite: true`; the completed card showed 56 B, and a Dropbox read returned the replacement text. This verifies that the edited field reached the tool and changed the file.
4. Asked “Upload ... and overwrite it” without editing the card. [The Windows screenshot](screenshots/qa-2026-12-06/upload-voice-overwrite-on.jpg) shows the toggle on before confirmation and the native footer unobstructed. Confirming completed the upload to the existing destination. A later screenshot-only repeat of this card was cancelled without another upload.

The same local Word file and earlier Dropbox destination had identical Dropbox content hashes, so that trial could not demonstrate a content change. The distinct text fixtures above supplied the before and after check.

`npm test` passed 106 tests, with one Windows symlink privilege skip and no failures. The test process needed an unsandboxed Windows user lookup because `uv_os_get_passwd` returned ENOMEM in the restricted shell; the suite itself passed without code changes.

After publishing, the share page displayed v2.0.28. VoiceOS installed the share-link package in `shared-integrations/sP1smIT5hsor`. Its manifest and package both reported 2.0.28 and 17 tools. Installed dependency versions were `@composio/core` 0.28.0, `ajv` 8.17.1, `mammoth` 1.13.0, and `yauzl` 3.4.0. The verification command and output were:

The shared `server.ts`, `package.json`, and `widgetKit.ts` match the PR byte for byte after line-ending normalization. VoiceOS reordered fields in the published manifest and removed the toggle's explicit `value: false`; with that host normalization accounted for, its parsed manifest matches the PR. The live card was observed off by default when overwrite was not requested.

```text
node scripts/verify-installed.mjs 'C:\Users\prera\AppData\Roaming\VoiceOS\shared-integrations\sP1smIT5hsor'
C:\Users\prera\AppData\Roaming\VoiceOS\shared-integrations\sP1smIT5hsor: version 2.0.28 matches manifest/package/MCP; exact pins (@composio/core, ajv, mammoth, yauzl), portable startup, 14 Dropbox actions plus 3 account tools, 2-field fallback setup and missing-key handling passed
```

The current VoiceOS installer reported “Runtime: VoiceOS built-in Node” and did not include the previously documented `resources/bun-runtime/bun.exe`; this run used Node 24. The fresh shared install was verified directly, so a Studio Preview dependency log was not used as published-build evidence. After verification, the local owned Dropbox record was restored from backup and VoiceOS showed Dropbox under My Apps again.
