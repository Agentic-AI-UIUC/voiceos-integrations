# Dropbox publication and Windows QA evidence

Share page: https://api.voiceos.com/integration-share/sP1smIT5hsor/page

On November 30, the public page returned HTTP 200 and displayed **v2.0.26**. The [current install-page screenshot](screenshots/qa-2026-11-30/published-install-page.png) shows a clean Dropbox icon and 17 tools, addressing the visual report in issue #66. The previous 2.0.25 publish attempt was rejected because the 14 Dropbox action definitions had no `inputSchema`. Commit `167d05e` adds the schema to the manifest generator. All three generated manifests now contain 17 tools with object input schemas; the package and installed VoiceOS record also show 2.0.26. The local suite passed **106 tests**, with **one Windows symlink test skipped**.

After installing the published link, the local `shared-integrations/sP1smIT5hsor` folder contained manifest v2.0.26 with 17 tools, `@composio/core` **0.28.0**, and `ajv` **8.17.1** in both `package.json` and installed `node_modules`. The updated `scripts/verify-installed.mjs` checks those pins plus `mammoth` and `yauzl` against the installed package, starts the shared server with VoiceOS's bundled Bun, and checks MCP/manifest parity. Run on Windows with:

```powershell
$env:DROPBOX_QA_RUNTIME = 'C:\Program Files\VoiceOS\resources\bun-runtime\bun.exe'
node .\scripts\verify-installed.mjs 'C:\Users\prera\AppData\Roaming\VoiceOS\shared-integrations\sP1smIT5hsor'
```

Actual output (exit code 0):

```text
C:\Users\prera\AppData\Roaming\VoiceOS\shared-integrations\sP1smIT5hsor: version 2.0.26 matches manifest/package/MCP; exact pins (@composio/core, ajv, mammoth, yauzl), portable startup, 14 Dropbox actions plus 3 account tools, 2-field fallback setup and missing-key handling passed
```

The separately supplied 22:46 startup log ended with “Draft installed on your computer. Try it live in Preview” and showed 0.32.0/8.20.0; it is Preview evidence. `verify-install-log.mjs` is not required for published-package verification.

The action screenshots and call summary below are from the **November 30 Windows VoiceOS Preview run of 2.0.25**, before the manifest-only publication fix. They establish the action and card behavior carried into 2.0.26; they do not establish macOS behavior, live token expiry, or edited confirmation-field dispatch. Mac and Windows host QA is assigned to the VoiceOS team for Cancel dispatch and edited-card arguments; the integration author cannot run Mac QA locally.

## Selected cards

| Action | Windows evidence |
| --- | --- |
| List files in folder | [Root listing](screenshots/qa-2026-11-30/list-root.png), [after deletion](screenshots/qa-2026-11-30/list-root-after-delete.png) |
| Search files and folders | [Completed](screenshots/qa-2026-11-30/search-completed.png) |
| Get file or folder metadata | [Completed](screenshots/qa-2026-11-30/metadata-completed.png) |
| Read a file | [Plain text](screenshots/qa-2026-11-30/read-text-completed.png), [Word text](screenshots/qa-2026-11-30/read-word-completed.png) |
| Upload File | [Add confirmation](screenshots/qa-2026-11-30/upload-add-confirm.png), [Cancel](screenshots/qa-2026-11-30/upload-add-cancel.png), [Add completed](screenshots/qa-2026-11-30/upload-add-completed.png), [existing-path conflict](screenshots/qa-2026-11-30/upload-add-conflict.png), [Overwrite confirmation](screenshots/qa-2026-11-30/upload-overwrite-confirm.png), [Overwrite completed](screenshots/qa-2026-11-30/upload-overwrite-completed.png) |
| Create folder | [Confirm](screenshots/qa-2026-11-30/create-folder-confirm.png), [Cancel](screenshots/qa-2026-11-30/create-folder-cancel.png), [completed](screenshots/qa-2026-11-30/create-folder-completed.png) |
| Copy file or folder | [Confirm](screenshots/qa-2026-11-30/copy-confirm.png), [Cancel](screenshots/qa-2026-11-30/copy-cancel.png), [completed](screenshots/qa-2026-11-30/copy-completed.png) |
| Move file or folder | [Confirm](screenshots/qa-2026-11-30/move-confirm.png), [Cancel](screenshots/qa-2026-11-30/move-cancel.png), [completed](screenshots/qa-2026-11-30/move-completed.png) |
| List file revisions | [Completed with readable dates](screenshots/qa-2026-11-30/revisions-completed.png) |
| Restore file to specific revision | [Confirm](screenshots/qa-2026-11-30/restore-confirm.png), [completed](screenshots/qa-2026-11-30/restore-completed.png) |
| Create shared link | [Confirm](screenshots/qa-2026-11-30/create-link-confirm.png), [Cancel](screenshots/qa-2026-11-30/create-link-cancel.png), [completed](screenshots/qa-2026-11-30/create-link-completed.png) |
| List shared links | [Link returned](screenshots/qa-2026-11-30/list-links-completed.png), [empty after revoke](screenshots/qa-2026-11-30/list-links-after-revoke.png) |
| Revoke shared link | [Confirm](screenshots/qa-2026-11-30/revoke-link-confirm.png), [Cancel](screenshots/qa-2026-11-30/revoke-link-cancel.png), [completed](screenshots/qa-2026-11-30/revoke-link-completed.png) |
| Delete file or folder | [Confirm](screenshots/qa-2026-11-30/delete-confirm.png), [Cancel](screenshots/qa-2026-11-30/delete-cancel.png), [completed](screenshots/qa-2026-11-30/delete-completed.png) |

## Redacted execution log summary

The supplied 2.0.25 Preview log started with `dropbox-composio-v27-foreground-reads`, reported **14 approved Dropbox actions**, and discovered **17 tools** including account management. It recorded these successful calls in order (local time):

| Time | Call | Observed outcome |
| --- | --- | --- |
| 21:25:35 | `list_files` | Two root folders |
| 21:26:35 | `create_folder` | QA folder created |
| 21:27:45 | `upload_file` | Word document added |
| 21:34:33 | `upload_file` | Text file added after correcting its local path |
| 21:35:26 | `read_file` | Text file read |
| 21:35:52 | `search_files` | QA folder found |
| 21:36:24 | `get_metadata` | Word metadata returned |
| 21:38:23 | `read_file` | Word text extracted |
| 21:39:31 | `copy_item` | Copy created |
| 21:41:34 | `move_item` | Copy moved |
| 21:44:39 | `upload_file` | Existing Word file overwritten |
| 21:45:40 | `list_revisions` | Two revisions returned |
| 21:47:25 | `restore_revision` | Earlier revision restored |
| 21:48:39 | `create_shared_link` | Viewer link created |
| 21:50:07 | `list_shared_links` | One link returned |
| 21:51:56 | `revoke_shared_link` | Link revoked |
| 21:52:39 | `list_shared_links` | No links returned |
| 21:53:38 | `delete_item` | QA folder deleted |
| 21:54:05 | `list_files` | Original two root folders remained |

The original log also contains expected failed uploads: a text file was initially requested from a nonexistent local path, and Add mode refused an existing Dropbox destination. The user corrected the text-file path and deliberately used Overwrite for the later upload. Cancelled confirmations have corresponding screenshots and no tool invocation in the supplied log for those cancelled attempts. Full provider payloads were omitted from this summary because they contain temporary signed download URLs, revision identifiers, and shared-link tokens.
