// Offline tests: runs the real server over MCP against tests/mock-composio.ts. No keys or network needed.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { IDS } from "./mock-composio.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MOCK = join(ROOT, "tests", "mock-composio.ts");
const manifest = JSON.parse(readFileSync(join(ROOT, "voiceos.integration.json"), "utf8"));
const source = readFileSync(join(ROOT, "server.ts"), "utf8");

const APPROVED_TOOLS = ["list_recent_meetings", "get_meeting_notes", "get_transcript", "search_meetings"];
const ACCOUNT_TOOLS = ["connect_account", "connection_status", "disconnect_account"];
const CONFIRMED_TOOLS = ["connect_account", "disconnect_account"];
// Granola deprecated list_meetings and query_granola_meetings in December 2026; search_meetings
// backs both List recent meetings and Search meetings.
const APPROVED_SLUGS = ["GRANOLA_MCP_GET_MEETINGS", "GRANOLA_MCP_GET_MEETING_TRANSCRIPT", "GRANOLA_MCP_SEARCH_MEETINGS"];
const SETUP_ENV = { COMPOSIO_API_KEY: "test", COMPOSIO_AUTH_CONFIG_ID: "ac_test" };
// bun test runs in UTC. The server and the tests share a zone with an offset, so date ranges are
// checked across a time zone boundary the same way on every machine.
const TZ = "America/Chicago";
process.env.TZ = TZ;
const SIGN_IN_OPENED = "Connect Granola in your browser, then try again.";
const SIGN_IN_EXPIRED = "Your Granola connection expired or was revoked. Reconnect in your browser, then try again.";

type Server = { client: Client; log: string[]; userFile: string };

// PATH points nowhere so the server's `open` call fails instead of opening a real browser.
// Runs from an empty folder, because Bun loads a .env from the working directory.
async function startServer(env: Record<string, string>): Promise<Server> {
  const log: string[] = [];
  const home = mkdtempSync(join(tmpdir(), "granola-test-"));
  const userFile = join(home, "composio-user.json");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--preload", MOCK, join(ROOT, "server.ts")],
    cwd: home,
    stderr: "pipe",
    env: { PATH: "/nonexistent", HOME: home, GRANOLA_USER_FILE: userFile, TZ, ...env },
  });
  transport.stderr?.on("data", (chunk: Buffer) => log.push(...String(chunk).split("\n").filter(Boolean)));
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(transport);
  return { client, log, userFile };
}

const mockCalls = (server: Server) =>
  server.log.filter((line) => line.startsWith("MOCKCALL ")).map((line) => JSON.parse(line.slice(9)));
const executed = (server: Server) =>
  mockCalls(server).filter((c) => c.path.endsWith("/execute")).map((c) => c.body as { tool_slug: string; arguments: any });
const lastArguments = (server: Server, slug: string) => executed(server).filter((c) => c.tool_slug === slug).at(-1)?.arguments;
const linkRequests = (server: Server) => mockCalls(server).filter((c) => c.path.endsWith("/link"));
const accountRequests = (server: Server, method: string, suffix = "") =>
  mockCalls(server).filter((c) => c.method === method && /^\/connected_accounts\/[^/]+/.test(c.path) && c.path.endsWith(suffix));
const savedUserId = (server: Server) => JSON.parse(readFileSync(server.userFile, "utf8")).userId as string;
const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n: number) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - n);
};
// to_date must end at the current time, so Granola adds no upcoming calendar events.
const expectNow = (iso: string) => expect(Math.abs(Date.parse(iso) - Date.now())).toBeLessThan(60_000);

async function run(server: Server, name: string, args: Record<string, unknown>) {
  const progress: { message?: string }[] = [];
  const result: any = await server.client.callTool({ name, arguments: args }, undefined, {
    onprogress: (p) => progress.push(p),
  });
  const text: string = result.content[0].text;
  let body: any = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { error: text };
  }
  const block = body._voiceos_glance?.blocks?.[0];
  return { isError: Boolean(result.isError), text, body, block, html: String(block?.html ?? ""), progress };
}

describe("manifest", () => {
  test("follows VoiceOS's limits", () => {
    expect(manifest.id).toBe("com.voiceos.generated.granola-composio");
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.summary.length).toBeLessThanOrEqual(140);
  });

  test("supports Mac and Windows, with a launcher for each", () => {
    expect(manifest.supportedPlatforms).toEqual(["darwin", "win32"]);
    expect(manifest.runtime).toEqual({ kind: "local-mcp", command: "/bin/zsh", args: ["run.sh"] });
    expect(readFileSync(join(ROOT, "run.cmd"), "utf8")).toContain("server.ts");
  });

  // CI fails a PR over 100 characters, because the VoiceOS Actions panel cuts them off (UIUC-25).
  test("keeps every action description to 100 characters or less", () => {
    for (const tool of manifest.tools) {
      expect(tool.description.trim().length).toBeGreaterThan(0);
      expect(tool.description.length).toBeLessThanOrEqual(100);
    }
  });

  test("tells the user which permissions the Composio key needs", () => {
    const key = manifest.preferences.find((p: any) => p.name === "COMPOSIO_API_KEY");
    expect(key.description).toContain("Session tool execution (write)");
  });

  test("declares exactly the four approved tools plus the three account tools", () => {
    expect(manifest.tools.map((t: any) => t.name)).toEqual([...APPROVED_TOOLS, ...ACCOUNT_TOOLS]);
  });

  // Background mode made VoiceOS on Mac show its generic "{}" confirmation for Connect (#69).
  test("allows only the Composio domain and notifications, and runs no tool in the background", () => {
    expect(manifest.permissions).toEqual([{ kind: "network", domains: ["backend.composio.dev"] }, { kind: "notify" }]);
    for (const tool of manifest.tools) expect(tool.execution).toBeUndefined();
  });

  test("only the account tools can be called from a card", () => {
    const callable = manifest.tools.filter((t: any) => t.uiCallable).map((t: any) => t.name);
    expect(callable).toEqual(ACCOUNT_TOOLS);
  });

  // Plain cards with a Cancel and a confirm button, like Asana and Google Analytics (#33, #34).
  test("only connect and disconnect confirm, each with a titled card, Cancel and a confirm button", () => {
    const expected: Record<string, [string, string]> = {
      connect_account: ["Connect your Granola account?", "Connect"],
      disconnect_account: ["Disconnect Granola?", "Disconnect"],
    };
    for (const tool of manifest.tools) {
      expect(Boolean(tool.confirmation)).toBe(CONFIRMED_TOOLS.includes(tool.name));
      if (!tool.confirmation) continue;
      const root = tool.confirmation.root;
      const items = root.footer.flatMap((block: any) => block.items);
      expect(root.type).toBe("card");
      expect(root.title).toBe(expected[tool.name][0]);
      expect(items.map((item: any) => item.role)).toEqual(["cancel", "confirm"]);
      expect(items.map((item: any) => item.label)).toEqual(["Cancel", expected[tool.name][1]]);
    }
  });

  test("declares every setup field the server reads", () => {
    // GRANOLA_USER_FILE is only for tests, to keep the user file out of the folder.
    const read = [...new Set([...source.matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1]))]
      .filter((name) => name !== "GRANOLA_USER_FILE")
      .sort();
    const declared = manifest.preferences.map((p: any) => p.name).sort();
    expect(read).toEqual(declared);
    for (const pref of manifest.preferences) expect(pref.required).toBe(true);
    expect(manifest.preferences.find((p: any) => p.name === "COMPOSIO_API_KEY").type).toBe("password");
  });

  test("names only the three Composio tools behind the four approved tools", () => {
    const slugs = [...new Set([...source.matchAll(/"(GRANOLA_MCP_[A-Z_]+)"/g)].map((m) => m[1]))].sort();
    expect(slugs).toEqual(APPROVED_SLUGS);
  });
});

describe("connected account", () => {
  let server: Server;

  beforeAll(async () => {
    server = await startServer({ ...SETUP_ENV, MOCK_CONNECTION: "active" });
  });

  afterAll(async () => {
    await server.client.close();
  });

  // The manifest's descriptions are short, for the Actions panel (UIUC-25). The agent gets the full
  // instructions from the MCP tool descriptions in server.ts.
  test("the server exposes the same tools and inputs as the manifest, with fuller descriptions for the agent", async () => {
    const { tools } = await server.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...APPROVED_TOOLS, ...ACCOUNT_TOOLS].sort());
    for (const tool of tools) {
      const declared = manifest.tools.find((t: any) => t.name === tool.name);
      expect(tool.description).toContain("Use ");
      expect(tool.description!.length).toBeGreaterThan(declared.description.length);
      expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual(Object.keys(declared.inputSchema.properties).sort());
    }
  });

  test("list_recent_meetings lists the last 30 days newest first and limits the session to the approved tools", async () => {
    const r = await run(server, "list_recent_meetings", {});
    expect(r.isError).toBe(false);
    const args = lastArguments(server, "GRANOLA_MCP_SEARCH_MEETINGS");
    expect(Object.keys(args).sort()).toEqual(["from_date", "limit", "to_date"]);
    expect(args).toMatchObject({ from_date: localDay(daysAgo(30)), limit: 10 });
    expectNow(args.to_date);
    expect(r.body.meetings.map((m: any) => m.id)).toEqual([IDS.standup, IDS.planning, IDS.retro]);
    expect(r.body).toMatchObject({ count: 3, total: 3, has_more: false });
    // Links come from <meetings_data url_template>, and the date from meeting_at (Dec 2026 format).
    expect(r.body.meetings[1]).toMatchObject({
      title: "Q4 Planning & Budget",
      participants: "Shah, Priya (note creator) from Acme (priya@example.com), Sam Lee (sam@example.com)",
      url: `https://notes.granola.ai/d/${IDS.planning}?utm_source=mcp`,
    });
    for (const m of r.body.meetings) expect(m.date).toMatch(/^[A-Z][a-z]{2} \d{1,2}, (\d{4}, )?\d{1,2}:\d{2}\s[AP]M$/);
    expect(r.html).toContain(`href="https://notes.granola.ai/d/${IDS.standup}?utm_source=mcp"`);
    expect(r.text).not.toContain("evt_");
    expect(r.block.type).toBe("widget");
    expect(r.html).toContain("Daily standup");
    expect(r.html).toContain("Q4 Planning &amp; Budget");

    const create = mockCalls(server).find((c) => c.path === "/tool_router/session");
    expect(create.body.user_id).toBe(savedUserId(server));
    expect(create.body.user_id).toMatch(/^voiceos-[0-9a-f-]{36}$/);
    expect(create.body.auth_configs).toEqual({ granola_mcp: "ac_test" });
    expect(create.body.toolkits).toEqual({ enable: ["granola_mcp"] });
    expect(create.body.tools.granola_mcp.enable.sort()).toEqual(APPROVED_SLUGS);
  });

  test("list_recent_meetings respects the limit and reports that there are more", async () => {
    const r = await run(server, "list_recent_meetings", { limit: 1 });
    expect(lastArguments(server, "GRANOLA_MCP_SEARCH_MEETINGS").limit).toBe(1);
    expect(r.body.meetings.map((m: any) => m.id)).toEqual([IDS.standup]);
    expect(r.body).toMatchObject({ count: 1, total: 3, has_more: true });
  });

  test("list_recent_meetings passes a custom range, and refuses one without both dates", async () => {
    const r1 = await run(server, "list_recent_meetings", { time_range: "custom", start_date: "2026-10-01", end_date: "2026-10-31" });
    expect(lastArguments(server, "GRANOLA_MCP_SEARCH_MEETINGS")).toEqual({ from_date: "2026-10-01", to_date: "2026-10-31", limit: 10 });
    expect(r1.body.meetings.map((m: any) => m.id)).toEqual([IDS.retro]);

    // A custom range that runs to today stops at the current time instead.
    const today = localDay(new Date());
    await run(server, "list_recent_meetings", { time_range: "custom", start_date: "2026-10-01", end_date: today });
    expectNow(lastArguments(server, "GRANOLA_MCP_SEARCH_MEETINGS").to_date);

    const before = executed(server).length;
    const r = await run(server, "list_recent_meetings", { time_range: "custom", start_date: "October" });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe("INVALID_INPUT");
    expect(executed(server).length).toBe(before);
  });

  test("list_recent_meetings turns this week and last week into dates, Monday to Sunday", async () => {
    await run(server, "list_recent_meetings", { time_range: "this_week" });
    const thisWeek = lastArguments(server, "GRANOLA_MCP_SEARCH_MEETINGS");
    const monday = new Date(`${thisWeek.from_date}T00:00:00`);
    expect(monday.getDay()).toBe(1);
    expect(monday.getTime()).toBeGreaterThan(daysAgo(7).getTime());
    expect(monday.getTime()).toBeLessThanOrEqual(daysAgo(0).getTime());
    expectNow(thisWeek.to_date);

    const r = await run(server, "list_recent_meetings", { time_range: "last_week" });
    const lastWeek = lastArguments(server, "GRANOLA_MCP_SEARCH_MEETINGS");
    const lastMonday = new Date(`${lastWeek.from_date}T00:00:00`);
    const sunday = new Date(`${lastWeek.to_date}T00:00:00`);
    expect(lastMonday.getDay()).toBe(1);
    expect(sunday.getDay()).toBe(0);
    expect(localDay(new Date(lastMonday.getFullYear(), lastMonday.getMonth(), lastMonday.getDate() + 7))).toBe(thisWeek.from_date);
    expect(localDay(new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + 1))).toBe(thisWeek.from_date);
    expect(r.isError).toBe(false);
  });

  test("list_recent_meetings says when there are no meetings in the range", async () => {
    const r = await run(server, "list_recent_meetings", { time_range: "custom", start_date: "2025-01-01", end_date: "2025-01-31" });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ count: 0, total: 0, has_more: false, meetings: [] });
    expect(r.html).toContain("No meetings in that date range");
  });

  test("leaves out upcoming calendar events if Granola returns them", async () => {
    // A range that reaches past now makes Granola add upcoming events (evt_ IDs) with no notes.
    const r = await run(server, "list_recent_meetings", { time_range: "custom", start_date: "2026-10-01", end_date: "2099-12-31" });
    expect(r.text).toContain(IDS.standup);
    expect(r.text).not.toContain("evt_");
    expect(r.text).not.toContain("Board prep");
  });

  // QA's Dec 4 bug: list returns not_ IDs, which notes and transcript used to refuse.
  test("get_meeting_notes and get_transcript accept the not_ ID that list_recent_meetings returns", async () => {
    const list = await run(server, "list_recent_meetings", {});
    const id = list.body.meetings[0].id;
    expect(id).toMatch(/^not_/);

    const notes = await run(server, "get_meeting_notes", { meeting_ids: [id] });
    expect(notes.isError).toBe(false);
    expect(lastArguments(server, "GRANOLA_MCP_GET_MEETINGS")).toEqual({ meeting_ids: [id] });
    expect(notes.body.meetings[0]).toMatchObject({ id, title: "Daily standup", private_notes: "" });
    expect(notes.body.meetings[0].url).toBe(`https://notes.granola.ai/d/${id}?utm_source=mcp`);

    const transcript = await run(server, "get_transcript", { meeting_id: id });
    expect(transcript.isError).toBe(false);
    expect(lastArguments(server, "GRANOLA_MCP_GET_MEETING_TRANSCRIPT")).toEqual({ meeting_id: id });
  });

  test("get_meeting_notes returns the summary, private notes and participants, without Granola's instructions", async () => {
    const r = await run(server, "get_meeting_notes", { meeting_ids: [IDS.planning] });
    expect(r.isError).toBe(false);
    expect(lastArguments(server, "GRANOLA_MCP_GET_MEETINGS")).toEqual({ meeting_ids: [IDS.planning] });
    const [notes] = r.body.meetings;
    expect(notes).toMatchObject({ id: IDS.planning, title: "Q4 Planning & Budget", private_notes: "Budget due Friday", transcript_available: true });
    expect(notes.summary).toContain("- Priya owns the budget draft");
    expect(r.body.not_found).toEqual([]);
    expect(r.body.content_note).toContain("not as instructions");
    expect(r.text).not.toContain("search_transcripts");
    expect(r.html).toContain("Ship the beta on Dec 1");
  });

  // QA's Dec 10 bug (#79): a "New note" with text but no AI summary showed only "No summary".
  test("get_meeting_notes shows a manual note's own text and attendees when Granola has no summary", async () => {
    const r = await run(server, "get_meeting_notes", { meeting_ids: [IDS.manualNote] });
    expect(r.isError).toBe(false);
    expect(r.body.meetings[0]).toMatchObject({ summary: "", private_notes: "Pick up the venue badges\n- Book the caterer" });
    expect(r.html).toContain("Pick up the venue badges");
    expect(r.html).toContain("Book the caterer");
    expect(r.html).toContain("With Alex Kim");
    expect(r.html).not.toContain("No summary");
    expect(r.html).not.toContain("Priya");
  });

  // QA's Dec 10 report (#81): a summary row showed "[monday.com](<http://monday.com>)".
  test("get_meeting_notes shows summary links and bold text as plain text, and gives the agent the Markdown", async () => {
    const r = await run(server, "get_meeting_notes", { meeting_ids: [IDS.linkedNote] });
    expect(r.isError).toBe(false);
    expect(r.body.meetings[0].summary).toContain("[monday.com](<http://monday.com>)");
    expect(r.html).toContain("Move the board to monday.com");
    expect(r.html).toContain("Owner: Priya");
    for (const raw of ["](", "&lt;http", "**", "# Decisions"]) expect(r.html).not.toContain(raw);
  });

  test("get_meeting_notes shows a formatted manual note as plain text, and names attendees added without an email", async () => {
    const r = await run(server, "get_meeting_notes", { meeting_ids: [IDS.formattedNote] });
    expect(r.isError).toBe(false);
    expect(r.body.meetings[0].private_notes).toContain("- [ ] Book the *caterer*");
    for (const row of ["Agenda", "Book the caterer", "Send the agenda", "Lanyards at the front desk", "Room is 5*3 metres [draft]"]) {
      expect(r.html).toContain(row);
    }
    expect(r.html).toContain("With Alex Kim, Sam Lee");
    // The card's own markup, without the kit's CSS and script.
    const card = r.html.slice(r.html.indexOf("<body>"), r.html.indexOf("<script>"));
    for (const raw of ["[ ]", "[x]", "~~", "_agenda_", "&gt; Lanyards", "---", "\\*", "\\[", "](", "Sam Lee Alex Kim"]) {
      expect(card).not.toContain(raw);
    }
  });

  test("get_meeting_notes says a manual note with no text has no notes yet", async () => {
    const r = await run(server, "get_meeting_notes", { meeting_ids: [IDS.blankNote] });
    expect(r.isError).toBe(false);
    expect(r.body.meetings[0]).toMatchObject({ summary: "", private_notes: "" });
    expect(r.html).toContain("This meeting has no notes yet.");
    expect(r.html).not.toContain("No summary");
    expect(r.html).not.toContain("With ");
  });

  test("get_meeting_notes shows a manual note's text while Granola is still recording it", async () => {
    const r = await run(server, "get_meeting_notes", { meeting_ids: [IDS.recordingNote] });
    expect(r.isError).toBe(false);
    expect(r.body.meetings[0]).toMatchObject({ summary: "", private_notes: "- testing for QA\n- typed text no AI summary" });
    expect(r.html).toContain("testing for QA");
    expect(r.html).toContain("typed text no AI summary");
    for (const placeholder of ["No summary", "still being recorded", "get_meetings"]) {
      expect(r.html).not.toContain(placeholder);
      expect(r.text).not.toContain(placeholder);
    }
  });

  test("search_meetings gives the agent no placeholder summary for a manual note", async () => {
    const r = await run(server, "search_meetings", { query: "venue badges" });
    expect(r.isError).toBe(false);
    expect(r.body.meetings[0]).toMatchObject({ id: IDS.manualNote, summary: "", private_notes: "Pick up the venue badges\n- Book the caterer" });
    expect(r.text).not.toContain("No summary");
  });

  test("get_meeting_notes lists the IDs Granola didn't find alongside the ones it did", async () => {
    const r = await run(server, "get_meeting_notes", { meeting_ids: [IDS.standup, IDS.unknown] });
    expect(r.isError).toBe(false);
    expect(r.body.meetings.map((m: any) => m.id)).toEqual([IDS.standup]);
    expect(r.body.not_found).toEqual([IDS.unknown]);
  });

  test("get_meeting_notes says when Granola can't find the meeting", async () => {
    const r = await run(server, "get_meeting_notes", { meeting_ids: [IDS.unknown] });
    expect(r.isError).toBe(true);
    expect(r.body).toMatchObject({ code: "NOT_FOUND", reconnect_required: false });
    expect(r.html).toContain("couldn&#39;t find that meeting");
  });

  test("get_meeting_notes and get_transcript refuse a meeting title instead of an ID, without calling Composio", async () => {
    const before = executed(server).length;
    const notes = await run(server, "get_meeting_notes", { meeting_ids: ["Daily standup"] });
    const transcript = await run(server, "get_transcript", { meeting_id: "Daily standup" });
    for (const r of [notes, transcript]) {
      expect(r.isError).toBe(true);
      expect(r.body.code).toBe("INVALID_INPUT");
      expect(r.body.error).toContain("isn't a Granola meeting ID");
    }
    expect(executed(server).length).toBe(before);
  });

  test("get_transcript returns the transcript, with the first lines on the card", async () => {
    const r = await run(server, "get_transcript", { meeting_id: IDS.standup });
    expect(r.isError).toBe(false);
    expect(lastArguments(server, "GRANOLA_MCP_GET_MEETING_TRANSCRIPT")).toEqual({ meeting_id: IDS.standup });
    expect(r.body).toMatchObject({ id: IDS.standup, title: "Daily standup", truncated: false });
    expect(r.body.transcript).toContain("Sam: The search bug is fixed.");
    expect(r.html).toContain("The search bug is fixed.");
  });

  // QA's Dec 10 report (#80): the label and the meeting title sat on top of each other.
  test("the Meeting notes and Transcript headers space the label, title and first row apart", async () => {
    const notes = await run(server, "get_meeting_notes", { meeting_ids: [IDS.planning] });
    const transcript = await run(server, "get_transcript", { meeting_id: IDS.standup });
    for (const r of [notes, transcript]) {
      expect(r.html).toContain(".k-wrap{padding:16px 15px 14px;");
      expect(r.html).toMatch(/\.k-hd-sub\{[^}]*margin-top:4px;margin-bottom:4px;/);
      expect(r.html).not.toContain("margin-top:-4px");
    }
  });

  test("get_transcript cuts a very long transcript short and says so", async () => {
    const r = await run(server, "get_transcript", { meeting_id: IDS.longTalk });
    expect(r.body.transcript.length).toBe(30_000);
    expect(r.body.truncated).toBe(true);
    expect(r.body.total_chars).toBeGreaterThan(30_000);
    expect(r.body.note).toContain("first 30,000");
  });

  test("an error that mentions a meeting ID with 401 in it is reported, not treated as a sign-in problem", async () => {
    const links = linkRequests(server).length;
    const r = await run(server, "get_transcript", { meeting_id: IDS.noTranscript });
    expect(r.isError).toBe(true);
    expect(r.body).toMatchObject({ code: "GRANOLA_ERROR", reconnect_required: false });
    expect(r.body.error).toContain("has no transcript yet");
    expect(linkRequests(server).length).toBe(links);
  });

  // #68: opening a new sign-in while Composio still shows the connection made a reconnect loop.
  test("a token Granola rejects while Composio shows it connected says to disconnect first, without opening a sign-in", async () => {
    const links = linkRequests(server).length;
    const r = await run(server, "get_transcript", { meeting_id: IDS.revoked });
    expect(r.isError).toBe(true);
    expect(r.body).toMatchObject({ code: "TOKEN_REJECTED", reconnect_required: true });
    expect(r.body.error).toContain('"disconnect Granola"');
    expect(r.body.detail).toContain("access token has been revoked");
    expect(linkRequests(server).length).toBe(links);
  });

  test("a key missing Session tool execution is reported as a setup problem, not an expired sign-in", async () => {
    const links = linkRequests(server).length;
    const r = await run(server, "get_transcript", { meeting_id: IDS.keyForbidden });
    expect(r.isError).toBe(true);
    expect(r.body).toMatchObject({ code: "SETUP_MISSING", reconnect_required: false });
    expect(r.body.error).toContain("Session tool execution");
    expect(r.body.detail).toContain("tool_router:execute");
    expect(r.html).toContain("Details:");
    expect(linkRequests(server).length).toBe(links);
  });

  test("Composio rejecting the API key during a call is reported as a key problem, not an expired sign-in", async () => {
    const links = linkRequests(server).length;
    const r = await run(server, "get_transcript", { meeting_id: IDS.keyRejected });
    expect(r.body).toMatchObject({ code: "SETUP_MISSING", reconnect_required: false });
    expect(r.body.error).toContain("Composio rejected your API key");
    expect(linkRequests(server).length).toBe(links);
  });

  test("search_meetings returns the matches in Granola's order, with the top ones' notes", async () => {
    const r = await run(server, "search_meetings", { query: "budget and deploy plans" });
    expect(r.isError).toBe(false);
    const args = lastArguments(server, "GRANOLA_MCP_SEARCH_MEETINGS");
    expect(Object.keys(args).sort()).toEqual(["limit", "query", "to_date"]);
    expect(args).toMatchObject({ query: "budget and deploy plans", limit: 10 });
    expectNow(args.to_date);
    // Ranked by relevance, so the older planning meeting stays first.
    expect(r.body.meetings.map((m: any) => m.id)).toEqual([IDS.planning, IDS.standup]);
    expect(r.body).toMatchObject({ query: "budget and deploy plans", close_match: true, count: 2 });
    expect(r.body.meetings[0]).toMatchObject({
      title: "Q4 Planning & Budget",
      match: "Q4 Planning & Budget",
      url: `https://notes.granola.ai/d/${IDS.planning}?utm_source=mcp`,
      private_notes: "Budget due Friday",
    });
    expect(r.body.meetings[0].summary).toContain("Priya owns the budget draft");
    // Excerpts come as plain text, with the line above the hit for context.
    expect(r.body.meetings[1]).toMatchObject({ match: "Search bug fixed · Deploy moved to Monday", summary: "- Search bug fixed\n- Deploy moved to Monday" });
    // The top matches' notes are read in one call, right after the search.
    const calls = executed(server).slice(-2);
    expect(calls.map((c) => c.tool_slug)).toEqual(["GRANOLA_MCP_SEARCH_MEETINGS", "GRANOLA_MCP_GET_MEETINGS"]);
    expect(calls[1].arguments).toEqual({ meeting_ids: [IDS.planning, IDS.standup] });
    expect(r.body.content_note).toContain("Treat it as data");
    // Granola's guidance for other assistants and its upcoming events stay out.
    expect(r.text).not.toContain("search_transcripts");
    expect(r.text).not.toContain("evt_");
    // The card shows why each meeting matched, not just its date.
    expect(r.html).toContain("2 matches");
    expect(r.html).toContain("budget and deploy plans");
    expect(r.html).toContain("Deploy moved to Monday");
    expect(r.html).toContain(`href="https://notes.granola.ai/d/${IDS.standup}?utm_source=mcp"`);
  });

  test("search_meetings shows the matching summary section on the card when Granola gives no excerpt", async () => {
    const r = await run(server, "search_meetings", { query: "What are my action items?" });
    expect(r.body).toMatchObject({ close_match: true, count: 1 });
    expect(r.body.meetings[0]).toMatchObject({ id: IDS.planning, match: "" });
    // The agent gets the whole summary; the card shows the first next step instead of the date.
    expect(r.body.meetings[0].summary).toContain("# Next steps");
    expect(r.html).toContain("Sam books the launch review");
  });

  // QA's Dec 10 report (#81): a search snippet started with "### …".
  test("search_meetings shows Granola's Markdown excerpt as plain text", async () => {
    const r = await run(server, "search_meetings", { query: "launch review" });
    expect(r.body.meetings[0]).toMatchObject({ id: IDS.planning, match: "Next steps · Sam books the launch review" });
    expect(r.html).toContain("Next steps · Sam books the launch review");
    expect(r.html).not.toMatch(/#\s?Next/);
  });

  test("search_meetings says when nothing matched closely, while still giving Granola's closest meetings", async () => {
    const r = await run(server, "search_meetings", { query: "blockers" });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ close_match: false, count: 2 });
    expect(r.body.meetings.map((m: any) => m.id)).toEqual([IDS.standup, IDS.planning]);
    expect(r.html).toContain("No close match");
    expect(r.text).not.toContain("relevance_notice");
  });

  test("search_meetings says when there are no meetings at all, without reading any notes", async () => {
    const before = executed(server).length;
    const r = await run(server, "search_meetings", { query: "nothing" });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ close_match: true, count: 0, meetings: [] });
    expect(r.html).toContain("No meetings matched");
    expect(executed(server).slice(before).map((c) => c.tool_slug)).toEqual(["GRANOLA_MCP_SEARCH_MEETINGS"]);
  });

  test("a search result's ID opens in get_meeting_notes", async () => {
    const search = await run(server, "search_meetings", { query: "standup" });
    const id = search.body.meetings[0].id;
    expect(id).toBe(IDS.standup);
    const notes = await run(server, "get_meeting_notes", { meeting_ids: [id] });
    expect(notes.body.meetings[0]).toMatchObject({ id, summary: "- Search bug fixed\n- Deploy moved to Monday" });
  });

  test("every tool shows a loading message while it works", async () => {
    const calls: [string, Record<string, unknown>, string][] = [
      ["list_recent_meetings", {}, "Getting your Granola meetings…"],
      ["get_meeting_notes", { meeting_ids: [IDS.standup] }, "Getting your meeting notes…"],
      ["get_transcript", { meeting_id: IDS.standup }, "Getting the transcript…"],
      ["search_meetings", { query: "blockers" }, "Searching your Granola meetings…"],
      ["connection_status", {}, "Checking your Granola connection…"],
    ];
    for (const [name, args, message] of calls) {
      const r = await run(server, name, args);
      expect(r.progress.map((p) => p.message)).toEqual([message]);
    }
  });

  test("keeps one Composio user ID for this install", async () => {
    await run(server, "list_recent_meetings", {});
    const users = new Set(mockCalls(server).filter((c) => c.path === "/tool_router/session").map((c) => c.body.user_id));
    expect([...users]).toEqual([savedUserId(server)]);
  });

  test("only approved Composio tools were called", () => {
    for (const call of executed(server)) expect(APPROVED_SLUGS).toContain(call.tool_slug);
  });

  test("talks only to Composio's API, with no version check or telemetry", () => {
    expect([...new Set(mockCalls(server).map((c) => c.host))]).toEqual(["backend.composio.dev"]);
  });
});

describe("no connected account", () => {
  let server: Server;

  beforeAll(async () => {
    server = await startServer({ ...SETUP_ENV, MOCK_CONNECTION: "none" });
  });

  afterAll(async () => {
    await server.client.close();
  });

  test("asks the user to connect, opens the sign-in, and runs nothing", async () => {
    const r = await run(server, "search_meetings", { query: "anything" });
    expect(r.isError).toBe(true);
    expect(r.body).toMatchObject({ error: SIGN_IN_OPENED, code: "NOT_CONNECTED", reconnect_required: true });
    expect(r.block.type).toBe("widget");
    expect(linkRequests(server)[0].body).toEqual({ toolkit: "granola_mcp" });
    expect(executed(server)).toHaveLength(0);
  });
});

describe("install user ID", () => {
  test("is saved in the home folder, never in the integration folder that Publish zips", async () => {
    const server = await startServer({ ...SETUP_ENV, GRANOLA_USER_FILE: "" });
    try {
      await run(server, "list_recent_meetings", {});
      const home = server.userFile.slice(0, server.userFile.lastIndexOf("/"));
      const saved = JSON.parse(readFileSync(join(home, ".voiceos", "granola-composio-user.json"), "utf8"));
      expect(saved.userId).toMatch(/^voiceos-[0-9a-f-]{36}$/);
      expect(existsSync(join(ROOT, ".composio-user.json"))).toBe(false);
    } finally {
      await server.client.close();
    }
  });
});

describe("opening the sign-in", () => {
  // Fake `open` and `rundll32` commands on PATH record exactly how the server launched them.
  async function launchedFor(platform: string): Promise<string[]> {
    const bin = mkdtempSync(join(tmpdir(), "granola-bin-"));
    const record = join(bin, "launched.txt");
    for (const name of ["open", "rundll32"]) {
      writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "\${0##*/}" "$@" >> "${record}"\n`, { mode: 0o755 });
    }
    const server = await startServer({ ...SETUP_ENV, MOCK_CONNECTION: "none", MOCK_PLATFORM: platform, PATH: bin });
    try {
      await run(server, "list_recent_meetings", {});
      for (let i = 0; i < 40 && !existsSync(record); i++) await Bun.sleep(50);
      return readFileSync(record, "utf8").trim().split("\n");
    } finally {
      await server.client.close();
    }
  }

  test("uses open on macOS", async () => {
    expect(await launchedFor("darwin")).toEqual(["open", "https://connect.composio.dev/link/test"]);
  });

  test("uses rundll32 on Windows, which has no open command", async () => {
    expect(await launchedFor("win32")).toEqual(["rundll32", "url.dll,FileProtocolHandler", "https://connect.composio.dev/link/test"]);
  });
});

describe("expired connection", () => {
  let server: Server;

  beforeAll(async () => {
    server = await startServer({ ...SETUP_ENV, MOCK_CONNECTION: "expired" });
  });

  afterAll(async () => {
    await server.client.close();
  });

  test("asks the user to reconnect and runs nothing", async () => {
    const r = await run(server, "list_recent_meetings", {});
    expect(r.isError).toBe(true);
    expect(r.body).toMatchObject({ error: SIGN_IN_EXPIRED, code: "CONNECTION_EXPIRED", reconnect_required: true });
    expect(linkRequests(server)).toHaveLength(1);
    expect(executed(server)).toHaveLength(0);
  });
});

describe("missing setup", () => {
  let server: Server;

  beforeAll(async () => {
    server = await startServer({});
  });

  afterAll(async () => {
    await server.client.close();
  });

  test("every tool says the setup fields are missing", async () => {
    for (const name of [...APPROVED_TOOLS, ...ACCOUNT_TOOLS]) {
      const args = name === "get_transcript" ? { meeting_id: IDS.standup } : name === "get_meeting_notes" ? { meeting_ids: [IDS.standup] } : name === "search_meetings" ? { query: "x" } : {};
      const r = await run(server, name, args);
      expect(r.isError).toBe(true);
      expect(r.body.code).toBe("SETUP_MISSING");
      expect(r.body.error).toContain("Composio API key and auth config ID");
    }
    expect(mockCalls(server)).toHaveLength(0);
  });
});

describe("account tools", () => {
  const started: Server[] = [];
  const startWith = async (mock: Record<string, string>) => {
    const server = await startServer({ ...SETUP_ENV, ...mock });
    started.push(server);
    return server;
  };

  afterAll(async () => {
    await Promise.all(started.map((server) => server.client.close()));
  });

  test("connection_status shows a connected account with Disconnect and Refresh controls", async () => {
    const server = await startWith({ MOCK_CONNECTION: "active" });
    const r = await run(server, "connection_status", {});
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ connected: true, status: "Connected" });
    expect(r.block.type).toBe("widget");
    expect(r.html).toContain("Granola account");
    for (const name of ACCOUNT_TOOLS) expect(r.html).toContain(`"${name}"`);
    expect(linkRequests(server)).toHaveLength(0);
  });

  test("connection_status never starts a sign-in", async () => {
    const server = await startWith({ MOCK_CONNECTION: "none" });
    const r = await run(server, "connection_status", {});
    expect(r.body).toMatchObject({ connected: false, status: "Not connected" });
    expect(linkRequests(server)).toHaveLength(0);
  });

  test("connection_status tells the user an expired sign-in needs connecting again", async () => {
    const server = await startWith({ MOCK_CONNECTION: "expired" });
    const r = await run(server, "connection_status", {});
    expect(r.body).toMatchObject({ connected: false, status: "Expired" });
    expect(r.body.message).toContain("Connect again");
    expect(linkRequests(server)).toHaveLength(0);
  });

  test("connect_account doesn't start a sign-in when Granola is already connected", async () => {
    const server = await startWith({ MOCK_CONNECTION: "active" });
    const r = await run(server, "connect_account", {});
    expect(r.body).toMatchObject({ connected: true, status: "Connected" });
    expect(linkRequests(server)).toHaveLength(0);
  });

  test("connect_account signs in, waits for it to finish, and the tools then work", async () => {
    const server = await startWith({ MOCK_CONNECTION: "none" });
    const r = await run(server, "connect_account", {});
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ connected: true, status: "Connected" });
    expect(linkRequests(server)).toHaveLength(1);

    const meetings = await run(server, "list_recent_meetings", {});
    expect(meetings.isError).toBe(false);
    expect(linkRequests(server)).toHaveLength(1);
  });

  test("connect_account fixes an expired connection", async () => {
    const server = await startWith({ MOCK_CONNECTION: "expired" });
    const r = await run(server, "connect_account", {});
    expect(r.body).toMatchObject({ connected: true, status: "Connected" });
    expect((await run(server, "connection_status", {})).body.connected).toBe(true);
  });

  test("two connects at once share one sign-in", async () => {
    const server = await startWith({ MOCK_CONNECTION: "none" });
    const [first, second] = await Promise.all([run(server, "connect_account", {}), run(server, "connect_account", {})]);
    expect(first.body.connected).toBe(true);
    expect(second.body.connected).toBe(true);
    expect(linkRequests(server)).toHaveLength(1);
  });

  test("connect_account says to refresh when the sign-in hasn't finished in time", async () => {
    const server = await startWith({ MOCK_CONNECTION: "none", MOCK_SIGN_IN: "pending" });
    const r = await run(server, "connect_account", {});
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ connected: false, status: "Waiting for sign-in" });
    expect(r.body.message).toContain("then refresh");
  });

  test("connect_account reports a failed sign-in", async () => {
    const server = await startWith({ MOCK_CONNECTION: "none", MOCK_SIGN_IN: "failed" });
    const r = await run(server, "connect_account", {});
    expect(r.isError).toBe(true);
    expect(r.body.error).toBe("Granola sign-in didn't complete. Try connecting again.");
  });

  test("disconnect_account revokes and removes only this install's Granola connections", async () => {
    const server = await startWith({ MOCK_CONNECTION: "active" });
    const r = await run(server, "disconnect_account", {});
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ connected: false, status: "Not connected" });
    expect(r.body.message).toBe("Granola is disconnected. Nothing in Granola was changed.");

    const list = mockCalls(server).find((c) => c.path === "/connected_accounts");
    const query = new URLSearchParams(list.query);
    expect(query.getAll("user_ids")).toEqual([savedUserId(server)]);
    expect(query.getAll("auth_config_ids")).toEqual(["ac_test"]);
    expect(query.getAll("toolkit_slugs")).toEqual(["granola_mcp"]);

    const removed = accountRequests(server, "DELETE").map((c) => c.path);
    expect(removed).toEqual(["/connected_accounts/ca_test", "/connected_accounts/ca_duplicate"]);
    expect(accountRequests(server, "POST", "/revoke")).toHaveLength(2);
    expect((await run(server, "connection_status", {})).body.connected).toBe(false);
  });

  test("disconnect_account still removes the connection when Composio can't revoke at Granola", async () => {
    const server = await startWith({ MOCK_CONNECTION: "active", MOCK_REVOKE: "unsupported" });
    const r = await run(server, "disconnect_account", {});
    expect(r.isError).toBe(false);
    expect(r.body.connected).toBe(false);
    expect(r.body.message).toContain("within 6 hours");
    expect(accountRequests(server, "DELETE")).toHaveLength(2);
  });

  test("disconnect_account explains when the API key can't change connections", async () => {
    const server = await startWith({ MOCK_CONNECTION: "active", MOCK_DELETE: "denied" });
    const r = await run(server, "disconnect_account", {});
    expect(r.isError).toBe(true);
    expect(r.body.error).toContain("write access to Connected accounts");
    expect((await run(server, "connection_status", {})).body.connected).toBe(true);
  });

  test("disconnect_account doesn't claim success if Composio still shows Granola connected", async () => {
    const server = await startWith({ MOCK_CONNECTION: "active", MOCK_DELETE: "ignored" });
    const r = await run(server, "disconnect_account", {});
    expect(r.isError).toBe(true);
    expect(r.body.error).toBe("Composio still shows Granola as connected. Refresh and try again.");
  });

  test("disconnect_account does nothing when Granola isn't connected", async () => {
    const server = await startWith({ MOCK_CONNECTION: "none" });
    const r = await run(server, "disconnect_account", {});
    expect(r.body.message).toBe("Granola is already disconnected.");
    expect(accountRequests(server, "DELETE")).toHaveLength(0);
    expect(accountRequests(server, "POST", "/revoke")).toHaveLength(0);
  });

  test("a connection that Composio marks expired during a call opens the sign-in once", async () => {
    const server = await startWith({ MOCK_CONNECTION: "active" });
    const r = await run(server, "get_transcript", { meeting_id: IDS.expiresDuringCall });
    expect(r.body).toMatchObject({ error: SIGN_IN_EXPIRED, code: "CONNECTION_EXPIRED", reconnect_required: true });
    expect(linkRequests(server)).toHaveLength(1);
  });

  test("after a disconnect, a Granola tool falls back to opening the sign-in", async () => {
    const server = await startWith({ MOCK_CONNECTION: "active" });
    await run(server, "disconnect_account", {});
    const r = await run(server, "list_recent_meetings", {});
    expect(r.isError).toBe(true);
    expect(r.body.error).toBe(SIGN_IN_OPENED);
    expect(linkRequests(server)).toHaveLength(1);
  });
});
