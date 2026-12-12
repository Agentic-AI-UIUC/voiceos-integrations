# TikTok for VoiceOS

Check your TikTok stats and posts, and send videos and photo carousels from your computer to TikTok by voice. It runs through Composio with your own TikTok developer app. Every upload and post shows a confirmation card with Cancel and a send button.

Supports macOS and Windows. The [live gallery](screenshots/README.md) shows all 12 tools in VoiceOS on macOS. On Windows, the build, unit tests, native media checks and both verify runs pass on GitHub Actions Windows runners; the integration hasn't been run inside the Windows VoiceOS app yet. Install it from its [VoiceOS share page](https://api.voiceos.com/integration-share/-qdNbs6PxuSA/page).

## Set up

Once per team, you need:

- a TikTok developer app with Login Kit, the Content Posting API (Direct Post on) and the Display API, and the scopes `user.info.basic`, `user.info.profile`, `user.info.stats`, `video.list`, `video.upload` and `video.publish`. Under Login Kit → Web, add the redirect URI `https://backend.composio.dev/api/v1/auth-apps/add`, then click **Apply changes**;
- a custom TikTok auth config in Composio that uses that app. A Sandbox has its own client key (it starts with `sbaw`) and secret, separate from Production's: use the Sandbox's;
- your TikTok account connected in Composio, with status ACTIVE (next section).

### Connect your TikTok account

Until TikTok approves the app, you test it in a Sandbox, and a Sandbox only authorizes the TikTok accounts on its **Target users** list (up to 10). Add your account there before you connect it, and do all three steps in the same browser.

1. **Sign in on TikTok's website.** Open tiktok.com and sign in. **Use QR code**, scanned with the TikTok app, skips the password step. Check that your profile opens.
2. **Add yourself as a target user.** In TikTok for Developers, open your app → **Sandbox** → **Target users** → **Add account** → **Continue**. If TikTok asks you to add your account, agree. If it shows a sign-in page instead, copy that page's address and decode the part after `redirect_url=` with any URL decoder ([TikTok's Sandbox guide](https://developers.tiktok.com/doc/add-a-sandbox/) lists one for this step). Open the result, a link starting with `https://www.tiktok.com/auth/tt4d?`, in the same browser, and agree. The list can take up to an hour to show the account, but you can connect right away.
3. **Connect in Composio.** Open your TikTok auth config and click **Connect Account**. TikTok skips sign-in and shows its permissions screen: click **Authorize**. When the connection shows ACTIVE, copy its `ca_…` id. Keep Composio's callback identity verification off (Settings → General → Configuration): with it on, a connection started from the dashboard can't finish.

**If TikTok keeps sending you back to "Log in to TikTok"**, close that window and do the three steps in order. Signing in partway through doesn't reliably bring you back to the page that asked, and a Sandbox only authorizes accounts that are already target users. If TikTok says "Maximum number of attempts reached", it has paused sign-ins for a while: try the QR code, or wait and try again later. A connection that stays INITIATED never finished; start a new one once you're a target user.

### In VoiceOS

1. Open Integrations → TikTok → Configure and fill in:
   - **Composio project API key**: composio.dev → Settings → Project Settings → API Keys. Use a project key, not a `ck_` or `uak_` key.
   - **Composio user ID**: leave it at `default`: the integration then uses whichever Composio user owns the connection. Set it only to pin a specific user id.
   - **TikTok connected account ID**: the `ca_…` id from Composio → Connected accounts.
   - **Media relay token**: required for photo carousels when a relay is configured. See the relay setup below. Leave it empty for video-only use.

   These fields are temporary, for testing.
2. Keep **Ask before every action** on. With it off, VoiceOS skips the confirmation cards, so every upload is refused and nothing is sent.
3. Approve by clicking the card's button (**Send to drafts** or **Post**). Saying "yes" doesn't send a TikTok post yet: VoiceOS doesn't pass the card's approval along when you answer by voice.
4. For direct posts, set your TikTok account to **Private** first. Until TikTok audits the app, direct posts only work from a private account and stay **Only me**. On a public account VoiceOS says so instead of showing a Post card. Drafts work either way.
5. Drafts finish on your phone: tap the TikTok inbox notification.

On macOS, folder access is controlled in System Settings → Privacy & Security → Files and Folders. On Windows, allow VoiceOS through any folder-access controls you enabled.

**To disconnect**, delete the TikTok connection in Composio (Connected accounts) and clear the connected-account field. To also remove TikTok's access, open the TikTok app: Settings and privacy → Security and login → Manage app permissions.

## What you can say

- "How's my TikTok doing?"
- "What were my last 5 TikToks?" or "How did the cooking one do?"
- "Send my latest export to my TikTok drafts."
- "Send the one called demo to my drafts, caption 'day 3 of building VoiceOS'." TikTok drafts don't take captions, so switch on **Copy caption** on the card and paste it in TikTok.
- "Post my latest export to TikTok." You pick who can see it on the card; Post turns on once you do.
- "Post it with the caption 'day 3 of the build', add #ai and #buildinpublic, and tag @maya." The card adds the tags to the end of the caption once each and highlights them; you can still edit it before you click.
- "Just for my friends", "only my followers" or "only me". Until TikTok audits the app, direct posts are Only me.
- "Use the frame at 0:05 as the cover", "allow comments and duets", "label it AI-generated", "it's a paid partnership."
- "Did it go up?"

With a configured media relay:

- "Make a TikTok carousel from the photos I just AirDropped."
- "Send my last 5 screenshots to my TikTok drafts, and make the second one the cover."
- "Label these photos as AI-generated." The integration opens a drafts card so you can apply TikTok's label in the app; the direct-photo API cannot add it.

## What it can't do

- Post publicly. Until TikTok audits the app, direct posts are Only me.
- Put a caption on a video draft. TikTok doesn't accept one; use Copy caption.
- Edit, delete or schedule posts, like posts, read or reply to comments and messages, show trends, add sounds, show analytics beyond views, likes, comments and shares, or use more than one account.
- Read TikTok metrics for private posts or drafts. TikTok returns public posts only and cuts captions at 150 characters. Private posts and drafts sent through this integration appear separately in its local history.
- Open your Photos library. Export the photos to Downloads or Pictures first.
- Take `.webm` videos, videos over 4 GB, drafts longer than 10 minutes, or direct posts longer than your account allows.
- Add TikTok's AI-generated label to a direct photo post. Send those photos to drafts and add the label in TikTok.

## Privacy

- No AI model runs inside the integration. It calls Composio (`backend.composio.dev`, plus Composio's upload host for video files), the configured photo relay, and TikTok's image CDNs for profile pictures and post covers. Composio passes your video and post details to TikTok.
- Default searches use Downloads, Desktop and Movies (Videos on Windows) for videos, and Downloads, Desktop, Pictures and your screenshot folder for photos: the top level and two folders down. On request, it can read the selected video in Finder or File Explorer, or the one open in QuickTime on macOS. The agent sees file and folder names, never full paths.
- Photos are redrawn as new JPEGs before upload, which leaves their original metadata behind: camera details, capture time, GPS location and Content Credentials. Videos upload exactly as they are on your computer, so if your camera saved a location in the file, Composio and TikTok get it too.
- Photos sit on the media relay briefly so TikTok can fetch them, then they're deleted.
- The clipboard is used only when you switch on Copy caption.
- The photo cards' approval fingerprints prevent reuse across restarts. They're kept in `spent-receipts.json` (SHA-256 digests only), in `~/Library/Application Support/VoiceOS/integration-state/com.voiceos.generated.tiktok/` on macOS and `%APPDATA%\VoiceOS\integration-state\com.voiceos.generated.tiktok\` on Windows.
- In the same folder, `ledger.json` keeps up to 100 recent sends for 30 days, scoped to the current TikTok connection. It stores status, basenames and the captions, titles and descriptions you approved, clipped to 150 characters, with no keys or full file paths. Beside it, `ledger-pictures.json` keeps small stills (poster frames and photo thumbnails) of the 8 newest sends, so their cards survive a restart.
- Its logs leave out keys, account ids, file paths, captions and links.
- Your Composio key is sent only to `backend.composio.dev`.

## Windows

Windows 10/11 uses its built-in Windows PowerShell 5.1 and .NET image APIs for photo conversion, orientation, metadata removal, previews and caption copying. Downloads, Desktop, Pictures and Videos follow Windows known-folder locations, including redirected folders. Cloud-only placeholders are skipped; download them locally first. QuickTime selection is available only on macOS.

For video preview images and moving loops on Windows, install FFmpeg and put `ffmpeg.exe` on PATH (for example `winget install Gyan.FFmpeg`, then restart VoiceOS). Uploads, video metadata and status checks work without FFmpeg. HEIC and WebP decoding depends on Windows' installed image codecs; export as JPEG or PNG if decoding fails.

## Photo relay

`MEDIA_RELAY_BASE` in `src/config.ts` is empty, so the four photo tools are disabled until a relay is configured. `relay-worker/` contains the Cloudflare Worker implementation and deployment template. From that folder, run `npx wrangler@4.158.0 secret put RELAY_TOKEN`, then `npx wrangler@4.158.0 deploy`. Add your TikTok URL verification filename and contents to `vars.TIKTOK_VERIFICATION`, deploy, and verify the relay's `/p/` prefix in your TikTok developer app. Set `MEDIA_RELAY_BASE` in `src/config.ts` to that HTTPS origin and rebuild. Give testers the relay token through Configure; it stays out of the bundle.

## Development and validation

Edit `src/` and `confirm-card/`, then run:

```sh
bun install --frozen-lockfile
bun run build
bun test
bun run verify
bun verify.ts --package
```

The build generates `server.ts`, the manifest and read-only preview fixtures. The five-file shared package bundles its dependencies and runs without `node_modules`. All automated writes use loopback Composio/relay mocks; no automated test posts to a real account. `tests/windows.test.ts` also runs the native Windows photo, clipboard, file-discovery and FFmpeg paths on Windows.

Release work still includes a published VoiceOS share, team-owned TikTok/Composio setup and relay, replacement of temporary setup fields, transcript-hook and branding approvals, and TikTok's audit for public API posting.
