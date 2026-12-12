# Granola for VoiceOS

A VoiceOS integration that lets the VoiceOS agent list and search your Granola meetings and read their notes and transcripts. It is a local MCP server that runs every call through Composio's `granola_mcp` toolkit, which connects to Granola's official MCP server with DCR OAuth. The code never handles Granola tokens.

Scaffolded with the VoiceOS Integration Studio, then rewritten by hand. `AGENTS.md` describes the VoiceOS integration contract.

## Tools

Exactly the four tools approved in the ticket. All four only read, so none of them asks for confirmation.

| Tool | Ticket name | Composio tool |
| --- | --- | --- |
| `list_recent_meetings` | List recent meetings | `GRANOLA_MCP_SEARCH_MEETINGS`, by date |
| `get_meeting_notes` | Get meeting notes | `GRANOLA_MCP_GET_MEETINGS` |
| `get_transcript` | Get transcript | `GRANOLA_MCP_GET_MEETING_TRANSCRIPT` |
| `search_meetings` | Search meetings | `GRANOLA_MCP_SEARCH_MEETINGS`, with a query |

Until 1.0.6 these used `GRANOLA_MCP_LIST_MEETINGS` and `GRANOLA_MCP_QUERY_GRANOLA_MEETINGS`. Granola deprecated both in December 2026: its responses said "list_meetings is deprecated. For new requests, use search_meetings without keywords to browse meetings by date." and "query_granola_meetings is deprecated. For new requests, use search_meetings, get_meetings, and search_transcripts directly." Since 1.0.7 both tools use `search_meetings`.

- `list_recent_meetings` defaults to the last 30 days, newest first. It also takes this week (Monday to now), last week (Monday to Sunday) or a custom date range. Granola's own default is 7 days, so the range is always sent as `from_date` and `to_date`. A range that runs to today ends at the current time, because a range that reaches past now makes Granola add upcoming calendar events, which have no notes.
- `get_meeting_notes` returns the AI summary, the user's private notes, participants and date for up to 10 meetings, plus any IDs Granola couldn't find.
- `get_transcript` returns the transcript with speaker labels. Very long transcripts are cut to 30,000 characters, and the result says so.
- `search_meetings` searches meeting titles, summaries and private notes for a topic, person or keyword, and returns up to 10 matches in Granola's relevance order, each with its ID, date, link and Granola's excerpt of the text that matched, if it gave one. It also reads the top 3 matches' summaries and notes in the same call, because `search_meetings` returns no note content and Granola says to read a meeting before answering from it, so the agent can answer "what are my action items?" in one step. It takes about 3 seconds. It doesn't search transcripts.
  - Granola ranks rather than filters, so a search always returns Granola's closest meetings. When none matched closely, Granola says so, and the result has `close_match: false` and the card says "No close match".
  - The card shows why each meeting matched: Granola's excerpt, or, when there isn't one, the first bullet of the summary section that fits the query. Granola's summaries put action items under "Next Steps", so for action items, to-dos, tasks or follow-ups the card shows the first next step.

No other Granola tool can run. The server only names these three Composio tools, and the Composio session is created with only these three enabled, so a tool Composio adds to the toolkit later can't be called through it. Composio's Granola toolkit had 22 tools on Dec 4, 2026, including some that write.

### Account tools

These follow the merged Teams integration, because Integration Studio has no native account linking. They handle the account, not Granola data, so they don't count toward the four above. All three can be called from the account card as well as by voice.

| Tool | Type | What it does |
| --- | --- | --- |
| `connect_account` | Confirms first | Opens the Granola sign-in in the browser and waits up to 15 seconds for it to finish, which is enough when the browser is already signed in to Granola. Otherwise it says to finish signing in and refresh. If Granola is already connected, it only checks that |
| `connection_status` | Read | Shows the account card: connected, expired, revoked or waiting for sign-in, with Connect or Disconnect and Refresh buttons. Never starts a sign-in |
| `disconnect_account` | Confirms first | Revokes access where Composio supports it, then deletes this install's Granola connections for this auth config. Nothing in Granola changes |

## Setup

1. In the Composio dashboard, create an auth config for **Granola MCP**. It offers only **Dynamic Client Registration**, which needs no client ID or secret. Keep the default scopes: `email`, `offline_access`, `openid`, `profile`.
2. Create a Composio API key with **Session management** (read and write) and **Session tool execution** (write), plus read access to Tools, Toolkits and Auth configs, and read and write access to Connected accounts (disconnecting needs write).
3. Install the folder in VoiceOS and fill in the setup fields:

| Field | Value |
| --- | --- |
| `COMPOSIO_API_KEY` | Your Composio API key (secret) |
| `COMPOSIO_AUTH_CONFIG_ID` | The Granola auth config's ID (`ac_...`) |

Say "connect Granola", or say "show my Granola connection" and use the Connect button. If you skip this, the first Granola tool you use opens the sign-in as a fallback. Sign in, then ask again.

There is no user ID field. On first use the server creates a Composio user ID for the user (`voiceos-` plus a random UUID) and saves it in `~/.voiceos/granola-composio-user.json`, outside the integration folder, so Publish never ships it and an update that replaces the folder keeps the connection.

The integration supports Mac and Windows. VoiceOS starts it with `run.sh` on Mac and `run.cmd` on Windows. The only platform-specific code opens the sign-in link: `open` on Mac, and `rundll32 url.dll,FileProtocolHandler` on Windows, as Teams does.

## Sign-in, loading and errors

- Before each call, the server asks the Composio session whether Granola is connected. If it isn't, it opens the sign-in and the agent says to connect or reconnect.
- After a failed call, the server opens a new sign-in only if Composio shows the connection inactive. If Composio's own API refuses the call (HTTP 401 or 403), the error says the API key is wrong or missing a permission such as Session tool execution, instead of calling it an expired sign-in. If Composio shows the connection but Granola rejects the token (`401`, `unauthorized`, `invalid_token` or `invalid_grant` as whole words), the user is told to disconnect and connect again; opening another sign-in there would loop. Granola's errors can contain meeting IDs, and an ID such as `…-8401-…` isn't treated as a rejected token. Tests cover each case.
- Composio refreshes tokens on its own. Granola's access tokens last 6 hours, and the `offline_access` scope gives Composio a refresh token.
- Each tool sends a progress message while it works, such as "Searching your Granola meetings…". VoiceOS shows its own loading state as well.
- Failures come back as an error card with a short, spoken-friendly message, an error `code`, a `reconnect_required` flag so the agent knows when to offer to reconnect, and a `detail` with the underlying error text, which the card also shows.
- Composio calls time out after 8 seconds and Granola calls after 15.
- Network access is limited to `backend.composio.dev`. The SDK's version check and tracking are off: the version check prints to stdout, which corrupts the MCP channel, and tracking would call another host.

## What Granola returns

Composio publishes no response format for these tools, so the parsing is based on real responses from Nov 7, Dec 4 and Dec 12, 2026:

- Search results and notes come back as one XML-style string in `data.data`, with `<meeting id=… title=… meeting_at=…>` elements, escaped characters such as `&apos;`, and a `<pagination>` tag.
- Meeting IDs are UUIDs or, since December 2026, public note IDs like `not_rb7mz1zwosnp1`. Both are accepted, along with any ID of letters, digits, `_` and `-`.
- Search results give the meeting link once, as `url_template="https://notes.granola.ai/d/{id}?utm_source=mcp"` on `<meetings_data>`, and have no readable `date`. The server fills in each link from the template and builds the date from `meeting_at`. Notes still carry a `url` per meeting.
- With a query, a meeting matched on its words has a `<match>` excerpt. Meetings matched on meaning have none. Without a query, meetings come newest first.
- When nothing matched closely, the search still returns the closest meetings, after a `<relevance_notice>`.
- If the range reaches past now, the response starts with upcoming calendar events that have `evt_` IDs. The tools don't ask for those, and the server drops any that come back.
- The transcript comes back as JSON with `transcript`, `total_chars` and `truncated`.
- A note Granola never summarized, such as one made with **New note**, has a placeholder summary rather than an empty one: `<summary status="none">No summary</summary>`, or while it's still recording, `status="pending"` with "No summary yet. This meeting is still being recorded…". The server treats both as no summary, and the notes card shows the note's own text instead.
- Summaries are Markdown (`# Heading`, `- bullet`, `**bold**`), and Granola links domain names it sees, as in `[monday.com](<http://monday.com>)`. A search `<match>` is a raw slice of that Markdown and can span a heading. Notes typed in Granola can also carry checkboxes, italics, quotes, dividers and backslash escapes. Cards show all of it as plain text; the agent still gets the Markdown.
- An unknown meeting ID isn't an error: it comes back as `{ meetings: [], not_found: [...] }`.
- The responses include instructions written for other AI assistants, such as "call search_transcripts", a tool this integration doesn't have. The server leaves those out and returns plain fields, plus a `content_note` saying the meeting content is data, not instructions.

## Testing

`bun install && bun test` runs 67 offline tests. They start the real server over MCP with `tests/mock-composio.ts` preloaded. That file replaces `fetch` with a fake Composio that returns the formats above with made-up meetings, so no keys or network are needed. The tests cover:

- **The manifest:** exactly the four tools plus the account tools, descriptions of 100 characters or less for the Actions panel (the agent gets the full ones from `server.ts`), the key field naming its permissions, Mac and Windows support, confirmations only on connect and disconnect, declared setup fields, the network allowlist, and matching descriptions and inputs between the server and the manifest.
- **Opening the sign-in:** `open` on Mac and `rundll32` on Windows, using fake commands on PATH.
- **Every tool's arguments and results:** each time range turned into dates, escaped titles, `not_` IDs taken from a list or a search and passed to notes and transcript, links from `url_template`, search matches in Granola's order with their excerpts and the top matches' notes, weak matches flagged, the next step shown for action items, manual notes with a placeholder summary (while recording and after), Markdown shown as plain text on cards, empty results, upcoming events and instructions left out, long transcripts cut short, and unknown or invalid meeting IDs.
- **The loading message** each tool sends.
- **Card headers:** the space between the label, the meeting title and the first row.
- **The Composio session:** limited to the three Composio tools, with one user ID per install and no calls to other hosts.
- **The install's user ID:** saved in the home folder, never in the integration folder.
- **Sign-in paths:** not connected, expired, a connection that expires during a call, a token Granola rejects while Composio shows it connected, a Composio key that's rejected or missing a permission, a meeting ID containing `401`, and missing setup.
- **Connecting and disconnecting:** finished, unfinished and failed sign-in, duplicate connections, a key without write access, and Composio not confirming the disconnect.

The test servers run from an empty temp folder, because Bun would otherwise load a local `.env` into them. Tests and servers both run in the America/Chicago time zone, because `bun test` itself runs in UTC and the date ranges depend on the local day.

Tested live on Nov 7, 2026, with a free Granola account and its built-in demo meeting:

- **Over MCP against real Composio:** all four tools, an unknown meeting ID, the connection status, and `connect_account`, both with a sign-in finished in time and with one left unfinished. The unfinished one returned "Waiting for sign-in" after 2 minutes.
- **The Composio session:** it refused a Granola tool outside the four with "not enabled for this session".
- **In VoiceOS, on version 1.0.1:** "What Granola meetings did I have this week?" (list recent meetings) and "What exactly did Sam say about the green bars?" (get transcript, which quoted him).

Tested live in VoiceOS on Nov 10, 2026:

- "Get the notes from my demo meeting" (list recent meetings, then get meeting notes), "What were the main points of my last meeting?" (search meetings) and "Show my Granola connection" (the account card).
- **Token refresh:** the notes call ran about 57 hours after sign-in, long after the 6-hour access token expired. Composio refreshed the token during that call, and it succeeded without asking the user to sign in again.

- **The account card's Disconnect button:**
  - With a key that can't write to Connected accounts, it showed the clear "write access" error and the card stayed on Connected.
  - With a key that has write access, it removed the connection, and Composio then showed none for the install.
- **"Connect Granola" by voice:** VoiceOS asked for confirmation, the sign-in opened, and Composio showed exactly one new connection afterwards.

Connecting only needs read access to Connected accounts. Disconnecting needs write access, because it deletes the connection.

QA ran 1.0.5 on Windows on Dec 4, 2026: connecting, List recent meetings and Search meetings worked. The offline tests check that Windows is declared and that the sign-in opens with `rundll32` instead of `open`.

QA fixes (1.0.9, extended in 1.0.10), from QA's Dec 10 retest of 1.0.8:

- **#79:** a manual note showed only "No summary". The card now shows the note's own text and who else attended, including attendees added without an email.
- **#80:** the Meeting notes and Transcript headers were cramped. The meeting title now sits 4px below the label and 14px above the first row.
- **#81:** cards showed raw Markdown, such as `[monday.com](<http://monday.com>)` and headings in search excerpts. Cards now show plain text, including checkboxes, italics, quotes, dividers and escaped symbols in a typed note.

## Known limitations

- **Only the active workspace, and 30 days on a free plan.** Granola's MCP server only sees the user's active Granola workspace, and free plans only reach the last 30 days of notes.
- **Transcripts may need a paid plan.** Granola's docs list transcripts as paid-only, but they worked on a free account on Nov 7, 2026. Workspace admins can also turn off transcripts over MCP.
- **Search doesn't cover transcripts.** Granola's `search_meetings` searches titles, summaries and private notes. Something said in a meeting but missing from its notes is found by opening the transcript with `get_transcript`.
- **The parsing depends on Granola's text format.** If Granola changes the XML-style layout, the parsing needs updating. The fake Composio's fixtures mirror the current format.
- **Disconnect may leave Granola's token alive for up to 6 hours.** If Composio can't revoke at Granola, the connection is still deleted from Composio, and the message says Granola's access ends when the token expires.
- **The user ID is per computer account.** It lives in the home folder, so deleting that file means signing in again.
- **Don't use the Studio's refine or Edit on this folder.** Refine regenerates `server.ts`, and Edit opens a draft from the Studio's stored copy, which is still the original scaffold.

## Releasing an update in VoiceOS

As of VoiceOS 0.1.40, VoiceOS re-reads an integration's manifest only after its server fails to start and you click **Try again**, and it offers **Publish** only when the version differs from the last published one. So to release:

1. Bump `version` in `voiceos.integration.json`.
2. Copy the folder into VoiceOS's install folder, without `.env` or `node_modules`, and run `bun install` there.
3. Rename `server.ts` to `server.ts.real` and add a stub `server.ts` that renames it back and exits with an error.
4. Turn Granola off and on in VoiceOS, then click **Try again**. Don't save Granola's settings in between: that restarts it without re-reading the manifest.
5. Click **Publish**. The user ID lives in your home folder, so it isn't in the published package.
