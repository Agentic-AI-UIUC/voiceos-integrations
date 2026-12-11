# Monday.com integration — 1.0.2

## Platform and setup

This integration supports macOS and Windows (`supportedPlatforms: ["darwin", "win32"]`).
It ships with `run.sh` for macOS and `run.cmd` for Windows. The macOS launcher
has been tested in VoiceOS. Windows remains unverified.

[Install Monday.com in VoiceOS](https://api.voiceos.com/integration-share/kaRwBBcaqTCz/page).

For testing, enter your Composio API key in VoiceOS → Integrations → Monday.com → Setup.
This field is temporary and will be removed before release. `.env.example` documents
the `COMPOSIO_API_KEY` variable supplied by the host.

### Before the first connection: admin install

Monday only lets people sign in after an admin of that Monday account installs
the Composio app. Otherwise the browser says “App is not installed.” This is
needed once per Monday account, not once per user.

1. An admin of the Monday account opens
   [Install Composio in Monday.com](https://auth.monday.com/oauth2/authorize?client_id=96b038435fc029e045f9ba800e66fefa&response_type=install)
   and clicks **Install**. Installing for All Workspaces is fine.
2. Then anyone on that account connects as described below.

Non-admins can send the link to their admin. The waiting card has buttons to
open or copy it. The link installs into whichever Monday account the browser is
signed in to, so open it in the browser where the admin is signed in.

### Connecting

1. Say “connect me to Monday.com”. VoiceOS first checks the saved connection.
   If it's already connected, it says so and stops. Otherwise no status card is
   shown, and the **Connect Monday.com** card opens directly.

   ![Connect card](screenshots/connect/1connect_initial.png)
2. Click **Continue**. Your browser opens a fresh Monday sign-in tab, and the
   waiting card (**Authorization pending**) appears.

   ![Waiting card](screenshots/connect/2connect_pending.png)
3. Approve in the browser. The waiting card checks every few seconds for up to
   three minutes and switches to **Connected** when approval finishes. A desktop
   notification also confirms it.
4. The connected card names the linked user and account, for example “Connected
   as Alex Kim (alex@…) · Acme account”, so people with several Monday accounts can
   tell which one they linked. It also suggests something to try next.

   ![Connected card](screenshots/connect/3connect_finish.png)

The waiting card includes a **Seeing “App is not installed”?** box:

- **Install app (admin)** opens the install link in the default browser.
- **Copy install link** copies it, and the button shows **Copied** for two
  seconds. If VoiceOS blocks the clipboard, the link appears selected under the
  buttons and the button says **Press ⌘C** (Ctrl+C on Windows).
- If the wrong Monday account opens, copy the link into the browser where
  you're signed in to Monday as an admin.

![Waiting card after Copy install link, with the link shown](screenshots/connect/2connect_pending_copy.png)

### Recovering

Every connect opens a new sign-in tab. Composio sign-in links stop working once
visited, so the old tab can't be reused.

- **After installing the app:** say “I installed it” (or “connect me to
  Monday.com”). VoiceOS opens the Connect card again for a fresh sign-in.
- **Closed the sign-in tab, or the wrong account opened:** say “connect me to
  Monday.com” again. A pending connection doesn't block a new one.
- **Expired or revoked connection:** the status says so. Connect again.
- **Is it connected yet?** Ask “is Monday connected?” This only checks the
  status and doesn't open a tab.

### QA a fresh account

1. In Monday, remove the Composio app (Administration → Apps) so the account
   starts fresh, and disconnect Monday.com in VoiceOS.
2. Say “connect me to Monday.com” → **Continue**. The browser shows “App is not
   installed.”
3. On the waiting card, click **Install app (admin)** and install. Try **Copy
   install link** and check for **Copied**.
4. Say “I installed it” → **Continue**, then approve in the browser.
5. Check that the card switches to **Connected** with your name, email and
   account, then try “what's on my boards?”.

### Use your own Monday app (advanced, optional)

A Composio auth config ID only works with an API key from the same Composio
project. In production, VoiceOS supplies the key and can use this setting to
switch its default Monday app. To use your own Monday app, you must also supply
your own Composio project's API key.

1. In Monday, open your avatar → **Developers** → **Build app**. Under **OAuth**:
   - Add these scopes, which cover every tool in this integration:
     `me:read`, `boards:read`, `boards:write`, `updates:read`, `updates:write`,
     `users:read`, `teams:read`, `workspaces:read`.
     (Boards, groups, items and columns use `boards:*`; comments use
     `updates:*`; people and board members use `users:read` and `teams:read`;
     the workspace picker uses `workspaces:read`; `me:read` identifies the
     connected user.)
   - Set the redirect URI to `https://backend.composio.dev/api/v1/auth-apps/add`.
2. An admin installs the app in your Monday account from the app's page
   (Monday Developer Center → your app → **Install**).
3. In the Composio dashboard, open **Auth Configs** and create a Monday OAuth2
   config with your app's client ID, client secret and the same scopes. Copy its
   `ac_…` ID.
4. Open VoiceOS → Integrations → Monday.com → Setup → **Your own Monday app (advanced, optional)**,
   paste the ID, then say “connect me to Monday.com” again.

In this mode the install link above does not apply, and the waiting card shows
no install buttons. Clearing the setting returns to Composio's app; either
switch requires connecting again.

## Tools

The approved scope covers the ten categories below. Each row maps the approved
action to its manifest entry and shows any related entries that ship with it.

| Approved category | Approved action | Preparation helper | Related functionality to review |
| --- | --- | --- | --- |
| Create item | `create_item` | `prepare_create_item` | |
| Update item values | `update_item_values` | `prepare_update_item` | Also supports moving an item between groups on the same board. |
| Get items | `get_items` | | |
| Create update/comment | `create_comment` | `prepare_comment` | Posting also supports replies. `get_comments` reads threads. `edit_comment` and `delete_comment` change or remove the connected user's top-level updates. The helper also prepares those two actions. |
| Get boards | `get_boards` | | |
| Create board | `create_board` | `prepare_create_board` | |
| Delete board | `delete_board` | `prepare_delete_board` | |
| Manage users | `manage_users` | `prepare_manage_users` | `list_board_members` is a standalone read of board owners and direct subscribers. |
| Archive board | `archive_board` | `prepare_archive_board` | |
| Create group | `create_group` | `prepare_create_group` | |

Three account/setup tools support all ten categories. `connect_account` opens
browser authorization, `connection_status` checks the connection, and
`disconnect_account` unlinks it.

Monday.com saves its Composio user ID and connection references in
`~/.voiceos/monday-composio-user.json`, outside the integration install folder.
On first use, it copies any existing `.composio-auth.json` from the install
folder and leaves the original in place.

## Confirmation cards

All write confirmation cards use native Cancel and action buttons. Item,
board, and group creation let you edit the name and review the prepared
target or settings. Board visibility and top/bottom group placement use fixed
options. Choose the board, group, workspace, or relative position before the
card opens. With Create item pending, ask to change the board or group to get a
fresh confirmation for the same item. For other cards, cancel and make a new
request. Item updates show current and proposed values, including group moves.
Update deletion previews the text before permanent removal. Board deletion shows
which board will move to Trash. Membership changes show each person’s role and
warn about ownership changes or self-removal. Read-only lookups never ask for
confirmation by default.

Preparation tools resolve targets and build the arguments for the confirmation
cards. The manifest has **25 entries** across the ten approved actions, eight
preparation helpers, four related tools listed for review, and three
account/setup tools.

## Automated tests

From `integrations/monday/`, run:

```sh
bun install
bun test
```

The repository’s existing GitHub Actions workflow runs those commands for this
integration. The tests run offline with fixture credentials and account state.

`tests/server.test.ts` starts a disposable copy of the real server and calls it
over MCP using the real Composio SDK. `tests/mock-composio.ts` intercepts fetches
with local fixtures, rejects unexpected requests, and records browser launches.
The suite uses a temporary directory for server and authorization state and
cleans it up after closing the child server.

Coverage includes:

- The business tools, preparation helpers, and account tools, with input schemas
  and confirmation definitions checked against the manifest.
- Exact Composio operations and arguments, readback after writes, partial
  outcomes, invalid inputs, and rejection of stale confirmations.
- Read-only confirmation exclusions, result-card limits, empty responses, and
  pagination while retaining full response data.
- Connection notifications, notification failures, credential redaction, and
  timeout handling without repeating writes.
- Saved, pending, expired, revoked, and disabled account states, mocked OAuth
  completion and reuse, concurrent connects, and disconnect revocation and fallback.

These offline tests complement manual checks of card rendering and browser
authorization in VoiceOS and Monday.com. [Manual VoiceOS testing guide](AGENTS.md).
