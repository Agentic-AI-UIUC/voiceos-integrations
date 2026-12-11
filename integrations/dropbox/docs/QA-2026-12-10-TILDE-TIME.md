# Dropbox 2.0.29 Windows QA (December 10, 2026)

Source commit: `8cecbc4` on PR #48. Build marker: `dropbox-composio-v31-local-upload-time`. VoiceOS confirmed publication of v2.0.29 to the existing share link.

## Local checks

`npm test`: 109 passed, 0 failed, 1 Windows symlink test skipped because creating that symlink needs privileges. `git diff --check` and PR CI passed. Tests cover `~/` and `~\` expansion before realpath, the existing allowed-folder boundary, and local date formatting with a zone label.

## Live VoiceOS Preview

VoiceOS started the v2.0.29 draft with 14 approved Dropbox actions and 17 tools total. The generated Edit draft initially used `@composio/core: latest` and failed npm peer resolution with Zod 3. I replaced only that disposable draft with the tested portable bundle and exact package pins, installed dependencies, and restarted Preview. The restart logged `dropbox-composio-v31-local-upload-time; version 2.0.29; 14 approved tools` and `Connected — discovered 17 tools`.

I requested an upload of the existing local file `~/Documents/VoiceOS Dropbox overwrite QA.txt` to `/VoiceOS Review QA 01/tilde-upload-qa-2026-12-10.txt`. The confirmation card preserved the `~/` path and showed Overwrite off. I confirmed it. VoiceOS reported the upload completed at that destination (56 B). The completed result card displayed `Modified: Dec 10, 5:56 PM CST`, matching the Windows local zone and including its abbreviation.

- [Tilde-path upload confirmation](screenshots/dropbox-2.0.29-tilde-upload-confirm.png)
- [Completed upload and local-time card](screenshots/dropbox-2.0.29-tilde-upload-completed.png)

## Release verification

VoiceOS displayed Published for v2.0.29 at https://api.voiceos.com/integration-share/sP1smIT5hsor/page. After updating from the share link, the installed shared package and manifest both reported v2.0.29. `node scripts/verify-installed.mjs C:\Users\prera\AppData\Roaming\VoiceOS\shared-integrations\sP1smIT5hsor` passed: exact dependency pins (`@composio/core`, `ajv`, `mammoth`, `yauzl`), portable startup, 14 Dropbox actions plus three account tools, fallback setup, and missing-key handling. Studio Preview dependency output was not used as publication evidence.
