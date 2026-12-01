# Goodnotes for VoiceOS

Find exported notebooks by course or title, read a page aloud, open a PDF in your usual viewer, or turn dictation into a PDF for a lecture notebook.

## Set up notebook access

1. Put a few Goodnotes PDFs in a dedicated local folder. On iPad or iPhone, Auto Backup can supply PDF copies through Google Drive, OneDrive, Dropbox, or WebDAV. Download the folder locally on the computer running VoiceOS. On Mac, you can manually export PDFs, including to an iCloud Drive folder. Goodnotes’ own iCloud Sync keeps its library inside the app. [Auto Backup](https://support.goodnotes.com/hc/en-us/articles/7352786555279-How-to-Set-Up-Auto-Backup-in-Goodnotes) · [iCloud Sync and exported files](https://support.goodnotes.com/hc/en-us/articles/360003594175-Why-can-t-I-find-my-Goodnotes-files-in-iCloud-Drive)
2. Set **Goodnotes PDF folder** (`GOODNOTES_PDF_FOLDER`) to that folder’s absolute path. Subfolders are included. Use a dedicated folder because VoiceOS can request excerpts from any PDF in it. Image-only pages need a searchable export. In Goodnotes, choose **Flattened** and enable handwriting recognition. [PDF export settings](https://support.goodnotes.com/hc/en-us/articles/8537070839183-Choose-Between-Editable-and-Flattened-PDF-Export)
3. In a VoiceOS local integration project, load the included `voiceos.integration.json` with its server and platform launchers. For a generic stdio MCP client, use the launcher below and configure the same environment variables. The manifest defines editable confirmations for opening a file and saving a dictated page. [VoiceOS custom MCP setup](https://www.voiceos.com/guide/build-mcp-integration)

| Platform | Command | Arguments |
| --- | --- | --- |
| macOS | `/bin/zsh` | Full path to `run.sh` |
| Windows | `cmd.exe` | `/d`, `/c`, full path to `run.cmd` |

## Try it

| Say | What happens |
| --- | --- |
| “Find my biology notes.” | Matches notebook and folder names. If several match, select the relative path. |
| “Read page two of Biology Lab.” | Returns the embedded text from that page, its page number, and the total page count. |
| “Open my biology notes.” | Opens the selected PDF export in the computer’s default viewer. |
| “Add this to today's lecture notes.” | Shows the dictated title and text for review, then saves a separate PDF. In Goodnotes, open the lecture notebook and choose **Add Page → Import** to insert it. |

Dictated PDFs go to `Documents/Goodnotes Imports` by default. **Folder for dictated pages** (`GOODNOTES_IMPORT_FOLDER`) can point to another local folder outside the backup. A fresh filename preserves previous dictations. When using two devices, choose a folder available on both or transfer the prepared page to the device with Goodnotes. [Import into an existing notebook](https://support.goodnotes.com/hc/en-us/articles/7353717816463-Import-files-into-Goodnotes)

## Scope

Goodnotes’ documented AI connector generates new documents for import. I found no documented public interface for VoiceOS to read or append to an existing native notebook. PDF backups are one-way copies, so editing a backup would not update the notebook. This integration reads the downloaded export and creates an importable page. Its tools make no provider API calls. On a voice request, the selected text is returned to the VoiceOS host. [Goodnotes connector](https://support.goodnotes.com/hc/en-us/articles/15790373823887-Use-Goodnotes-in-ChatGPT-and-Claude)

Search uses names and folders. Reading supports PDFs up to 64 MiB and returns 6,000 characters at a time. Long pages expose a continuation offset. Unavailable cloud files, password-protected PDFs, and scans without recognized text have explicit outcomes. Dictation uses an embedded font and reports unsupported characters before saving.

## Run the tests

With Bun installed, run these commands in this folder.

```sh
bun install --frozen-lockfile
bun test
```

The tests start the MCP server over stdio with temporary notebooks. They cover discovery, ambiguous names, multi-page reading, unavailable files, symlink boundaries, image-only pages, and dictation round trips. macOS was exercised locally. A native Windows run and import into a student’s actual Goodnotes library are pending.
