# Dropbox 2.0.29 Windows QA (December 10, 2026)

Source commit: `8cecbc4` on PR #48. Build marker: `dropbox-composio-v31-local-upload-time`. The published share link is still v2.0.28 pending the release step.

## Local checks

`npm test`: 109 passed, 0 failed, 1 Windows symlink test skipped because creating that symlink needs privileges. `git diff --check` and PR CI passed. Tests cover `~/` and `~\` expansion before realpath, the existing allowed-folder boundary, and local date formatting with a zone label.

## Live VoiceOS Preview

VoiceOS started the v2.0.29 draft with 14 approved Dropbox actions and 17 tools total. The generated Edit draft initially used `@composio/core: latest` and failed npm peer resolution with Zod 3. I replaced only that disposable draft with the tested portable bundle and exact package pins, installed dependencies, and restarted Preview. The restart logged `dropbox-composio-v31-local-upload-time; version 2.0.29; 14 approved tools` and `Connected — discovered 17 tools`.

I requested an upload of the existing local file `~/Documents/VoiceOS Dropbox overwrite QA.txt` to `/VoiceOS Review QA 01/tilde-upload-qa-2026-12-10.txt`. The confirmation card preserved the `~/` path and showed Overwrite off. I confirmed it. VoiceOS reported the upload completed at that destination (56 B). The completed result card displayed `Modified: Dec 10, 5:56 PM CST`, matching the Windows local zone and including its abbreviation.

- [Tilde-path upload confirmation](screenshots/dropbox-2.0.29-tilde-upload-confirm.png)
- [Completed upload and local-time card](screenshots/dropbox-2.0.29-tilde-upload-completed.png)

## Release verification

Pending: republish the owned v2.0.29 app to the existing share link, install that share link fresh, and run `node scripts/verify-installed.mjs C:\Users\prera\AppData\Roaming\VoiceOS\shared-integrations\sP1smIT5hsor`. Studio Preview dependency output is not evidence of the published package.
