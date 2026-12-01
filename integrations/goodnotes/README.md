# Goodnotes for VoiceOS

Ask VoiceOS to open your biology notes, read a lecture page aloud, or prepare text to paste into Goodnotes. Opening an original uses a saved Goodnotes link or a Mac shortcut. Reading uses the text in a local PDF backup. The student finishes each edit inside Goodnotes.

## Connect a course

1. Make a dedicated local folder, for example `Documents/Course notes`. Choose it in VoiceOS under **Goodnotes files folder**. Subfolders organize courses.
2. To read a note, put its searchable PDF export in that folder. Goodnotes Auto Backup on iPad or iPhone can create PDFs in Google Drive, OneDrive, or Dropbox. Download them locally. On Mac you can manually export to a folder, including iCloud Drive. Goodnotes' built-in iCloud Sync keeps its library inside the app. [Auto Backup](https://support.goodnotes.com/hc/en-us/articles/7352786555279-How-to-Set-Up-Auto-Backup-in-Goodnotes) · [iCloud Sync](https://support.goodnotes.com/hc/en-us/articles/360003594175-Why-can-t-I-find-my-Goodnotes-files-in-iCloud-Drive)
3. To open the original, use either of the options below. A PDF and an opener work independently. Give them the same name and course folder to show them as one note.

| Original opener | One-time setup |
| --- | --- |
| Saved Goodnotes link on Mac or Windows | Save an existing Goodnotes note link as a browser shortcut in your folder. For example, put `Biology/Cell membranes.webloc` (Mac) or `Biology/Cell membranes.url` next to `Biology/Cell membranes.pdf`. On Windows, use **New → Shortcut** and paste the HTTPS link. On Mac, drag the address from Safari to Finder and rename the bookmark. The supported hosts are `web.goodnotes.com` and `share.goodnotes.com`. The link opens in the app or browser according to the device. The student's Goodnotes sign-in and sharing permissions govern editing. [Goodnotes sharing](https://support.goodnotes.com/hc/en-us/articles/7353695997839-Share-a-document-for-collaboration) |
| Apple Shortcuts on Mac | In Shortcuts create a folder for note-opening shortcuts, and enter its name in **Goodnotes Shortcuts folder (Mac)**. Put only openers you trust here. If your device offers a Goodnotes action for the note, use it. You can also use **Open URLs** with an existing note link. Run the shortcut on this Mac to verify its destination. Name it `Biology/Cell membranes` to match the example PDF, or use a standalone note name. VoiceOS runs the selected shortcut by its identifier. A device-specific iPad action must also run on the Mac for this route to work. [Apple Shortcuts CLI](https://support.apple.com/guide/shortcuts-mac/run-shortcuts-from-the-command-line-apd455c82f02/mac) · [Goodnotes on recently opened notes](https://feedback.goodnotes.com/forums/191274-customer-suggestions-for-goodnotes/suggestions/36354577-shortcut) |

Adding a saved link to VoiceOS does not change Goodnotes sharing settings. Creating a new collaboration link in Goodnotes can grant access to others who have the link. Shortcuts using a native opener and PDF backups can be used without enabling link sharing.

## Try it

| Say | What happens |
| --- | --- |
| “Find my biology notes.” | The card lists matches with their course and available sources. The voice agent asks which note when several match. Hosts that support widget actions also show an Open button. |
| “Open my cell membranes notes.” | After review, opens the configured shortcut or saved Goodnotes link. If only a PDF is available, opens the backup in the usual viewer. You can also specifically request the original or the backup. |
| “Read page two.” | Reads the PDF backup, reports the page number, and offers the rest of long pages through a continuation offset. Handwriting needs a searchable export. [PDF export settings](https://support.goodnotes.com/hc/en-us/articles/8537070839183-Choose-Between-Editable-and-Flattened-PDF-Export) |
| “Add this to my lab notes.” | Review the destination and edit the dictated text. **Copy text** opens the configured original if available and replaces the clipboard. Place the cursor in the Goodnotes Text Tool and paste. With a PDF-only note, open its original yourself before pasting. [Goodnotes Text Tool](https://support.goodnotes.com/hc/en-us/articles/7353727615375-Type-text-with-the-Text-Tool) |
| “Add this to the note I have open.” | Review and copy the dictation without choosing a folder or opening another note. Paste at your cursor in Goodnotes. |
| “Make a page for today's lecture.” | Review and save a new PDF. In Goodnotes, open the note and choose **Add Page → Import**. On iPad, share the PDF to Goodnotes and select **Current Document → End of Document → Import**. [Goodnotes import instructions](https://support.goodnotes.com/hc/en-us/articles/7353717816463-Import-files-into-Goodnotes) |

Dictated pages go to `Documents/Goodnotes Imports` by default. To send a page to an iPad, choose a folder both devices can access under **Folder for dictated pages**. Use a folder outside your PDF backups.

## Local installation and testing

Load the files together in a local VoiceOS integration project. The manifest includes the five tools and their review cards. For a generic stdio client, use `/bin/zsh` with the absolute path to `run.sh` on macOS, or `cmd.exe /d /c` with the path to `run.cmd` on Windows. Configure the preferences as environment variables from `.env.example`. The Shortcuts folder alone is sufficient for opening notes on a Mac. [VoiceOS custom MCP setup](https://www.voiceos.com/guide/build-mcp-integration)

The server reads PDFs up to 64 MiB and returns up to 6,000 characters per page excerpt to the voice host. It has no credentials for the Goodnotes library. Goodnotes' published AI connector creates new documents for import. [Goodnotes connector](https://support.goodnotes.com/hc/en-us/articles/15790373823887-Use-Goodnotes-in-ChatGPT-and-Claude)

Run `bun install --frozen-lockfile` and `bun test`. If you change the review UI in `server.ts`, run `bun build-cards.ts` to refresh the manifest and run the tests again.
