import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import manifest from "../voiceos.integration.json";
import type { Event, Scenario } from "./mock-composio";

const root = join(import.meta.dir, "..");
const directory = mkdtempSync(join(tmpdir(), "voiceos-eventbrite-"));
const serverPath = join(directory, "server.js");
const mockPath = join(import.meta.dir, "mock-composio.ts");
const stateDirectory = join(directory, ".voiceos");
const statePath = join(stateDirectory, "eventbrite-composio-user.json");
const scenarioPath = join(directory, "scenario.json");
const eventsPath = join(directory, "events.jsonl");
const key = "offline-eventbrite-key";
const env = {
  PATH: process.env.PATH ?? "",
  COMPOSIO_API_KEY: key,
  EVENTBRITE_TEST_SCENARIO: scenarioPath,
  EVENTBRITE_TEST_EVENTS: eventsPath,
};
const identity = { userId: "voiceos-eventbrite-test" };
const active = { ...identity, accountId: "ca_saved" };
const expired = "Eventbrite connection expired. Say 'connect me to Eventbrite' to reconnect.";
const readNames = ["list_events", "find_event", "get_event", "get_attendees", "list_ticket_classes", "get_orders", "create_event", "update_event", "publish_event", "unpublish_event", "cancel_event", "create_ticket_class", "update_ticket_class"];
const writeNames = ["confirm_event_create", "confirm_event_update", "confirm_ticket_create", "confirm_ticket_update", "confirm_event_publish", "confirm_event_unpublish", "confirm_event_cancel"];
const names = ["connect_account", "connection_status", "disconnect_account", ...readNames, ...writeNames].sort();
let client: Client;
let notifications: string[];

function scenario(config: Scenario = {}) {
  const next = `${scenarioPath}.tmp`;
  writeFileSync(next, JSON.stringify(config));
  renameSync(next, scenarioPath);
}
function save(value: object = active) {
  mkdirSync(stateDirectory, { recursive: true });
  writeFileSync(statePath, JSON.stringify(value));
}
function saved() { return JSON.parse(readFileSync(statePath, "utf8")); }
function events(): Event[] {
  return readFileSync(eventsPath, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
}
async function invoke(name: string, onprogress?: (value: { progress: number }) => void, args = {}) {
  const result = await client.callTool({ name, arguments: args }, undefined, { onprogress });
  if (!Array.isArray(result.content)) throw new Error("Missing MCP content.");
  const text = result.content[0].text;
  let body;
  try { body = JSON.parse(text); }
  catch (error) { throw new Error(text, { cause: error }); }
  for (const block of body._voiceos_glance?.blocks ?? []) {
    if (block.type !== "keyValue") continue;
    for (const [label, value] of block.pairs) {
      if (label === "Status") expect(value.length).toBeLessThanOrEqual(45);
    }
  }
  return { isError: Boolean(result.isError), body };
}

beforeAll(async () => {
  const source = readFileSync(join(root, "server.ts"), "utf8");
  const browserImport = 'import { execFile } from "node:child_process";';
  expect(source.split(browserImport)).toHaveLength(2);
  expect(source.split("homedir()")).toHaveLength(2);
  const entrypoint = join(directory, "server.ts");
  writeFileSync(entrypoint, source.replace(browserImport, `import { execFile } from ${JSON.stringify(mockPath)};`)
    .replace("homedir()", JSON.stringify(directory)));
  symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "dir");
  // Bundle once so isolated subprocesses don't each resolve the SDK's dependency tree.
  await Bun.build({ entrypoints: [entrypoint], outdir: directory, target: "bun", external: [mockPath] });
});

beforeEach(async () => {
  rmSync(statePath, { force: true });
  scenario();
  writeFileSync(eventsPath, "");
  notifications = [];
  client = new Client({ name: "eventbrite-offline-tests", version: "1.0.0" });
  client.setRequestHandler(z.object({
    method: z.literal("voiceos/reminders/trigger"),
    params: z.object({ message: z.string(), speak: z.literal(false) }),
  }), async ({ params }) => {
    notifications.push(params.message);
    return { notificationId: "notification_test" };
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ["--preload", mockPath, serverPath], cwd: directory, env,
  }));
});

afterEach(async () => {
  await client?.close();
  expect(events().filter(event => event.kind === "unexpected")).toEqual([]);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

test("manifest and server tools have matching inputs and confirmations", async () => {
  const { tools } = await client.listTools();
  expect(tools.map(tool => tool.name).sort()).toEqual(names);
  expect(manifest.tools.map(tool => tool.name).sort()).toEqual(names);
  for (const tool of manifest.tools) {
    const registered = tools.find(actual => actual.name === tool.name)!;
    // The manifest text is what users see in the Actions panel (CI caps it at 100); the agent reads server.ts.
    expect(tool.description.length).toBeLessThanOrEqual(100);
    expect(registered.description!.length).toBeGreaterThan(tool.description.length);
    expect(registered.inputSchema).toMatchObject(tool.inputSchema);
    if (registered.inputSchema.properties?.event_id) expect(registered.description).not.toContain("list_events");
    if (tool.name.endsWith("_account") || tool.name === "connection_status") expect(tool.uiCallable).toBeUndefined();
    const readOnly = tool.name === "connection_status" || readNames.includes(tool.name);
    expect(registered.annotations?.readOnlyHint).toBe(readOnly);
    if (tool.name === "confirm_event_unpublish") expect(registered.annotations?.destructiveHint).toBe(false);
    if (readOnly) {
      expect(tool.confirmation).toBeUndefined();
      continue;
    }
    expect(tool.confirmation?.root.footer[0].items.map(item => item.role)).toEqual(["cancel", "confirm"]);
    for (const [, binding] of JSON.stringify(tool.confirmation).matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
      let schema: unknown = tool.inputSchema;
      for (const segment of binding.split(".")) {
        const properties = (schema as { properties?: Record<string, unknown> }).properties;
        expect(Object.hasOwn(properties ?? {}, segment)).toBe(true);
        schema = properties?.[segment];
      }
    }
  }
  expect(manifest.tools[0].execution?.mode).toBe("background");
});

test("connect opens browser OAuth, saves private state, and returns pending before approval", async () => {
  scenario({ accountStatus: "INITIATED" });
  const progress: number[] = [];
  const result = await invoke("connect_account", value => progress.push(value.progress));
  expect(result).toMatchObject({ isError: false, body: { connected: false, status: "Authorization pending" } });
  const blocks = [
    { type: "header", title: "Eventbrite", trailing: "Authorization pending" },
    { type: "keyValue", pairs: [["Status", "Finish authorization in your browser."]] },
  ];
  expect(result.body._voiceos_glance.blocks).toEqual(blocks);
  expect(saved()).toEqual({ userId: expect.stringMatching(/^voiceos-eventbrite-/), pending: { id: "ca_pending" } });
  expect(statSync(statePath).mode & 0o777).toBe(0o600);
  expect(progress).toEqual([0, 100]);
  expect(notifications).toEqual([]);
  expect(events().find(event => event.path?.endsWith("/session"))?.body)
    .toMatchObject({ toolkits: { enable: ["eventbrite"] }, tools: { eventbrite: { enable: [] } } });
  expect(events().find(event => event.path?.endsWith("/link"))?.body).toEqual({ toolkit: "eventbrite" });
  expect(events().filter(event => event.kind === "browser")).toEqual([
    { kind: "browser", url: "https://example.invalid/eventbrite-consent" },
  ]);
  expect((await invoke("connection_status")).body._voiceos_glance.blocks).toEqual(blocks);
});

test("the connect watcher saves browser approval and sends the completion notification", async () => {
  save(identity);
  scenario({ accountStatus: "INITIATED" });
  expect((await invoke("connect_account")).body.connected).toBe(false);
  scenario();
  const deadline = Date.now() + 3500;
  while (!notifications.length && Date.now() < deadline) await Bun.sleep(25);
  expect(saved()).toEqual({ ...identity, accountId: "ca_pending" });
  expect(notifications).toEqual(["Eventbrite connected successfully. Your account is ready to use."]);
});

test("connect reuses a verified saved connection", async () => {
  save();
  expect(await invoke("connect_account")).toMatchObject({ isError: false, body: { connected: true, status: "Connected" } });
  expect(saved()).toEqual(active);
  expect(events().filter(event => event.kind === "browser" || event.method === "POST")).toEqual([]);
  expect(notifications).toEqual(["Eventbrite — Connect Eventbrite: Eventbrite authorization verified."]);
});

test.each([
  ["ACTIVE", false, "Connected"], ["EXPIRED", false, "EXPIRED"],
  ["REVOKED", false, "REVOKED"], ["FAILED", false, "FAILED"],
  ["INACTIVE", false, "INACTIVE"], ["ACTIVE", true, "Disabled"],
] as const)("status reports %s (disabled=%s) as %s without write feedback", async (accountStatus, accountDisabled, status) => {
  save();
  scenario({ accountStatus, accountDisabled });
  const progress: number[] = [];
  const { isError, body } = await invoke("connection_status", value => progress.push(value.progress));
  expect(isError).toBe(false);
  expect(body).toMatchObject({ connected: status === "Connected", status });
  if (status !== "Connected") expect(body.message).toBe(expired);
  expect(body._voiceos_glance.blocks).toEqual([
    { type: "header", title: "Eventbrite", trailing: status },
    { type: "keyValue", pairs: [["Status", status === "Connected" ? body.message : "Reconnect your Eventbrite account."]] },
  ]);
  expect(progress).toEqual([]);
  expect(notifications).toEqual([]);
  expect(events().map(event => event.method)).toEqual(["GET"]);
  expect(saved()).toEqual(active);
});

test("status with no saved connection leaves the filesystem and network idle", async () => {
  expect((await invoke("connection_status")).body.status).toBe("Disconnected");
  expect(existsSync(statePath)).toBe(false);
  expect(events()).toEqual([]);
});

test("disconnect deletes only the saved and pending connections and retains identity", async () => {
  save({ ...active, pending: { id: "ca_pending" } });
  expect(await invoke("disconnect_account")).toMatchObject({
    isError: false, body: { connected: false, status: "Disconnected", notificationQueued: true },
  });
  expect(saved()).toEqual(identity);
  expect(events().filter(event => event.method === "DELETE").map(event => event.path)).toEqual([
    "/api/v3.1/connected_accounts/ca_saved", "/api/v3.1/connected_accounts/ca_pending",
  ]);
});

test("a disconnect failure preserves state and redacts credentials in results and notifications", async () => {
  save();
  scenario({ deleteHttpStatus: 403, errorMessage: `Denied ${key} Bearer private-token https://example.invalid/?token=hidden` });
  const result = await invoke("disconnect_account");
  expect(result.isError).toBe(true);
  expect(saved()).toEqual(active);
  expect(notifications).toHaveLength(1);
  const output = JSON.stringify([result, notifications]);
  expect(output).toContain("[redacted]");
  for (const secret of [key, "private-token", "token=hidden"]) expect(output).not.toContain(secret);
});

test("rejects non-HTTPS OAuth links before opening or saving them", async () => {
  scenario({ redirectUrl: "http://example.invalid/eventbrite-consent" });
  expect((await invoke("connect_account")).isError).toBe(true);
  expect(saved().pending).toBeUndefined();
  expect(events().some(event => event.kind === "browser")).toBe(false);
});

async function execute(slug: string) {
  const run = Bun.spawn([process.execPath, "--preload", mockPath, "--eval", `
    const { executeAction } = await import(${JSON.stringify(serverPath)});
    try { console.log(JSON.stringify({ data: await executeAction(${JSON.stringify(slug)}, { event_id: "123" }) })); }
    catch (error) { console.log(JSON.stringify({ error: error.message })); }
  `], { cwd: directory, env, stdin: "pipe", stdout: "pipe" });
  run.stdin.end();
  const stdout = await new Response(run.stdout).text();
  expect(await run.exited).toBe(0);
  return JSON.parse(stdout);
}

test("executeAction rejects unapproved slugs before calling Composio", async () => {
  expect(await execute("EVENTBRITE_DELETE_EVENT")).toEqual({ error: "This Eventbrite action is not approved." });
  expect(events()).toEqual([]);
});

test("executeAction uses the saved identity and calls one approved action with the original arguments", async () => {
  save();
  expect(await execute("EVENTBRITE_GET_EVENT")).toEqual({ data: { id: "123" } });
  expect(events().filter(event => event.method === "POST")).toMatchObject([{
    path: "/api/v3.1/tools/execute/EVENTBRITE_GET_EVENT",
    body: { connected_account_id: "ca_saved", user_id: identity.userId, arguments: { event_id: "123" } },
  }]);
});

test.each([
  { actionHttpStatus: 401 },
  { actionError: "OAuth token revoked" },
  { actionData: { raw_response: { status_code: 401, error_description: "Access denied" } } },
])(
  "executeAction maps provider auth failure %j and requires reconnect",
  async config => {
    save();
    scenario(config);
    expect(await execute("EVENTBRITE_GET_EVENT")).toEqual({ error: expired });
    expect((await invoke("connection_status")).body).toMatchObject({ connected: false, status: "EXPIRED" });
    expect((await invoke("connect_account")).body.status).toBe("Authorization pending");
  },
);

test("executeAction sends a timed-out write only once", async () => {
  save();
  scenario({ actionHttpStatus: 504, errorMessage: "Eventbrite request timed out" });
  expect(await execute("EVENTBRITE_CREATE_EVENT")).toEqual({
    error: "Eventbrite took too long to respond. Check Eventbrite before retrying a change.",
  });
  expect(events().filter(event => event.method === "POST")).toHaveLength(1);
});

const organization = { id: "17384592861", name: "North Loop Arts", locale: "en_US" };
const exampleEvent = {
  id: "1182736459019",
  name: { text: "Printmaking workshop", html: "Printmaking workshop" },
  description: { text: "Make your first print.", html: "<p>Make your first print.</p>" },
  status: "live",
  url: "https://www.eventbrite.com/e/printmaking-workshop-tickets-1182736459019",
  start: { local: "2026-12-05T18:30:00", utc: "2026-12-06T00:30:00Z", timezone: "America/Chicago" },
  end: { local: "2026-12-05T20:00:00", utc: "2026-12-06T02:00:00Z", timezone: "America/Chicago" },
  online_event: false,
  venue: { id: "61342192", name: "North Loop Arts Studio", address: { localized_address_display: "210 Main St, Minneapolis, MN" } },
  ticket_classes: [{ id: "93714210", name: "General admission", quantity_total: 25, quantity_sold: 8 }],
  capacity: 25,
  currency: "USD",
};
const exampleAttendee = {
  id: "3091271177",
  event_id: exampleEvent.id,
  profile: { name: "Jamie Park", first_name: "Jamie", last_name: "Park", email: "jamie@example.test" },
  ticket_class_id: "93714210", ticket_class_name: "General admission",
  status: "Attending", checked_in: true, order_id: "19965361737",
};
const exampleOrder = {
  id: "19965361737",
  event_id: exampleEvent.id,
  name: "Jamie Park", first_name: "Jamie", last_name: "Park", email: "jamie@example.test",
  created: "2026-11-14T21:00:00Z", status: "placed",
  costs: { gross: { currency: "USD", value: 2699, display: "$26.99" } },
};

function wrappedPage<T>(key: string, entries: T[], next?: string, total = entries.length) {
  return {
    raw_response: {
      [key]: entries,
      pagination: { object_count: total, page_size: 20, page_number: 1, has_more_items: !!next, continuation: next ?? "end-cursor" },
    },
  };
}

function actionCalls() {
  return events().filter(event => event.method === "POST" && event.path?.includes("/tools/execute/"))
    .map(event => [event.path!.split("/").at(-1), event.body?.arguments]);
}

test("list_events resolves one organization, sends defaults, and passes through the next cursor", async () => {
  save();
  const rows = Array.from({ length: 8 }, (_, index) => ({ ...exampleEvent, id: String(index), name: {
    text: `Printmaking workshop with a very long title that will be clipped on the card ${index}`,
  } }));
  scenario({ actionDataBySlug: {
    EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", [organization]),
    EVENTBRITE_LIST_ORGANIZATION_EVENTS: wrappedPage("events", rows, "event-next", 28),
  } });
  const first = await invoke("list_events");
  expect(first.isError).toBe(false);
  expect(first.body.events).toHaveLength(8);
  expect(first.body.events[0]).toEqual({
    id: "0", name: rows[0].name.text, status: "live",
    start: exampleEvent.start.local, end: exampleEvent.end.local, url: exampleEvent.url,
  });
  expect(first.body.organization_id).toBe(organization.id);
  expect(first.body.next_continuation).toBe("event-next");
  const blocks = first.body._voiceos_glance.blocks;
  expect(blocks[0].trailing).toBe("+2 more");
  expect(blocks[1].rows).toHaveLength(6);
  expect(blocks[1].rows[0]).toMatchObject({ subtitle: "Sat, Dec 5, 6:30 – 8:00 PM CST", badge: { text: "Live" } });
  expect(blocks[1].rows[0].title.length).toBeLessThanOrEqual(60);

  scenario({ actionDataBySlug: { EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", [organization]), EVENTBRITE_LIST_ORGANIZATION_EVENTS: wrappedPage("events", []) } });
  const last = await invoke("list_events", undefined, { continuation: first.body.next_continuation });
  expect(last).toMatchObject({ isError: false, body: { events: [], next_continuation: null } });
  const args = { organization_id: organization.id, status: "all", time_filter: "current_future", order_by: "start_asc", page_size: 20 };
  expect(actionCalls()).toEqual([
    ["EVENTBRITE_LIST_USER_ORGANIZATIONS", {}],
    ["EVENTBRITE_LIST_ORGANIZATION_EVENTS", args],
    ["EVENTBRITE_LIST_USER_ORGANIZATIONS", {}],
    ["EVENTBRITE_LIST_ORGANIZATION_EVENTS", { ...args, continuation: "event-next" }],
  ]);
});

test("list_events asks the user to choose among organizations, then uses the selected ID and filters", async () => {
  save();
  const other = { id: "17384592862", name: "River Arts" };
  scenario({
    actionDataBySlug: {
      EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", [organization], "org-next", 2),
      EVENTBRITE_LIST_ORGANIZATION_EVENTS: wrappedPage("events", [exampleEvent]),
    },
    organizationPages: { "org-next": wrappedPage("organizations", [other]) },
  });
  const choice = await invoke("list_events");
  expect(choice).toMatchObject({ isError: false, body: {
    organizations: [{ id: organization.id, name: organization.name }, other],
    message: "Which Eventbrite organization should I use?",
  } });
  const organizationCalls = [
    ["EVENTBRITE_LIST_USER_ORGANIZATIONS", {}],
    ["EVENTBRITE_LIST_USER_ORGANIZATIONS", { continuation: "org-next" }],
  ];
  expect(actionCalls()).toEqual(organizationCalls);
  expect((await invoke("list_events", undefined, { organization_id: other.id, status: "draft", time_filter: "all" })).isError).toBe(false);
  expect(actionCalls()).toEqual([
    ...organizationCalls,
    ["EVENTBRITE_LIST_ORGANIZATION_EVENTS", { organization_id: other.id, status: "draft", time_filter: "all", order_by: "start_asc", page_size: 20 }],
  ]);
});

test("list_events reports an empty organization list without requesting events", async () => {
  save();
  scenario({ actionData: wrappedPage("organizations", []) });
  expect(await invoke("list_events")).toMatchObject({ isError: false, body: {
    organizations: [], message: "No Eventbrite organizations found.",
  } });
  expect(actionCalls()).toEqual([["EVENTBRITE_LIST_USER_ORGANIZATIONS", {}]]);
});

test("find_event ranks exact name matches across pages, caps results, and returns no glance", async () => {
  save();
  const partials = Array.from({ length: 12 }, (_, index) => ({
    ...exampleEvent, id: `partial-${index}`, name: { text: `VoiceOS workshop ${index}` },
  }));
  const exact = { ...exampleEvent, id: "exact", name: { text: "VOICEOS" } };
  scenario({
    actionDataBySlug: {
      EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", [organization]),
      EVENTBRITE_LIST_ORGANIZATION_EVENTS: wrappedPage("events", partials, "second"),
    },
    eventPages: { second: wrappedPage("events", [exact]) },
  });
  const progress: number[] = [];
  const response = await invoke("find_event", value => progress.push(value.progress), { name: "  voiceOS  " });
  expect(response).toEqual({ isError: false, body: {
    events: [exact, ...partials.slice(0, 9)].map(event => ({
      event_id: event.id, event_name: event.name.text, start: event.start.local, status: event.status,
    })),
    message: "Found 10 matching events; ask the user which one.",
  } });
  expect(progress).toEqual([]);
  expect(notifications).toEqual([]);
  const query = { organization_id: organization.id, status: "all", time_filter: "all", order_by: "start_desc", page_size: 20 };
  expect(actionCalls()).toEqual([
    ["EVENTBRITE_LIST_USER_ORGANIZATIONS", {}],
    ["EVENTBRITE_LIST_ORGANIZATION_EVENTS", query],
    ["EVENTBRITE_LIST_ORGANIZATION_EVENTS", { ...query, continuation: "second" }],
  ]);
});

test("find_event stops after ten pages and reports no match", async () => {
  save();
  scenario({
    actionData: wrappedPage("events", [exampleEvent], "2"),
    eventPages: Object.fromEntries(Array.from({ length: 9 }, (_, index) => [
      String(index + 2), wrappedPage("events", [exampleEvent], String(index + 3)),
    ])),
  });
  expect(await invoke("find_event", undefined, { name: "Missing event", organization_id: organization.id })).toEqual({
    isError: false, body: { events: [], message: "No Eventbrite event matches 'Missing event'. Use list_events to browse." },
  });
  const calls = actionCalls();
  expect(calls).toHaveLength(10);
  expect(calls.at(-1)).toMatchObject(["EVENTBRITE_LIST_ORGANIZATION_EVENTS", { continuation: "10" }]);
});

test("find_event returns organization choices as data and searches the selected organization", async () => {
  save();
  const organizations = [{ id: organization.id, name: organization.name }, { id: "17384592862", name: "River Arts" }];
  scenario({ actionDataBySlug: {
    EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", organizations),
    EVENTBRITE_LIST_ORGANIZATION_EVENTS: wrappedPage("events", [exampleEvent]),
  } });
  const input = { name: "Printmaking" };
  expect(await invoke("find_event", undefined, input)).toEqual({ isError: false, body: {
    organizations, next_continuation: null, message: "Which Eventbrite organization should I use?",
  } });
  expect(actionCalls()).toEqual([["EVENTBRITE_LIST_USER_ORGANIZATIONS", {}]]);
  expect(await invoke("find_event", undefined, { ...input, organization_id: organizations[1].id })).toEqual({
    isError: false, body: {
      events: [{ event_id: exampleEvent.id, event_name: exampleEvent.name.text, start: exampleEvent.start.local, status: exampleEvent.status }],
      message: "Found 1 matching event.",
    },
  });
});

test("get_event describes a bare in-person draft without placeholder wording", async () => {
  save();
  scenario({ actionData: { ...exampleEvent, description: null, status: "draft", venue: null, ticket_classes: [], capacity: 0, listed: false } });
  const { body } = await invoke("get_event", undefined, { event_id: exampleEvent.id });
  expect(body._voiceos_glance.blocks[1].pairs.slice(1)).toEqual([
    ["Where", "To be announced"],
    ["Tickets", "No ticket classes yet"],
    ["Visibility", "Unlisted"],
    ["Description", "—"],
  ]);
  expect(body.message).toContain(editLink);
  expect(body.edit_url).toBe(editLink);
  expect(body._voiceos_glance.blocks[0].trailing).toBe("Draft");
  expect(body._voiceos_glance.blocks[2]).toEqual(expect.objectContaining({ type: "widget", label: "View on Eventbrite", height: 60, data: { url: exampleEvent.url, editUrl: editLink } }));
});

test("get_event returns the full expanded event and shows timing in the event's local timezone", async () => {
  save();
  scenario({ actionData: { raw_response: exampleEvent } });
  const progress: number[] = [];
  const { isError, body } = await invoke("get_event", value => progress.push(value.progress), { event_id: exampleEvent.id });
  expect(isError).toBe(false);
  expect(body.event).toEqual(exampleEvent);
  expect(body._voiceos_glance.blocks).toEqual([
    { type: "header", title: "Printmaking workshop", trailing: "Live" },
    { type: "keyValue", pairs: [
      ["When", "Sat, Dec 5, 6:30 – 8:00 PM CST"],
      ["Where", "North Loop Arts Studio · 210 Main St, Minneapolis, MN"],
      ["Tickets", "1 ticket class · Capacity 25"],
      ["Description", "Make your first print."],
    ] },
    expect.objectContaining({ type: "widget", label: "View on Eventbrite", height: 60, data: { url: exampleEvent.url } }),
  ]);
  expect(actionCalls()).toEqual([["EVENTBRITE_GET_EVENT", { event_id: exampleEvent.id, expand: "venue,ticket_classes" }]]);
  expect(progress).toEqual([]);
  expect(notifications).toEqual([]);
});

test("get_attendees returns only registration and check-in counts across pages", async () => {
  save();
  const attendees = Array.from({ length: 7 }, (_, index) => ({ ...exampleAttendee, checked_in: index < 3 }));
  scenario({ actionData: wrappedPage("attendees", attendees, "attendee-next", 24),
    attendeePages: { "attendee-next": wrappedPage("attendees", [exampleAttendee]) },
  });
  const { isError, body } = await invoke("get_attendees", undefined, { ...targetInput, status: "not_attending" });
  expect(isError).toBe(false);
  expect(body).toEqual({
    total: 24, checked_in: 4, checked_in_complete: true, message: "24 attendees in total; 4 checked in.",
    _voiceos_glance: { blocks: [{ type: "header", title: "Printmaking workshop · Attendees" }, { type: "stats", items: [
      { label: "Total attendees", value: "24" }, { label: "Checked in", value: "4" },
    ] }] },
  });
  for (const detail of [exampleAttendee.profile.name, exampleAttendee.profile.email, exampleAttendee.order_id]) {
    expect(JSON.stringify(body)).not.toContain(detail);
  }
  scenario({ actionData: wrappedPage("attendees", []), actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent } });
  const singlePage = await invoke("get_attendees", undefined, { event_id: exampleEvent.id, status: "all" });
  expect(singlePage).toMatchObject({ isError: false, body: { total: 0, checked_in: 0, checked_in_complete: true } });
  expect(singlePage.body._voiceos_glance.blocks[0].title).toBe("Printmaking workshop · Attendees");
  expect(singlePage.body._voiceos_glance.blocks[1].items).toContainEqual(expect.objectContaining({ label: "Checked in" }));
  expect(actionCalls()).toEqual([
    ["EVENTBRITE_LIST_EVENT_ATTENDEES", { event_id: exampleEvent.id, status: "not_attending" }],
    ["EVENTBRITE_LIST_EVENT_ATTENDEES", { event_id: exampleEvent.id, status: "not_attending", continuation: "attendee-next" }],
    ["EVENTBRITE_LIST_EVENT_ATTENDEES", { event_id: exampleEvent.id }], eventLookup,
  ]);
});

const ticketTarget = { event_id: exampleEvent.id, event_name: exampleEvent.name.text };
const ticketEventData = { EVENTBRITE_GET_EVENT: { raw_response: exampleEvent } };
test("a blank attendee name cannot trigger a roster search", async () => {
  save();
  await expect(invoke("get_attendees", undefined, { event_id: exampleEvent.id, name: "   " })).rejects.toThrow(/at least 1 character/);
  expect(actionCalls()).toEqual([]);
});

test("named attendee lookup searches later pages and keeps identities off the card", async () => {
  save();
  scenario({ actionData: wrappedPage("attendees", [
    { ...exampleAttendee, profile: { name: "Jamieson Doe" } }, exampleAttendee,
  ], "next", 3), attendeePages: { next: wrappedPage("attendees", [
    { ...exampleAttendee, profile: { first_name: "Jamie", last_name: "Kim" }, checked_in: false },
  ]) } });
  const lookup = async (name: string) => (await invoke("get_attendees", undefined, { ...targetInput, name })).body;
  const body = await lookup(" jamie ");
  expect(body).toMatchObject({ total: 3, checked_in: 2, matches_complete: true, matches: [
    { name: "Jamie Park", checked_in: true }, { name: "Jamie Kim", checked_in: false },
  ] });
  expect(JSON.stringify(body._voiceos_glance)).not.toContain("Jamie");
  for (const detail of ["Jamieson", exampleAttendee.profile.email, exampleAttendee.order_id]) {
    expect(JSON.stringify(body)).not.toContain(detail);
  }
  expect((await lookup("JAMIE  KIM")).matches).toEqual([{ name: "Jamie Kim", checked_in: false }]);
  expect(await lookup("Alex")).toMatchObject({ matches: [], matches_complete: true });
  scenario({ actionData: wrappedPage("attendees", [{ checked_in: false }, { checked_in: true, profile: { name: "Jamie@example.test" } }]) });
  expect(await lookup("Jamie")).toMatchObject({ matches: [], matches_complete: false });
});

test("publish blocks missing tickets before confirmation", async () => {
  save();
  scenario({ actionData: { ...exampleEvent, ticket_classes: [] } });
  expect(await invoke("publish_event", undefined, targetInput)).toMatchObject({
    isError: true, body: { message: "Add at least one ticket class before publishing." },
  });
  expect(actionCalls()).toEqual([eventLookup]);
});

const ticketLookup = ["EVENTBRITE_GET_EVENT", { event_id: exampleEvent.id, expand: "venue,ticket_classes" }];

test("list_ticket_classes follows the cursor, maps prices and local dates, and fits five rows", async () => {
  save();
  const free = {
    id: "1", name: "General admission", free: true, donation: false, hidden: false,
    quantity_sold: 0, quantity_total: 10, on_sale_status: "AVAILABLE",
    minimum_quantity: 1, maximum_quantity: null, sales_start: null, sales_end: null,
  };
  const paid = {
    ...free, id: "2", name: "VIP", free: false, quantity_sold: 3, maximum_quantity: 2,
    cost: { display: "$5.00" }, sales_start: "2026-12-05T00:00:00Z", sales_end: "2026-12-06T00:30:00",
  };
  const donation = {
    ...free, id: "3", name: "Supporter", donation: true, hidden: true, cost: { display: "$1.00" },
    quantity_sold: 1, quantity_total: 5,
  };
  const longName = "Very long private ticket class name that needs trimming";
  const longPrice = "$" + "1".repeat(65);
  const secondPage = [
    donation, { ...donation, id: "4", name: longName },
    { ...paid, id: "5", cost: { display: longPrice } }, { ...free, id: "6" },
  ];
  scenario({
    now: Date.UTC(2026, 5, 1),
    actionDataBySlug: {
      ...ticketEventData,
      EVENTBRITE_LIST_TICKET_CLASSES: { ...wrappedPage("ticket_classes", [free, paid], "more").raw_response, waitlist_held: 0 },
    },
    ticketClassPages: { more: { data: wrappedPage("ticket_classes", secondPage).raw_response } },
  });
  const { isError, body } = await invoke("list_ticket_classes", undefined, ticketTarget);
  expect(isError).toBe(false);
  expect(body.ticket_classes.map((ticket: { id: string }) => ticket.id)).toEqual(["1", "2", "3", "4", "5", "6"]);
  expect(body.ticket_classes[0]).toMatchObject({ type: "free", price: null, sales_start: null, sales_end: null });
  expect(body.ticket_classes[1]).toEqual({
    id: "2", name: "VIP", type: "paid", price: "$5.00", quantity_sold: 3, sale_state: "On sale", sold: 3, total: 10, remaining: 7,
    on_sale_status: "AVAILABLE", sales_start: "Fri, Dec 4, 6:00 PM CST", sales_end: "Sat, Dec 5, 6:30 PM CST",
    minimum_quantity: 1, maximum_quantity: 2, hidden: false,
  });
  expect(body.ticket_classes[2]).toMatchObject({ type: "donation", price: null, remaining: 4, hidden: true });
  expect(body.ticket_classes[3].name).toBe(longName);
  expect(body.ticket_classes[4].price).toBe(longPrice);
  const [header, rows] = body._voiceos_glance.blocks;
  expect(header).toEqual({ type: "header", title: exampleEvent.name.text });
  expect(rows.type).toBe("keyValue");
  expect(rows.pairs).toHaveLength(5);
  expect(rows.pairs.slice(0, 3)).toEqual([
    ["General admission", "On sale · 0/10 sold · Free"], ["VIP", "On sale · 3/10 sold · $5.00"], ["Supporter (Hidden)", "On sale · 1/5 sold · Donation"],
  ]);
  expect(rows.pairs[3][0]).toEndWith(" (Hidden)");
  expect(rows.pairs[3][0].length).toBeLessThanOrEqual(32);
  expect(rows.pairs[4][1].length).toBe(64);
  expect(actionCalls()).toEqual([
    ticketLookup,
    ["EVENTBRITE_LIST_TICKET_CLASSES", { event_id: exampleEvent.id }],
    ["EVENTBRITE_LIST_TICKET_CLASSES", { event_id: exampleEvent.id, continuation: "more" }],
  ]);
});

test("list_ticket_classes reports an empty list", async () => {
  save();
  scenario({ actionDataBySlug: { ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", []) } });
  expect(await invoke("list_ticket_classes", undefined, ticketTarget)).toMatchObject({
    isError: false, body: { ticket_classes: [], message: "No ticket classes yet." },
  });
});

test("list_ticket_classes stops if Eventbrite repeats a cursor", async () => {
  save();
  scenario({ actionDataBySlug: { ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [], "repeat") } });
  expect(await invoke("list_ticket_classes", undefined, ticketTarget)).toMatchObject({
    isError: true, body: { message: "Eventbrite repeated a ticket class page." },
  });
  expect(actionCalls()).toHaveLength(3);
});

test("list_ticket_classes shows draft-event tickets as not on sale", async () => {
  save();
  const ticket = {
    id: "1", name: "VIP", free: true, donation: false, hidden: false, quantity_sold: 0, quantity_total: 10,
    on_sale_status: "AVAILABLE", minimum_quantity: 1, maximum_quantity: null, sales_start: null, sales_end: null,
  };
  scenario({ actionDataBySlug: {
    EVENTBRITE_GET_EVENT: { raw_response: { ...exampleEvent, status: "draft" } },
    EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [ticket]).raw_response,
  } });
  const { body } = await invoke("list_ticket_classes", undefined, ticketTarget);
  expect(body.ticket_classes[0].sale_state).toBe("Not on sale (draft)");
  expect(body._voiceos_glance.blocks[1].pairs[0]).toEqual(["VIP", "Not on sale (draft) · 0/10 sold · Free"]);
});

test("create_ticket_class names a short ticket in its status", async () => {
  save();
  scenario({ actionData: exampleEvent, proxyStatus: 201, proxyData: exampleTicket });
  const { body } = await confirmTicket("create_ticket_class", { ...targetInput, type: "Free", name: "VIP", quantity_total: 5 });
  expect(body._voiceos_glance.blocks[1]).toEqual({ type: "keyValue", pairs: [["Status", "VIP ticket created: Free · 5 tickets"]] });
});

test("list_ticket_classes checks the event name before reading tickets", async () => {
  save();
  scenario({ actionDataBySlug: ticketEventData });
  expect(await invoke("list_ticket_classes", undefined, { ...ticketTarget, event_name: "Different event" })).toMatchObject({
    isError: true, body: { message: expect.stringContaining("no longer matches the confirmed name") },
  });
  expect(actionCalls()).toEqual([ticketLookup]);
});

test("list_ticket_classes requires reconnect after a 401 from the ticket class action", async () => {
  save();
  scenario({ actionDataBySlug: ticketEventData, actionHttpStatusBySlug: { EVENTBRITE_LIST_TICKET_CLASSES: 401 } });
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await invoke("list_ticket_classes", undefined, ticketTarget)).toMatchObject({
      isError: true, body: { message: expired },
    });
  }
  expect(saved()).toEqual({ ...active, rejectedAccountId: active.accountId });
  expect(actionCalls()).toEqual([ticketLookup, ["EVENTBRITE_LIST_TICKET_CLASSES", { event_id: exampleEvent.id }]]);
});

test("get_orders defaults to active and returns only counts and amounts across pages", async () => {
  save();
  const rows = Array(7).fill(exampleOrder);
  scenario({ actionData: wrappedPage("orders", rows, "order-next", 30).raw_response,
    orderPages: { "order-next": wrappedPage("orders", [exampleOrder, { ...exampleOrder, costs: { gross: { currency: "CAD", value: 1234 } } }]) },
  });
  const { isError, body } = await invoke("get_orders", undefined, { event_id: exampleEvent.id });
  expect(isError).toBe(false);
  expect(body).toEqual({
    total: 30, gross: "$215.92 · CA$12.34", gross_complete: true, message: "30 orders in total. Gross: $215.92 · CA$12.34.",
    _voiceos_glance: { blocks: [{ type: "header", title: "Eventbrite orders" }, { type: "stats", items: [
      { label: "Total orders", value: "30" }, { label: "Total", value: "$215.92 · CA$12.34" },
    ] }] },
  });
  for (const detail of [exampleOrder.name, exampleOrder.email, exampleOrder.id]) {
    expect(JSON.stringify(body)).not.toContain(detail);
  }
  scenario({ actionData: wrappedPage("orders", []) });
  const singlePage = await invoke("get_orders", undefined, { event_id: exampleEvent.id, status: "all" });
  expect(singlePage).toMatchObject({ isError: false, body: { total: 0, gross: "—", gross_complete: true } });
  expect(singlePage.body._voiceos_glance.blocks[1].items).toContainEqual(expect.objectContaining({ label: "Total" }));
  expect(actionCalls()).toEqual([
    ["EVENTBRITE_LIST_EVENT_ORDERS", { event_id: exampleEvent.id, status: "active" }],
    ["EVENTBRITE_LIST_EVENT_ORDERS", { event_id: exampleEvent.id, status: "active", continuation: "order-next" }],
    ["EVENTBRITE_LIST_EVENT_ORDERS", { event_id: exampleEvent.id, status: "both" }],
  ]);
});

test("get_orders reports an unavailable gross if a later order is missing its amount", async () => {
  save();
  scenario({ actionData: wrappedPage("orders", [exampleOrder], "more", 2),
    orderPages: { more: wrappedPage("orders", [{}]) },
  });
  const result = await invoke("get_orders", undefined, { event_id: exampleEvent.id });
  expect(result).toMatchObject({ isError: false, body: { total: 2, gross: "Unavailable", gross_complete: false } });
});

test("an absent first-page object_count stays unavailable across pages", async () => {
  save();
  scenario({ actionData: { attendees: [exampleAttendee], pagination: { has_more_items: true, continuation: "more" } },
    attendeePages: { more: wrappedPage("attendees", []) },
  });
  const attendees = await invoke("get_attendees", undefined, targetInput);
  expect(attendees.body).toMatchObject({ total: null, checked_in_complete: true, message: "Attendee total unavailable; 1 checked in." });
});

const aggregateScans = [
  ["get_attendees", "attendees", "attendeePages", exampleAttendee, "checked_in_complete", "20"],
  ["get_orders", "orders", "orderPages", exampleOrder, "gross_complete", "$539.80"],
] as const;

test.each(aggregateScans)("%s caps its scan and marks only unfinished totals as lower bounds", async (tool, key, pagesKey, row, flag, amount) => {
  save();
  for (const more of [true, false]) {
    const pages = Object.fromEntries(Array.from({ length: 19 }, (_, i) => [
      String(i + 2), wrappedPage(key, [row], i < 18 || more ? String(i + 3) : undefined),
    ]));
    scenario({ actionData: wrappedPage(key, [row], "2", 99), [pagesKey]: pages });
    const start = actionCalls().length;
    const result = await invoke(tool, undefined, { event_id: exampleEvent.id, ...(tool === "get_attendees" && { name: "Alex", event_name: targetInput.event_name }) });
    if (tool === "get_attendees") expect(result.body).toMatchObject({ matches: [], matches_complete: !more });
    expect(actionCalls().length - start).toBe(20);
    expect(result).toMatchObject({ isError: false, body: { total: 99, [flag]: !more } });
    expect(result.body.message).toContain(more ? `at least ${amount}` : amount);
    expect(result.body._voiceos_glance.blocks[1].items[1].value).toBe(more ? `≥ ${amount}` : amount);
  }
});

test.each(aggregateScans)("%s stops on a repeated continuation", async (tool, key, pagesKey, row) => {
  save();
  const page = wrappedPage(key, [row], "loop");
  scenario({ actionData: page, [pagesKey]: { loop: page } });
  const result = await invoke(tool, undefined, { event_id: exampleEvent.id });
  expect(result).toMatchObject({ isError: true, body: { message: expect.stringContaining("repeated") } });
  expect(actionCalls()).toHaveLength(2);
});

test("reads unwrap nested Composio envelopes and hide unexpected shapes behind a plain error", async () => {
  save();
  scenario({ actionData: { data: { raw_response: exampleEvent } } });
  expect((await invoke("get_event", undefined, { event_id: exampleEvent.id })).body.event).toEqual(exampleEvent);
  scenario({ actionData: { raw_response: { id: exampleEvent.id } } });
  expect(await invoke("get_event", undefined, { event_id: exampleEvent.id }))
    .toMatchObject({ isError: true, body: { error: "Eventbrite returned an unexpected response." } });
});

test("a read maps Eventbrite 401 to reconnect guidance and sends no notification", async () => {
  save();
  scenario({ actionData: { raw_response: { status_code: 401, error: "INVALID_AUTH", error_description: "Invalid OAuth token" } } });
  expect(await invoke("get_event", undefined, { event_id: exampleEvent.id }))
    .toMatchObject({ isError: true, body: { error: expired } });
  expect(notifications).toEqual([]);
});

const draftInput = {
  name: 'Jazz & <Print> "Night"',
  start: "2026-11-01T00:30",
  end: "2026-11-01T02:30",
  timezone: "America/New_York",
};
const editLink = `https://www.eventbrite.com/manage/events/${exampleEvent.id}/details`;
const targetInput = { event_id: exampleEvent.id, event_name: "Printmaking workshop" };
const draftEvent = {
  ...exampleEvent, status: "draft", name: { text: draftInput.name },
  start: { local: draftInput.start + ":00", utc: "2026-11-01T04:30:00Z", timezone: draftInput.timezone },
  end: { local: draftInput.end + ":00", utc: "2026-11-01T07:30:00Z", timezone: draftInput.timezone },
};
const exampleTicket = { id: "93714211", name: "General admission", quantity_total: 30 };

async function prepareEvent(tool: "confirm_event_create" | "confirm_event_update" | "confirm_event_unpublish" | "confirm_event_cancel", args: object, onprogress?: (value: { progress: number }) => void) {
  const verb = { confirm_event_create: "create_event", confirm_event_update: "update_event", confirm_event_publish: "publish_event", confirm_event_unpublish: "unpublish_event", confirm_event_cancel: "cancel_event" }[tool];
  const prepared = await invoke(verb, onprogress, args);
  expect(prepared.isError).toBe(false);
  expect(prepared.body._voiceos_glance).toBeUndefined();
  const confirmation = prepared.body[`${tool}_arguments`];
  expect(confirmation?.draft_id).toEqual(expect.any(String));
  return confirmation;
}

test("confirm_event_create resolves the organization and creates only a draft, with DST-aware timestamps and escaped text", async () => {
  save();
  scenario({ actionDataBySlug: {
    EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", [organization]),
    EVENTBRITE_CREATE_EVENT: { data: { raw_response: draftEvent } },
  } });
  const progress: number[] = [];
  const draft = await prepareEvent("confirm_event_create", { ...draftInput, name: "Original name" }, event => progress.push(event.progress));
  expect(draft.preview.venue).toBeUndefined();
  expect(draft.preview.when).toMatch(/Sun, Nov 1.*12:30.*2:30 AM EST.*EDT/);
  expect(draft.preview).toMatchObject({
    format: "In person · venue to be announced", visibility: "Listed publicly", currency: "USD",
  });
  expect(progress).toEqual([]);
  expect(notifications).toEqual([]);
  const response = await invoke("confirm_event_create", event => progress.push(event.progress), {
    ...draft, name: draftInput.name, description: "<Welcome> & enjoy\r\nBring 'ink'.",
  });
  expect(response).toMatchObject({ isError: false, body: {
    event: draftEvent, edit_url: editLink, message: `Created an Eventbrite draft. Add a ticket class before publishing. Edit on Eventbrite: ${editLink}`,
  } });
  expect(response.body._voiceos_glance.blocks[2]).toMatchObject({ label: "Edit on Eventbrite", data: { url: editLink } });
  expect(response.body._voiceos_glance.blocks[1].pairs[0]).toEqual([
    "When", draft.preview.when,
  ]);
  expect(actionCalls()).toEqual([
    ["EVENTBRITE_LIST_USER_ORGANIZATIONS", {}],
    ["EVENTBRITE_CREATE_EVENT", { organization_id: organization.id, event: {
      name: { html: "Jazz &amp; &lt;Print&gt; &quot;Night&quot;" },
      description: { html: "&lt;Welcome&gt; &amp; enjoy<br>Bring &#39;ink&#39;." },
      start: { timezone: draftInput.timezone, utc: draftEvent.start.utc },
      end: { timezone: draftInput.timezone, utc: draftEvent.end.utc },
      currency: "USD", online_event: false, listed: true,
    } }],
  ]);
  expect(progress).toEqual([0, 100]);
  expect(notifications).toEqual([]);
});

test("multi-org create returns the organization choice without write feedback or event creation", async () => {
  save();
  const other = { id: "17384592862", name: "River Arts" };
  scenario({ actionDataBySlug: {
    EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", [organization, other]),
  } });
  const progress: number[] = [];
  expect(await invoke("create_event", event => progress.push(event.progress), draftInput)).toMatchObject({ isError: false, body: {
    organizations: [{ id: organization.id, name: organization.name }, other],
    message: "Which Eventbrite organization should I use?",
    _voiceos_glance: { blocks: [expect.objectContaining({ title: "Choose an organization" }), expect.anything()] },
  } });
  expect(actionCalls()).toEqual([["EVENTBRITE_LIST_USER_ORGANIZATIONS", {}]]);
  expect(progress).toEqual([]);
  expect(notifications).toEqual([]);
});

test.each([
  [{ timezone: "Not/A_Zone" }, "valid IANA timezone"],
  [{ timezone: "+05:30" }, "valid IANA timezone"],
  [{ start: "2026-02-30T00:30" }, "valid local dates"],
  [{ start: "2026-11-01 00:30" }, "valid local dates"],
  [{ start: "2027-03-14T02:30", end: "2027-03-14T03:30" }, "does not exist"],
  [{ start: "2026-11-01T01:30" }, "occurs twice"],
  [{ end: draftInput.start }, "end must be after"],
])("rejects invalid confirm_event_create times %j before writing", async (invalid, detail) => {
  save();
  const response = await invoke("create_event", undefined, { ...draftInput, organization_id: organization.id, ...invalid });
  expect(response.isError).toBe(true);
  expect(response.body.message).toContain(detail);
  expect(actionCalls()).toEqual([]);
  expect(notifications).toEqual([]);
});

test("confirm_event_update verifies the normalized name and sends exactly the partial patch", async () => {
  save();
  const updated = { ...exampleEvent, description: { text: "New & updated." }, online_event: false, capacity: 30 };
  scenario({ actionDataBySlug: {
    EVENTBRITE_GET_EVENT: { raw_response: exampleEvent },
    EVENTBRITE_UPDATE_EVENT: { data: updated },
  } });
  const draft = await prepareEvent("confirm_event_update", {
    ...targetInput, event_name: "  PRINTMAKING \t workshop\n", description: "New & updated.\nBring ink.", online_event: false, capacity: 30,
  });
  expect(draft.preview).toEqual({
    event: "  PRINTMAKING \t workshop\n", description: "New & updated. Bring ink.",
    format: "In person · venue to be announced", capacity: "30",
  });
  expect(await invoke("confirm_event_update", undefined, draft)).toMatchObject({ isError: false, body: { changed_fields: ["description", "online_event", "capacity"] } });
  expect(actionCalls()).toEqual([
    eventLookup, eventLookup,
    ["EVENTBRITE_UPDATE_EVENT", {
      event_id: exampleEvent.id,
      event: { description: { html: "New &amp; updated.<br>Bring ink." }, online_event: false, capacity: 30 },
    }],
  ]);
  expect(notifications).toEqual([]);
});

test("confirm_event_update uses the existing timezone across spring DST and sends only supplied times", async () => {
  save();
  const current = {
    ...exampleEvent,
    start: { local: "2027-03-14T01:00:00", utc: "2027-03-14T06:00:00Z", timezone: "America/New_York" },
    end: { local: "2027-03-14T04:30:00", utc: "2027-03-14T08:30:00Z", timezone: "America/New_York" },
  };
  const newStart = { local: "2027-03-14T03:30:00", utc: "2027-03-14T07:30:00Z", timezone: "America/New_York" };
  scenario({ actionDataBySlug: {
    EVENTBRITE_GET_EVENT: current,
    EVENTBRITE_UPDATE_EVENT: { ...current, start: newStart },
  } });
  const draft = await prepareEvent("confirm_event_update", { ...targetInput, start: "2027-03-14T03:30" });
  expect(draft.preview.when).toMatch(/Sun, Mar 14.*3:30.*4:30 AM EDT/);
  const response = await invoke("confirm_event_update", undefined, draft);
  expect(response).toMatchObject({ isError: false, body: { changed_fields: ["start"] } });
  expect(response.body._voiceos_glance.blocks[2].pairs).toEqual([["When", "Sun, Mar 14, 2027, 3:30 – 4:30 AM EDT"]]);
  expect(actionCalls()[2]).toEqual(["EVENTBRITE_UPDATE_EVENT", {
    event_id: exampleEvent.id, event: { start: { timezone: newStart.timezone, utc: newStart.utc } },
  }]);
  const invalid = await invoke("update_event", undefined, { ...targetInput, start: "2027-03-14T05:00" });
  expect(invalid).toMatchObject({ isError: true, body: { message: "The event end must be after its start." } });
  expect(actionCalls().filter(([slug]) => slug === "EVENTBRITE_UPDATE_EVENT")).toHaveLength(1);
});

test("a timezone-only update preserves the existing UTC instants", async () => {
  save();
  scenario({ actionData: exampleEvent });
  const timezone = "America/Los_Angeles";
  const draft = await prepareEvent("confirm_event_update", { ...targetInput, timezone });
  expect(await invoke("confirm_event_update", undefined, draft))
    .toMatchObject({ isError: false, body: { changed_fields: ["timezone"] } });
  expect(actionCalls()[2]).toEqual(["EVENTBRITE_UPDATE_EVENT", {
    event_id: exampleEvent.id, event: {
      start: { timezone, utc: exampleEvent.start.utc },
      end: { timezone, utc: exampleEvent.end.utc },
    },
  }]);
});

test("update_event refuses a renamed target and directs the caller to find_event", async () => {
  save();
  scenario({ actionData: exampleEvent });
  const response = await invoke("update_event", undefined, { ...targetInput, name: "New name", event_name: "Renamed event" });
  expect(response.isError).toBe(true);
  expect(response.body.message).toContain("find_event");
  expect(actionCalls()).toEqual([["EVENTBRITE_GET_EVENT", { event_id: exampleEvent.id, expand: "venue,ticket_classes" }]]);
  expect(notifications).toEqual([]);
});

const ticketInput = { ...targetInput, name: "VIP", quantity_total: 10, type: "Free" };
const proxyPath = "/api/v3.1/tools/execute/proxy";

// Runs the prepare step and, when it succeeds, confirms its draft unchanged (what the card does).
async function confirmTicket(tool: "create_ticket_class" | "update_ticket_class", args: object) {
  const prepared = await invoke(tool, undefined, args);
  if (prepared.isError) return prepared;
  const confirm = tool === "create_ticket_class" ? "confirm_ticket_create" : "confirm_ticket_update";
  return invoke(confirm, undefined, prepared.body[`${confirm}_arguments`]);
}

const ticketEndpoint = `/v3/events/${exampleEvent.id}/ticket_classes/`;

function proxyCalls() {
  return events().filter(event => event.path === proxyPath);
}

test("create_ticket_class accepts the live free-ticket request and ends sales at the event start", async () => {
  save();
  scenario({ actionData: exampleEvent, proxyStatus: 201, proxyData: exampleTicket });
  expect(await confirmTicket("create_ticket_class", {
    ...targetInput, type: "Free", name: "General Admission", quantity_total: 10,
  })).toMatchObject({ isError: false, body: {
    _voiceos_glance: { blocks: [expect.anything(), { type: "keyValue", pairs: [["Status", "Ticket created: Free · 10 tickets"]] }] },
  } });
  expect(notifications).toEqual([]);
  expect(proxyCalls()).toHaveLength(1);
  expect(proxyCalls()[0].body?.body).toEqual({ ticket_class: {
    name: "General Admission", free: true, quantity_total: 10, sales_end: exampleEvent.start.utc,
  } });
});

test.each([
  ["USD", { type: "Free", price: 0 }, { free: true }, "free"],
  ["USD", { type: "Paid", price: 5 }, { free: false, cost: "USD,500" }, "paid, $5.00"],
  ["JPY", { type: "Paid", price: 2500 }, { free: false, cost: "JPY,2500" }, "paid, ¥2,500"],
  ["USD", { type: "Donation" }, { donation: true, free: false }, "donation"],
] as const)("create_ticket_class sends the %s pricing for %j through the proxy", async (currency, pricing, fields, details) => {
  save();
  scenario({ actionData: { ...exampleEvent, currency }, proxyStatus: 201, proxyData: { raw_response: exampleTicket } });
  const confirmation = { ...ticketInput, ...pricing, name: "Edited VIP", description: "" };
  expect(await confirmTicket("create_ticket_class", confirmation)).toMatchObject({
    isError: false, body: {
      ticket_class: exampleTicket,
      message: `Created the Edited VIP ticket class (${details}, 10 spots) for ${targetInput.event_name}.`,
      _voiceos_glance: { blocks: [expect.objectContaining({ type: "header", title: "Edited VIP" }), expect.objectContaining({ type: "keyValue" })] },
    },
  });
  expect(proxyCalls()).toEqual([{
    kind: "request", method: "POST", path: proxyPath,
    body: {
      connected_account_id: active.accountId, user_id: identity.userId, parameters: [],
      method: "POST", endpoint: ticketEndpoint, body: { ticket_class: {
        name: "Edited VIP", quantity_total: 10, sales_end: exampleEvent.start.utc, ...fields,
      } },
    },
  }]);
});

test("ticket confirmation converts local dates and sends limits and edited card text", async () => {
  save();
  scenario({ actionData: exampleEvent, proxyData: exampleTicket });
  expect(await confirmTicket("create_ticket_class", {
    ...ticketInput, name: "Balcony", description: "Ink & paper",
    sales_start: "Dec 4, 2026 6:00 PM", sales_end: "2026-12-05T19:00",
    minimum_quantity: 2, maximum_quantity: 4,
  })).toMatchObject({ isError: false });
  expect(proxyCalls()[0].body?.body).toEqual({ ticket_class: {
    name: "Balcony", description: "Ink & paper", quantity_total: 10, free: true,
    sales_start: "2026-12-05T00:00:00Z", sales_end: "2026-12-06T01:00:00Z", minimum_quantity: 2, maximum_quantity: 4,
  } });
});

test("ticket confirmation converts readable midnight and noon from the event's local time", async () => {
  save();
  scenario({ actionData: exampleEvent, proxyData: exampleTicket });
  expect(await confirmTicket("create_ticket_class", {
    ...ticketInput, sales_start: "Dec 5, 2026 12:00 AM", sales_end: "Dec 5, 2026 12:00 PM",
  })).toMatchObject({ isError: false });
  expect(proxyCalls()).toHaveLength(1);
  expect(proxyCalls()[0].body?.body).toMatchObject({ ticket_class: {
    sales_start: "2026-12-05T06:00:00Z", sales_end: "2026-12-05T18:00:00Z",
  } });
});

test.each([
  [{ event_name: "Renamed event" }, "Re-check the event with find_event before trying again."],
  [{ type: "Donation", price: 0 }, "Donation tickets have no fixed price."],
  [{ type: "Paid" }, "Give a price for a paid ticket, or make it free."],
  [{ type: "Paid", price: 0 }, "Give a price for a paid ticket, or make it free."],
  [{ type: "Free", price: 5 }, "Free tickets can't have a price."],
  [{ sales_start: "2026-12-05T18:30" }, "Sales end must be after sales start."],
  [{ sales_end: "2026-12-05T20:01" }, "Sales end can't be after the event ends."],
  [{ sales_start: "tomorrow at noon" }, "Enter sales dates as Dec 11, 2026 8:00 PM or YYYY-MM-DDTHH:mm"],
  [{ sales_start: "Feb 30, 2026 8:00 PM" }, "Enter sales dates as Dec 11, 2026 8:00 PM or YYYY-MM-DDTHH:mm"],
  [{ sales_start: "2026-12-05T24:00" }, "Enter sales dates as"],
  [{ minimum_quantity: 4, maximum_quantity: 3 }, "Maximum per order must be at least the minimum per order."],
  [{ minimum_quantity: 11 }, "Per-order limits can't exceed the total ticket quantity."],
  [{ maximum_quantity: 11 }, "Per-order limits can't exceed the total ticket quantity."],
] as const)("create_ticket_class rejects %j before writing", async (input, message) => {
  save();
  scenario({ actionData: exampleEvent });
  expect(await confirmTicket("create_ticket_class", { ...ticketInput, ...input })).toMatchObject({
    isError: true, body: { message: expect.stringContaining(message) },
  });
  expect(proxyCalls()).toEqual([]);
});

test("create_ticket_class rejects an event without a usable schedule", async () => {
  save();
  scenario({ actionData: { ...exampleEvent, end: null } });
  expect(await confirmTicket("create_ticket_class", ticketInput)).toMatchObject({
    isError: true, body: { message: "Eventbrite did not provide the event schedule. Re-check the event before setting ticket sales dates." },
  });
  expect(proxyCalls()).toEqual([]);
});

test("create_ticket_class directs users to Eventbrite when sales dates need a missing timezone", async () => {
  save();
  scenario({ actionData: {
    ...exampleEvent, start: { ...exampleEvent.start, timezone: undefined }, end: { ...exampleEvent.end, timezone: undefined },
  } });
  expect(await confirmTicket("create_ticket_class", { ...ticketInput, sales_end: "2026-12-05T19:00" })).toMatchObject({
    isError: true, body: { message: "Eventbrite did not provide the event timezone. Set sales dates on eventbrite.com." },
  });
  expect(proxyCalls()).toEqual([]);
});

test("create_ticket_class rejects nonpositive integer fields", async () => {
  save();
  for (const field of ["quantity_total", "minimum_quantity", "maximum_quantity"]) {
    const args = { ...ticketInput, [field]: 0 };
    expect((await client.callTool({ name: "create_ticket_class", arguments: args })).isError).toBe(true);
  }
  expect(events()).toEqual([]);
});

test("create_ticket_class rejects non-digit event IDs before making a request", async () => {
  save();
  for (const event_id of ["123/456", "123\n"]) {
    expect(await confirmTicket("create_ticket_class", { ...ticketInput, event_id })).toMatchObject({
      isError: true, body: { message: "An Eventbrite ticket event ID must contain only digits." },
    });
  }
  expect(events()).toEqual([]);
});

test("create_ticket_class rejects reserved seating before a write", async () => {
  save();
  scenario({ actionData: { ...exampleEvent, is_reserved_seating: true } });
  expect(await confirmTicket("create_ticket_class", ticketInput)).toMatchObject({
    isError: true, body: { message: "Tiered (reserved seating) events aren't supported. Manage their tickets on eventbrite.com." },
  });
  expect(proxyCalls()).toEqual([]);
});

test.each([{ proxyStatus: 401 }, { proxyHttpStatus: 401 }])("ticket proxy %j requires reconnect", async config => {
  save();
  scenario({ actionData: exampleEvent, ...config });
  expect(await confirmTicket("create_ticket_class", ticketInput)).toMatchObject({ isError: true, body: { message: expired } });
  expect(saved()).toEqual({ ...active, rejectedAccountId: active.accountId });
  expect(await confirmTicket("create_ticket_class", ticketInput)).toMatchObject({ isError: true, body: { message: expired } });
  expect(proxyCalls()).toHaveLength(1);
});

test("ticket proxy surfaces Eventbrite validation details with credentials redacted", async () => {
  save();
  scenario({ actionData: exampleEvent, proxyStatus: 400, proxyData: {
    error: "INVALID_PRICE", error_description: `Check the price. api_key=${key} access_token=secret-token`,
  } });
  const response = await confirmTicket("create_ticket_class", ticketInput);
  expect(response).toMatchObject({ isError: true, body: { message: expect.stringContaining("Check the price.") } });
  expect(notifications).toEqual([]);
  expect(JSON.stringify(response)).not.toContain(key);
  expect(JSON.stringify(response)).not.toContain("secret-token");
  expect(proxyCalls()).toHaveLength(1);
});

test("ticket proxy returns a fallback error once for a 500 without details", async () => {
  save();
  scenario({ actionData: exampleEvent, proxyStatus: 500, proxyData: {} });
  expect(await confirmTicket("create_ticket_class", ticketInput)).toMatchObject({
    isError: true, body: { message: "Eventbrite could not create the ticket class." },
  });
  expect(proxyCalls()).toHaveLength(1);
});

test("ticket proxy sends a timed-out write only once", async () => {
  save();
  scenario({ actionData: exampleEvent, proxyHttpStatus: 504 });
  expect(await confirmTicket("create_ticket_class", ticketInput)).toMatchObject({
    isError: true, body: { message: "Eventbrite took too long to respond. Check Eventbrite before retrying a change." },
  });
  expect(proxyCalls()).toHaveLength(1);
});

test("an accepted write with an unexpected response shape still reports success", async () => {
  save();
  scenario({ actionDataBySlug: {
    EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", [organization]),
    EVENTBRITE_CREATE_EVENT: { id: "new-1" },
  } });
  expect(await invoke("confirm_event_create", undefined, await prepareEvent("confirm_event_create", draftInput))).toMatchObject({
    isError: false, body: { event: { id: "new-1" }, message: "Created an Eventbrite draft. Add a ticket class before publishing. Edit on Eventbrite: https://www.eventbrite.com/manage/events/new-1/details" },
  });
});

test("create_ticket_class rejects a price with more precision than the event currency", async () => {
  save();
  scenario({ actionData: { ...exampleEvent, currency: "JPY" } });
  expect(await confirmTicket("create_ticket_class", { ...ticketInput, type: "Paid", price: 100.5 }))
    .toMatchObject({ isError: true, body: { message: "Enter a price representable in JPY with at most 0 decimal places." } });
  expect(actionCalls()).toEqual([["EVENTBRITE_GET_EVENT", { event_id: exampleEvent.id, expand: "venue,ticket_classes" }]]);
  expect(proxyCalls()).toEqual([]);
});

const currentTicket = {
  ...exampleTicket, name: "VIP", description: "Priority seating", free: false, donation: false, hidden: false,
  quantity_sold: 3, cost: { currency: "USD", value: 500, display: "$5.00" }, minimum_quantity: 2, maximum_quantity: 4,
  sales_start: "2026-12-05T00:00:00", sales_end: exampleEvent.start.utc,
};
const ticketUpdateInput = { ...targetInput, ticket_class_id: currentTicket.id, ticket_class_name: currentTicket.name };

test("update_ticket_class finds the class on a later page and sends only the changed settings", async () => {
  save();
  scenario({
    actionDataBySlug: { ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [], "more") },
    ticketClassPages: { more: wrappedPage("ticket_classes", [currentTicket]) }, proxyData: currentTicket,
  });
  expect(await confirmTicket("update_ticket_class", {
    ...ticketUpdateInput, ticket_class_name: " vip ", name: "Balcony", description: currentTicket.description,
    sales_start: "Dec 4, 2026 6:00 PM", sales_end: "Dec 5, 2026 7:00 PM", maximum_quantity: 5,
  })).toMatchObject({ isError: false, body: { message: "Updated VIP: name Balcony, max per order 5, sales end Dec 5, 2026 7:00 PM." } });
  expect(proxyCalls()).toMatchObject([{ body: {
    method: "POST", endpoint: `${ticketEndpoint}${currentTicket.id}/`,
  } }]);
  expect(proxyCalls()[0].body?.body).toEqual({ ticket_class: {
    name: "Balcony", sales_end: "2026-12-06T01:00:00Z", maximum_quantity: 5,
  } });
});

test.each([["Hidden", true], ["Visible", false]] as const)("update_ticket_class sets visibility to %s", async (visibility, hidden) => {
  save();
  scenario({ actionDataBySlug: {
    ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [{ ...currentTicket, hidden: !hidden }]),
  }, proxyData: currentTicket });
  expect(await confirmTicket("update_ticket_class", { ...ticketUpdateInput, visibility })).toMatchObject({ isError: false });
  expect(proxyCalls()).toHaveLength(1);
  expect(proxyCalls()[0].body?.body).toEqual({ ticket_class: { hidden } });
});

test("update_ticket_class includes the buyers note on a sold class's price change", async () => {
  save();
  scenario({ actionDataBySlug: {
    ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [currentTicket]),
  }, proxyData: currentTicket });
  expect(await confirmTicket("update_ticket_class", { ...ticketUpdateInput, price: 8, visibility: "Hidden" }))
    .toMatchObject({ isError: false, body: { message: "Updated VIP: price $8.00, hidden. Existing buyers keep what they paid." } });
  expect(proxyCalls()).toHaveLength(1);
  expect(proxyCalls()[0].body?.body).toEqual({ ticket_class: { free: false, cost: "USD,800", hidden: true } });
});

test("ticket cards show the price in the event currency and each change as before → after", async () => {
  save();
  scenario({ actionData: { ...exampleEvent, currency: "USD" } });
  const created = await invoke("create_ticket_class", undefined, { ...ticketInput, type: "Paid", price: 25 });
  expect(created.body.confirm_ticket_create_arguments.preview).toEqual({
    event: exampleEvent.name.text, type: "Paid", quantity: "10", price: "$25.00",
  });
  scenario({ actionDataBySlug: { ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [currentTicket]) } });
  const updated = await invoke("update_ticket_class", undefined, { ...ticketUpdateInput, price: 8, quantity_total: 8, visibility: "Hidden" });
  expect(updated.body.confirm_ticket_update_arguments.preview).toEqual({
    event: exampleEvent.name.text, ticket: "VIP", quantity: "30 → 8", price: "$5.00 → $8.00", visibility: "Visible → Hidden", sold: "3",
  });
  expect(proxyCalls()).toEqual([]);
});

test("a ticket draft can't be confirmed twice or with an edited preview", async () => {
  save();
  scenario({ actionData: exampleEvent, proxyData: exampleTicket });
  const { confirm_ticket_create_arguments: args } = (await invoke("create_ticket_class", undefined, ticketInput)).body;
  const stale = "The ticket preview changed, expired, or was already used. Call create_ticket_class again.";
  expect(await invoke("confirm_ticket_create", undefined, { ...args, preview: { ...args.preview, quantity: "99" } }))
    .toMatchObject({ isError: true, body: { message: stale } });
  expect(proxyCalls()).toEqual([]);
});

test("update_ticket_class hides a class with a stale sales end before its sales start", async () => {
  save();
  scenario({ now: Date.UTC(2026, 11, 5), actionDataBySlug: {
    ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [{ ...currentTicket, sales_end: "2026-12-01T00:00:00Z" }]),
  }, proxyData: currentTicket });
  expect(await confirmTicket("update_ticket_class", { ...ticketUpdateInput, visibility: "Hidden" }))
    .toMatchObject({ isError: false });
  expect(proxyCalls()).toHaveLength(1);
  expect(proxyCalls()[0].body?.body).toEqual({ ticket_class: { hidden: true } });
});

test.each([
  [{ type: "Paid", visibility: "Visible" }, "Nothing to change."],
  [{ price: 5 }, "Nothing to change."],
  [{ ticket_class_id: "999" }, "not found. Call list_ticket_classes again."],
  [{ ticket_class_name: "Old VIP", name: "Balcony" }, "no longer matches the confirmed name. Call list_ticket_classes again."],
  [{ quantity_total: 2 }, "3 tickets are already sold; quantity can't go below that."],
  [{ quantity_total: 3 }, "Per-order limits can't exceed the total ticket quantity."],
  [{ maximum_quantity: 1 }, "Maximum per order must be at least the minimum per order."],
  [{ sales_start: "Dec 5, 2026 6:30 PM" }, "Sales end must be after sales start."],
  [{ sales_end: "2026-12-04T17:59" }, "Sales end must be after sales start."],
  [{ sales_end: "2026-12-05T20:01" }, "Sales end can't be after the event ends."],
] as const)("update_ticket_class rejects %j without writing", async (changes, message) => {
  save();
  scenario({ actionDataBySlug: {
    ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [currentTicket]),
  } });
  expect(await confirmTicket("update_ticket_class", { ...ticketUpdateInput, ...changes })).toMatchObject({
    isError: true, body: { message: expect.stringContaining(message) },
  });
  expect(proxyCalls()).toEqual([]);
});

test("update_ticket_class requires a price when switching from Free to Paid", async () => {
  save();
  scenario({ actionDataBySlug: {
    ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [{ ...currentTicket, free: true, cost: null }]),
  } });
  expect(await confirmTicket("update_ticket_class", { ...ticketUpdateInput, type: "Paid" })).toMatchObject({
    isError: true, body: { message: "Give a price for a paid ticket, or make it free." },
  });
  expect(proxyCalls()).toEqual([]);
});

test.each([
  ["Paid to Free", "USD", false, { type: "Free" }, { free: true, cost: "USD,0" }],
  ["Paid to Donation", "JPY", false, { type: "Donation" }, { donation: true, free: false, cost: "JPY,0" }],
  ["Donation to Paid", "USD", true, { type: "Paid", price: 8 }, { free: false, donation: false, cost: "USD,800", quantity_total: currentTicket.quantity_total }],
  ["Donation to Free", "USD", true, { type: "Free", quantity_total: 20 }, { free: true, donation: false, quantity_total: 20 }],
] as const)("update_ticket_class sends the required pricing fields when switching from %s", async (_transition, currency, donation, changes, fields) => {
  save();
  const ticket = { ...currentTicket, donation, cost: donation ? null : { ...currentTicket.cost, currency } };
  scenario({ actionDataBySlug: {
    EVENTBRITE_GET_EVENT: { raw_response: { ...exampleEvent, currency } }, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [ticket]),
  }, proxyData: ticket });
  expect(await confirmTicket("update_ticket_class", { ...ticketUpdateInput, ...changes }))
    .toMatchObject({ isError: false });
  expect(proxyCalls()).toMatchObject([{ body: { method: "POST", endpoint: `${ticketEndpoint}${ticket.id}/` } }]);
  expect(proxyCalls()[0].body?.body).toEqual({ ticket_class: fields });
});

test("update_ticket_class rejects non-digit class IDs before making a request", async () => {
  save();
  const result = await client.callTool({ name: "update_ticket_class", arguments: { ...ticketUpdateInput, ticket_class_id: "1/2" } });
  expect(result.isError).toBe(true);
  expect(events()).toEqual([]);
});

test("update_ticket_class rejects an empty description before making a request", async () => {
  save();
  scenario({ actionDataBySlug: { ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", [currentTicket]) } });
  const result = await client.callTool({ name: "update_ticket_class", arguments: { ...ticketUpdateInput, description: "" } });
  expect(result.isError).toBe(true);
  expect(events()).toEqual([]);
});

test.each([
  ["confirm_event_create", "EVENTBRITE_CREATE_EVENT", { ...draftInput, organization_id: organization.id }],
  ["confirm_event_update", "EVENTBRITE_UPDATE_EVENT", { ...targetInput, listed: false }],
] as const)("%s sends a timed-out write once and reports the uncertainty", async (tool, slug, args) => {
  save();
  scenario({ actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent }, actionHttpStatusBySlug: { [slug]: 504 } });
  const progress: number[] = [];
  const confirmation = await prepareEvent(tool, args);
  expect(await invoke(tool, event => progress.push(event.progress), confirmation)).toMatchObject({
    isError: true, body: { error: "Eventbrite took too long to respond. Check Eventbrite before retrying a change." },
  });
  expect(actionCalls().filter(([action]) => action === slug)).toHaveLength(1);
  expect(progress).toEqual([0, 100]);
  expect(notifications).toEqual([]);
});

const lifecycleWrites = [
  ["confirm_event_publish", "EVENTBRITE_PUBLISH_EVENT", "published", "Published"],
  ["confirm_event_unpublish", "EVENTBRITE_UNPUBLISH_EVENT", "unpublished", "Unpublished"],
  ["confirm_event_cancel", "EVENTBRITE_CANCEL_EVENT", "canceled", "Canceled"],
] as const;
const eventLookup = ["EVENTBRITE_GET_EVENT", { event_id: exampleEvent.id, expand: "venue,ticket_classes" }];

async function lifecycleInput(tool: typeof lifecycleWrites[number][0], target = targetInput) {
  scenario({ actionDataBySlug: {
    EVENTBRITE_GET_EVENT: { ...exampleEvent, name: { text: target.event_name } },
    EVENTBRITE_LIST_EVENT_ORDERS: wrappedPage("orders", []),
  } });
  return prepareEvent(tool, target);
}

test("publish warns only for in-person TBA, requires the reviewed warning and links to editing", async () => {
  save();
  const event = { ...exampleEvent, venue: null };
  scenario({ actionDataBySlug: { EVENTBRITE_GET_EVENT: event, EVENTBRITE_PUBLISH_EVENT: { published: true } } });
  const card = await prepareEvent("confirm_event_publish", targetInput);
  expect(card.preview.venue_warning).toBe("Venue is still To be announced. Attendees will see TBA until you add one on eventbrite.com.");
  expect((await invoke("confirm_event_publish", undefined, { ...card, preview: { event: card.preview.event, when: card.preview.when } })).isError).toBe(true);
  expect(actionCalls()).toEqual([eventLookup]);
  const { body } = await invoke("confirm_event_publish", undefined, card);
  expect(body).toMatchObject({ published: true, edit_url: editLink, message: expect.stringContaining(editLink) });
  expect(body._voiceos_glance.blocks[1].pairs).toEqual([["Status", "Published"], ["Where", "To be announced"]]);
  expect(body._voiceos_glance.blocks[2]).toMatchObject({ label: "Edit on Eventbrite", data: { url: editLink } });
  scenario({ actionData: { ...event, online_event: true } });
  expect((await prepareEvent("confirm_event_publish", targetInput)).preview.venue_warning).toBeUndefined();
});

test.each([
  [{ venue: null }, "The venue changed."],
  [{ ticket_classes: [] }, "Add at least one ticket class"],
] as const)("publish rechecks readiness after confirmation: %j", async (changes, message) => {
  save();
  const card = await lifecycleInput("confirm_event_publish");
  scenario({ actionData: { ...exampleEvent, ...changes } });
  expect(await invoke("confirm_event_publish", undefined, card)).toMatchObject({ isError: true, body: { message: expect.stringContaining(message) } });
  expect(actionCalls()).toEqual([eventLookup, eventLookup]);
});

test("publish checks ticket classes when the expansion is missing", async () => {
  save();
  scenario({ actionDataBySlug: {
    EVENTBRITE_GET_EVENT: { ...exampleEvent, ticket_classes: null },
    EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", []),
  } });
  expect(await invoke("publish_event", undefined, targetInput)).toMatchObject({
    isError: true, body: { message: "Add at least one ticket class before publishing." },
  });
  expect(actionCalls()).toEqual([eventLookup, ["EVENTBRITE_LIST_TICKET_CLASSES", { event_id: exampleEvent.id }]]);
});

test("publish and cancel cards show the confirmed event name and explicit warnings", () => {
  const publish = manifest.tools.find(tool => tool.name === "confirm_event_publish")!.confirmation!.root;
  const cancel = manifest.tools.find(tool => tool.name === "confirm_event_cancel")!.confirmation!.root;
  const target = { type: "keyValue", rows: [{ label: "Event", value: "{{preview.event}}" }, { label: "When", value: "{{preview.when}}" }] };
  expect(publish.children).toContainEqual(expect.objectContaining({ visibleIf: "{{preview.venue_warning}}", text: "{{preview.venue_warning}}", color: "warning" }));
  expect(publish.children).toContainEqual(target);
  expect(publish.children).toContainEqual(expect.objectContaining({
    color: "warning", text: "This event will go live. Ticket availability follows your sales settings.",
  }));
  expect(publish.footer).toEqual([{ type: "actions", items: [
    { label: "Cancel", role: "cancel" }, { label: "Publish", role: "confirm", color: "accent" },
  ] }]);
  expect(cancel.children).toContainEqual({ type: "keyValue", rows: [{ label: "Event", value: "{{preview.event}}" }, { label: "When", value: "{{preview.when}}" }] });
  expect(cancel.children).toContainEqual({ type: "text", text: "This cancels the event and can't be undone", color: "danger" });
  expect(cancel.footer).toEqual([{ type: "actions", items: [
    { label: "Keep event", role: "cancel" }, { label: "Cancel event", role: "confirm", color: "danger" },
  ] }]);
});

test.each(lifecycleWrites)("%s checks the name once, writes only the ID, and returns success", async (tool, slug, status, label) => {
  save();
  const input = await lifecycleInput(tool, { ...targetInput, event_name: "  PRINTMAKING \t workshop " });
  const priorCalls = actionCalls().length;
  scenario({ actionDataBySlug: {
    EVENTBRITE_GET_EVENT: exampleEvent,
    [slug]: { raw_response: { data: { [status]: true } } },
  } });
  const progress: number[] = [];
  const message = `${label} Printmaking workshop.`;
  const response = await invoke(tool, event => progress.push(event.progress), input);
  expect(response).toMatchObject({ isError: false, body: {
    event_id: exampleEvent.id, [status]: true, message,
  } });
  expect(actionCalls().slice(priorCalls)).toEqual([eventLookup, [slug, { event_id: exampleEvent.id }]]);
  expect(progress).toEqual([0, 100]);
  expect(notifications).toEqual([]);
});

test.each(lifecycleWrites)("%s sends no write when the confirmed name is stale", async tool => {
  save();
  const input = await lifecycleInput(tool, { ...targetInput, event_name: "Old event name" });
  const priorCalls = actionCalls().length;
  scenario({ actionData: exampleEvent });
  expect(await invoke(tool, undefined, input))
    .toMatchObject({ isError: true, body: { message: expect.stringContaining("find_event") } });
  expect(actionCalls().slice(priorCalls)).toEqual([eventLookup]);
  expect(notifications).toEqual([]);
});

test.each(lifecycleWrites)("%s keeps an accepted write successful when the response shape changes", async (tool, slug, status) => {
  save();
  const input = await lifecycleInput(tool);
  const priorCalls = actionCalls().length;
  const response = { raw_response: { request_accepted: true } };
  scenario({ actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent, [slug]: response } });
  const output = await invoke(tool, undefined, input);
  expect(output).toMatchObject({ isError: false, body: {
    response: response.raw_response,
    message: expect.stringContaining("Check the event status before retrying."),
  } });
  expect(output.body[status]).toBeUndefined();
  expect(actionCalls().slice(priorCalls)).toEqual([eventLookup, [slug, { event_id: exampleEvent.id }]]);
  expect(notifications).toEqual([]);
});

test.each(lifecycleWrites)("%s treats an explicit false result as a provider refusal", async (tool, slug, status) => {
  save();
  const input = await lifecycleInput(tool);
  const priorCalls = actionCalls().length;
  scenario({ actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent, [slug]: { [status]: false } } });
  expect(await invoke(tool, undefined, input)).toMatchObject({
    isError: true, body: { message: expect.stringContaining("could not") },
  });
  expect(actionCalls().slice(priorCalls)).toEqual([eventLookup, [slug, { event_id: exampleEvent.id }]]);
  expect(notifications).toEqual([]);
});

test.each([
  ["NO_VENUE", "Event is not ready.", `Add a venue on eventbrite.com or mark the event online before publishing. ${editLink}`],
  ["ARGUMENTS_ERROR", "Checkout provider temporarily unavailable.", "Checkout provider temporarily unavailable."],
  ["CHECKOUT_NOT_CONFIGURED", "Checkout is not set up.", "Eventbrite can't publish paid tickets until payouts are set up for this organization on eventbrite.com."],
  ["ARGUMENTS_ERROR", "At least one ticket class is required.", "Add at least one ticket class before publishing."],
  ["ARGUMENTS_ERROR", "Event description is missing.", "Add an event description before publishing."],
] as const)("publish_event maps Eventbrite’s %s validation error to actionable guidance", async (code, error_description, message) => {
  save();
  const card = await lifecycleInput("confirm_event_publish");
  scenario({ actionDataBySlug: {
    EVENTBRITE_GET_EVENT: exampleEvent,
    EVENTBRITE_PUBLISH_EVENT: { data: { raw_response: { status_code: 400, error: code, error_description } } },
  } });
  expect(await invoke("confirm_event_publish", undefined, card)).toMatchObject({ isError: true, body: { message } });
  expect(actionCalls()).toEqual([eventLookup, eventLookup, ["EVENTBRITE_PUBLISH_EVENT", { event_id: exampleEvent.id }]]);
  expect(notifications).toEqual([]);
});

test("missing tax settings on publish gives paid-ticket guidance and a clickable event editor", async () => {
  save();
  const card = await lifecycleInput("confirm_event_publish");
  scenario({
    actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent },
    actionHttpStatusBySlug: { EVENTBRITE_PUBLISH_EVENT: 400 },
    actionHttpError: {
      error: "Failed to publish event. Status code 400. Error: There are errors with your arguments: event.tax_settings - EVENT_TAX_SETTINGS_MISSING",
    },
  });
  expect(await invoke("confirm_event_publish", undefined, card)).toMatchObject({ isError: true, body: {
    message: `Complete your tax settings on Eventbrite before publishing paid tickets. ${editLink}`,
    _voiceos_glance: { blocks: [
      { type: "header", title: "Can't publish Printmaking workshop" },
      { type: "list", rows: [{ title: "Complete tax settings before publishing." }] },
      { type: "widget", label: "Edit on Eventbrite", data: { url: editLink } },
    ] },
  } });
  expect(actionCalls()).toEqual([eventLookup, eventLookup, ["EVENTBRITE_PUBLISH_EVENT", { event_id: exampleEvent.id }]]);
});

test("publish_event reports multiple missing fields from Eventbrite validation details", async () => {
  save();
  const card = await lifecycleInput("confirm_event_publish");
  scenario({
    actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent },
    actionHttpStatusBySlug: { EVENTBRITE_PUBLISH_EVENT: 400 },
    actionHttpError: {
      error: "ARGUMENTS_ERROR", error_description: "There are errors with your arguments.",
      errors: { "event.description": ["This field is required."], "event.venue_id": ["This field is required."] },
    },
  });
  expect(await invoke("confirm_event_publish", undefined, card)).toMatchObject({ isError: true, body: {
    message: `Add a venue on eventbrite.com or mark the event online before publishing. Add an event description before publishing. ${editLink}`,
  } });
  expect(actionCalls()).toEqual([eventLookup, eventLookup, ["EVENTBRITE_PUBLISH_EVENT", { event_id: exampleEvent.id }]]);
});

test("confirm_event_cancel passes through a CANNOT_CANCEL that doesn't mention orders", async () => {
  save();
  scenario({
    actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent, EVENTBRITE_LIST_EVENT_ORDERS: wrappedPage("orders", []) },
    actionHttpStatusBySlug: { EVENTBRITE_CANCEL_EVENT: 400 },
    actionHttpError: { status_code: 400, error: "CANNOT_CANCEL", error_description: "Series occurrences are not in a valid state." },
  });
  expect(await invoke("confirm_event_cancel", undefined, await prepareEvent("confirm_event_cancel", targetInput)))
    .toMatchObject({ isError: true, body: { message: expect.stringContaining("Series occurrences") } });
});

test("confirm_event_cancel recognizes an orders refusal through an SDK HTTP error and tells the user where to refund", async () => {
  save();
  scenario({
    actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent, EVENTBRITE_LIST_EVENT_ORDERS: wrappedPage("orders", []) },
    actionHttpStatusBySlug: { EVENTBRITE_CANCEL_EVENT: 400 },
    actionHttpError: { status_code: 400, error: "CANNOT_CANCEL", error_description: "This event has orders and cannot be canceled." },
  });
  const message = `Refund the event’s orders on eventbrite.com before canceling. ${editLink}`;
  expect(await invoke("confirm_event_cancel", undefined, await prepareEvent("confirm_event_cancel", targetInput))).toMatchObject({ isError: true, body: { message } });
  expect(actionCalls()).toEqual([eventLookup, ["EVENTBRITE_LIST_EVENT_ORDERS", { event_id: exampleEvent.id, status: "active" }], eventLookup, ["EVENTBRITE_CANCEL_EVENT", { event_id: exampleEvent.id }]]);
  expect(notifications).toEqual([]);
});

test.each(lifecycleWrites)("%s sends a timed-out write once and reports an uncertain outcome", async (tool, slug) => {
  save();
  const input = await lifecycleInput(tool);
  const priorCalls = actionCalls().length;
  scenario({ actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent }, actionHttpStatusBySlug: { [slug]: 504 } });
  const progress: number[] = [];
  expect(await invoke(tool, event => progress.push(event.progress), input)).toMatchObject({
    isError: true, body: { message: "Eventbrite took too long to respond. Check Eventbrite before retrying a change." },
  });
  expect(actionCalls().slice(priorCalls)).toEqual([eventLookup, [slug, { event_id: exampleEvent.id }]]);
  expect(progress).toEqual([0, 100]);
  expect(notifications).toEqual([]);
});

test("event time previews collapse one day and show both dates and the year for a multi-day range", async () => {
  scenario({ now: Date.UTC(2026, 5, 1) });
  const args = { ...draftInput, timezone: "America/Chicago", organization_id: organization.id };
  const sameDay = await prepareEvent("confirm_event_create", {
    ...args, start: "2026-12-10T18:00", end: "2026-12-10T19:00", online_event: true, listed: false, currency: "CAD",
  });
  expect(sameDay.preview).toEqual({
    when: "Thu, Dec 10, 6:00 – 7:00 PM CST", format: "Online", visibility: "Unlisted", currency: "CAD",
  });
  const multiDay = await prepareEvent("confirm_event_create", { ...args, start: "2027-12-10T18:00", end: "2027-12-11T19:00" });
  expect(multiDay.preview.when).toMatch(/Fri, Dec 10, 2027.*6:00 PM CST.*Sat, Dec 11, 2027.*7:00 PM CST/);
  expect(actionCalls()).toEqual([]);
});

test("confirm_event_update card shows only requested changes and applies the drafted values", async () => {
  save();
  scenario({ actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent, EVENTBRITE_UPDATE_EVENT: exampleEvent } });
  expect(await invoke("update_event", undefined, targetInput)).toMatchObject({
    isError: true, body: { message: "Provide at least one event field to update." },
  });
  const edit = { ...targetInput, name: "New name" };
  const draft = await prepareEvent("confirm_event_update", edit);
  // The card lists only the requested change; values come from the draft, not card fields.
  expect(draft.preview).toEqual({ event: targetInput.event_name, name: "New name" });
  await expect(invoke("confirm_event_update", undefined, { ...draft, name: "Injected" })).rejects.toThrow(/Unrecognized key/);
  expect(actionCalls().filter(([slug]) => slug === "EVENTBRITE_UPDATE_EVENT")).toEqual([]);
  expect(await invoke("confirm_event_update", undefined, draft))
    .toMatchObject({ isError: false, body: { changed_fields: ["name"] } });
  expect(actionCalls().filter(([slug]) => slug === "EVENTBRITE_UPDATE_EVENT")).toEqual([
    ["EVENTBRITE_UPDATE_EVENT", { event_id: targetInput.event_id, event: { name: { html: "New name" } } }],
  ]);
});

test("update_event chains a voice revision onto the open card's pending changes", async () => {
  save();
  scenario({ actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent, EVENTBRITE_UPDATE_EVENT: exampleEvent } });
  const first = await prepareEvent("confirm_event_update", { ...targetInput, online_event: true });
  // The revision names only the new change; the earlier format change carries over.
  const chained = await prepareEvent("confirm_event_update", { replaces_draft_id: first.draft_id, description: "voiceos event" });
  expect(chained.preview).toEqual({ event: targetInput.event_name, description: "voiceos event", format: "Online" });
  // A later revision overrides the same field instead of stacking it.
  const revised = await prepareEvent("confirm_event_update", { replaces_draft_id: chained.draft_id, online_event: false });
  expect(revised.preview).toEqual({ event: targetInput.event_name, description: "voiceos event", format: "In person · venue to be announced" });

  // Replaced cards can no longer be confirmed, and stale or cross-event revisions are refused.
  for (const stale of [first, chained]) {
    expect(await invoke("confirm_event_update", undefined, stale)).toMatchObject({ isError: true, body: { message: invalidEventDraft("update_event") } });
  }
  expect(await invoke("update_event", undefined, { replaces_draft_id: first.draft_id, name: "x" }))
    .toMatchObject({ isError: true, body: { message: "The pending event update is unavailable. Call update_event again without replaces_draft_id." } });
  expect(await invoke("update_event", undefined, { replaces_draft_id: revised.draft_id, event_id: "other", name: "x" }))
    .toMatchObject({ isError: true, body: { message: expect.stringContaining("Keep the same event") } });

  expect(await invoke("confirm_event_update", undefined, revised)).toMatchObject({ isError: false });
  expect(actionCalls().filter(([slug]) => slug === "EVENTBRITE_UPDATE_EVENT")).toEqual([
    ["EVENTBRITE_UPDATE_EVENT", { event_id: targetInput.event_id, event: { description: { html: "voiceos event" }, online_event: false } }],
  ]);
});

test("a voice revision without the draft id still carries the open card's changes; start_fresh drops them", async () => {
  save();
  scenario({ actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent, EVENTBRITE_UPDATE_EVENT: exampleEvent } });
  // VoiceOS aborts the paused turn on a spoken revision, so the agent re-prepares with only the new change.
  const first = await prepareEvent("confirm_event_update", { ...targetInput, online_event: false });
  const merged = await prepareEvent("confirm_event_update", { ...targetInput, description: "voiceos" });
  expect(merged.preview).toEqual({ event: targetInput.event_name, description: "voiceos", format: "In person · venue to be announced" });
  expect(await invoke("confirm_event_update", undefined, first)).toMatchObject({ isError: true, body: { message: invalidEventDraft("update_event") } });

  const fresh = await prepareEvent("confirm_event_update", { ...targetInput, start_fresh: true, name: "Clean slate" });
  expect(fresh.preview).toEqual({ event: targetInput.event_name, name: "Clean slate" });
  expect(await invoke("confirm_event_update", undefined, fresh)).toMatchObject({ isError: false });
  // A confirmed card is consumed, so the next update starts clean too.
  const after = await prepareEvent("confirm_event_update", { ...targetInput, capacity: 10 });
  expect(after.preview).toEqual({ event: targetInput.event_name, capacity: "10" });
});

const invalidEventDraft = (tool: string) => `The event preview changed, expired, or was already used. Call ${tool} again.`;

test("event draft confirmation rejects missing, wrong-kind, tampered, and expired drafts before writing", async () => {
  save();
  const now = Date.UTC(2026, 5, 1);
  scenario({ now, actionData: exampleEvent });
  const create = await prepareEvent("confirm_event_create", { ...draftInput, organization_id: organization.id });
  const update = await prepareEvent("confirm_event_update", { ...targetInput, name: "New name" });
  for (const rejected of [
    { ...create, draft_id: "missing-draft" },
    { ...create, draft_id: update.draft_id },
    { ...create, preview: { ...create.preview, when: "Different time" } },
    { ...create, preview: { ...create.preview, extra: "Injected text" } },
    { ...create, preview: {} },
  ]) {
    expect(await invoke("confirm_event_create", undefined, rejected))
      .toMatchObject({ isError: true, body: { message: invalidEventDraft("create_event") } });
  }
  expect(await invoke("confirm_event_update", undefined, { ...update, preview: { event: "Different event" } }))
    .toMatchObject({ isError: true, body: { message: invalidEventDraft("update_event") } });
  scenario({ now: now + 15 * 60_000 });
  expect(await invoke("confirm_event_create", undefined, create))
    .toMatchObject({ isError: true, body: { message: invalidEventDraft("create_event") } });
  expect(actionCalls()).toEqual([eventLookup]);
});

test("a second create_event replaces the first create draft before confirmation", async () => {
  save();
  scenario({ actionData: draftEvent });
  const input = { ...draftInput, organization_id: organization.id };
  const old = await prepareEvent("confirm_event_create", input);
  const latest = await prepareEvent("confirm_event_create", { ...input, name: "Revised event" });
  expect(await invoke("confirm_event_create", undefined, old))
    .toMatchObject({ isError: true, body: { message: invalidEventDraft("create_event") } });
  expect(actionCalls()).toEqual([]);
  expect((await invoke("confirm_event_create", undefined, latest)).isError).toBe(false);
  expect(actionCalls().map(([slug]) => slug)).toEqual(["EVENTBRITE_CREATE_EVENT"]);
});

test("simultaneous confirmation consumes the event draft once", async () => {
  save();
  scenario({ actionData: draftEvent });
  const confirmation = await prepareEvent("confirm_event_create", { ...draftInput, organization_id: organization.id });
  const outputs = await Promise.all([
    invoke("confirm_event_create", undefined, confirmation),
    invoke("confirm_event_create", undefined, confirmation),
  ]);
  expect(outputs.filter(output => !output.isError)).toHaveLength(1);
  expect(outputs.find(output => output.isError)?.body.message).toBe(invalidEventDraft("create_event"));
  expect(await invoke("confirm_event_create", undefined, confirmation))
    .toMatchObject({ isError: true, body: { message: invalidEventDraft("create_event") } });
  expect(actionCalls().map(([slug]) => slug)).toEqual(["EVENTBRITE_CREATE_EVENT"]);
});

test.each([
  [{ name: { text: "Renamed event" } }, { start: "2026-12-05T19:00" }, "find_event"],
  [{ end: { ...exampleEvent.end, utc: "2026-12-06T03:00:00Z" } }, { start: "2026-12-05T19:00" }, invalidEventDraft("update_event")],
  [{ start: { ...exampleEvent.start, utc: "2026-12-06T01:00:00Z" } }, { timezone: "America/New_York" }, invalidEventDraft("update_event")],
])("update confirmation checks the live event and refuses a stale review %j", async (change, edit, message) => {
  save();
  scenario({ actionData: exampleEvent });
  const draft = await prepareEvent("confirm_event_update", { ...targetInput, ...edit });
  scenario({ actionData: { ...exampleEvent, ...change } });
  const response = await invoke("confirm_event_update", undefined, draft);
  expect(response.isError).toBe(true);
  expect(response.body.message).toContain(message);
  expect(actionCalls()).toEqual([eventLookup, eventLookup]);
});

test("organization choice survives across tools until switched, unavailable, or disconnected", async () => {
  save();
  const other = { id: "22", name: "Second organization" };
  const organizations = [{ id: organization.id, name: organization.name }, other];
  scenario({ actionDataBySlug: {
    EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", organizations),
    EVENTBRITE_LIST_ORGANIZATION_EVENTS: wrappedPage("events", []),
  } });
  await prepareEvent("confirm_event_create", { ...draftInput, organization_id: other.id });
  expect(saved().organizationId).toBe(other.id);
  expect((await invoke("list_events")).body.organization_id).toBe(other.id);
  expect((await invoke("find_event", undefined, { name: "Jazz", change_organization: true })).body.organizations).toEqual(organizations);
  scenario({ actionDataBySlug: { EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", organizations.slice(0, 1)) } });
  expect((await invoke("create_event", undefined, draftInput)).body.organizations).toEqual(organizations.slice(0, 1));
  expect((await invoke("disconnect_account")).isError).toBe(false);
  expect(saved()).toEqual(identity);
});

test("a verified organization is reused across tools and rechecked after an organization error or account switch", async () => {
  const preference = { ...active, organizationId: organization.id };
  save(preference);
  const actionDataBySlug = {
    EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", [organization]),
    EVENTBRITE_LIST_ORGANIZATION_EVENTS: wrappedPage("events", []),
  };
  scenario({ actionDataBySlug });
  expect((await invoke("list_events")).isError).toBe(false);
  expect((await invoke("find_event", undefined, { name: "Jazz" })).isError).toBe(false);
  await prepareEvent("confirm_event_create", draftInput);
  const orgLookups = () => actionCalls().filter(([slug]) => slug === "EVENTBRITE_LIST_USER_ORGANIZATIONS");
  expect(orgLookups()).toHaveLength(1);

  scenario({ actionDataBySlug: { EVENTBRITE_LIST_ORGANIZATION_EVENTS: {
    status_code: 403, error_description: "Access to the organization was denied.",
  } } });
  expect((await invoke("list_events")).isError).toBe(true);
  scenario({ actionDataBySlug });
  expect((await invoke("list_events")).isError).toBe(false);
  expect(orgLookups()).toHaveLength(2);

  save({ ...preference, accountId: "ca_pending" });
  scenario({ actionDataBySlug: { EVENTBRITE_LIST_USER_ORGANIZATIONS: wrappedPage("organizations", []) } });
  expect((await invoke("list_events")).body.organizations).toEqual([]);
  expect(orgLookups()).toHaveLength(3);
});

test("explicit organization wins and is saved when the change flag carries over", async () => {
  save({ ...active, organizationId: "previous" });
  scenario({ actionDataBySlug: { EVENTBRITE_LIST_ORGANIZATION_EVENTS: wrappedPage("events", []) } });
  const result = await invoke("list_events", undefined, { organization_id: organization.id, change_organization: true });
  expect(result).toMatchObject({ isError: false, body: { organization_id: organization.id } });
  expect(saved()).toEqual({ ...active, organizationId: organization.id });
  expect(actionCalls().map(([slug]) => slug)).toEqual(["EVENTBRITE_LIST_ORGANIZATION_EVENTS"]);
});

// Root can write in a read-only directory.
test.skipIf(process.getuid?.() === 0)("a read still uses the picked organization when its preference cannot be saved", async () => {
  save(active);
  scenario({ actionDataBySlug: { EVENTBRITE_LIST_ORGANIZATION_EVENTS: wrappedPage("events", []) } });
  const mode = statSync(stateDirectory).mode & 0o777;
  chmodSync(stateDirectory, 0o500);
  try {
    const result = await invoke("list_events", undefined, { organization_id: organization.id });
    expect(result).toMatchObject({ isError: false, body: { organization_id: organization.id } });
    expect(saved()).toEqual(active);
  } finally {
    chmodSync(stateDirectory, mode);
  }
});

test("update_event rejects zero capacity before contacting Eventbrite", async () => {
  save();
  const response = await client.callTool({ name: "update_event", arguments: { ...targetInput, capacity: 0 } });
  expect(response.isError).toBe(true);
  expect(events()).toEqual([]);
});

test.each([
  [[3, 4], 6, "7 tickets"],
  [[0, 1], 1, "1 ticket"],
] as const)("update warns about sales across classes %j and lets Eventbrite decide the capacity", async (counts, capacity, sold) => {
  save();
  scenario({ actionDataBySlug: {
    EVENTBRITE_GET_EVENT: { ...exampleEvent, ticket_classes: counts.map(quantity_sold => ({ quantity_sold })) },
    EVENTBRITE_UPDATE_EVENT: exampleEvent,
  } });
  const card = await prepareEvent("confirm_event_update", { ...targetInput, capacity, timezone: "America/New_York" });
  expect(card.preview.capacity).toBe(String(capacity));
  expect(card.preview.previousWhen).toEqual(expect.stringContaining("CST"));
  expect(card.preview.when).toEqual(expect.stringContaining("EST"));
  expect(card.preview.capacityWarning).toBe(capacity === 1 ? undefined : `Capacity is below the ${sold} already sold.`);
  expect(card.preview.timeWarning).toBe(`This event is live with ${sold} sold. Ticket holders will see the new time.`);
  const result = await invoke("confirm_event_update", undefined, card);
  expect(result.isError).toBe(false);
  expect(result.body.changed_fields).toEqual(["capacity", "timezone"]);
  expect(result.body._voiceos_glance.blocks[1].pairs).toEqual([["Status", "Updated time and capacity."]]);
  expect(result.body._voiceos_glance.blocks[2].pairs).toEqual([["When", expect.any(String)], ["Capacity", String(capacity)]]);
});

test("ticket sales states use provider status first and otherwise use inventory and sales dates", async () => {
  save();
  const tickets = [
    { ...currentTicket, on_sale_status: "SOLD_OUT" },
    { ...currentTicket, quantity_sold: 0, quantity_total: 0, sales_start: null, sales_end: null },
    { ...currentTicket, quantity_total: currentTicket.quantity_sold },
    { ...currentTicket, sales_start: "2027-01-01T00:00:00Z" },
    { ...currentTicket, sales_end: "2025-01-01T00:00:00Z" },
    { ...currentTicket, on_sale_status: "AVAILABLE", sales_end: "2025-01-01T00:00:00Z" },
  ];
  scenario({ now: Date.UTC(2026, 5, 1), actionDataBySlug: { ...ticketEventData, EVENTBRITE_LIST_TICKET_CLASSES: wrappedPage("ticket_classes", tickets) } });
  const result = await invoke("list_ticket_classes", undefined, targetInput);
  expect(result.body.ticket_classes.map((ticket: { sale_state: string }) => ticket.sale_state))
    .toEqual(["Sold out", "On sale", "Sold out", expect.stringMatching(/^Sales start .+CST$/), "Sales ended", "On sale"]);
});

test("an unpublish preview cannot authorize cancellation or a different date", async () => {
  save();
  const card = await lifecycleInput("confirm_event_unpublish");
  const priorCalls = actionCalls().length;
  expect((await invoke("confirm_event_cancel", undefined, card)).isError).toBe(true);
  scenario({ actionData: { ...exampleEvent, start: draftEvent.start, end: draftEvent.end } });
  expect(await invoke("confirm_event_unpublish", undefined, card)).toMatchObject({
    isError: true, body: { message: "The event date changed. Call unpublish_event again." },
  });
  expect(actionCalls().slice(priorCalls)).toEqual([eventLookup]);
});

test("unpublish explains the refund route if orders arrive after preparation", async () => {
  save();
  const card = await lifecycleInput("confirm_event_unpublish");
  scenario({ actionDataBySlug: { ...ticketEventData,
    EVENTBRITE_UNPUBLISH_EVENT: { error: "CANNOT_UNPUBLISH", error_description: "This event cannot be unpublished." },
  } });
  expect(await invoke("confirm_event_unpublish", undefined, card)).toMatchObject({ isError: true,
    body: { _voiceos_glance: { blocks: [{ type: "header", title: "Can't unpublish Printmaking workshop" }, { type: "list", rows: [{ title: "Has orders. Refund them, then unpublish." }] }] },
      message: `Eventbrite won't unpublish an event that has orders. Refund them on eventbrite.com, then unpublish it. ${editLink}` },
  });
});

test.each([
  ["cancel_event", `Refund the event’s orders on eventbrite.com before canceling. ${editLink}`],
  ["unpublish_event", `Eventbrite won't unpublish an event that has orders. Refund them on eventbrite.com, then unpublish it. ${editLink}`],
])("%s checks active orders and blocks before confirmation even on a later page", async (tool, message) => {
  save();
  scenario({ actionDataBySlug: { ...ticketEventData, EVENTBRITE_LIST_EVENT_ORDERS: wrappedPage("orders", [], "more") },
    orderPages: { more: wrappedPage("orders", [{ id: exampleOrder.id }]) },
  });
  expect(await invoke(tool, undefined, targetInput)).toEqual({ isError: false, body: { message } });
  expect(actionCalls()).toEqual([eventLookup,
    ["EVENTBRITE_LIST_EVENT_ORDERS", { event_id: exampleEvent.id, status: "active" }],
    ["EVENTBRITE_LIST_EVENT_ORDERS", { event_id: exampleEvent.id, status: "active", continuation: "more" }],
  ]);
  expect(notifications).toEqual([]);
});

test.each(["cancel_event", "unpublish_event"])("%s refuses an incomplete order scan when the next cursor is missing", async tool => {
  save();
  scenario({ actionDataBySlug: { ...ticketEventData, EVENTBRITE_LIST_EVENT_ORDERS: {
    orders: [], pagination: { has_more_items: true },
  } } });
  const result = await invoke(tool, undefined, targetInput);
  expect(result).toMatchObject({ isError: true, body: { message: "Eventbrite did not provide the next page cursor." } });
  expect(Object.keys(result.body).some(key => key.endsWith("_arguments"))).toBe(false);
});

test.each([
  ["confirm_event_publish", "publish_event", "EVENTBRITE_PUBLISH_EVENT", "published"],
  ["confirm_event_cancel", "cancel_event", "EVENTBRITE_CANCEL_EVENT", "canceled"],
  ["confirm_event_unpublish", "unpublish_event", "EVENTBRITE_UNPUBLISH_EVENT", "unpublished"],
] as const)("%s requires a current single-use draft with the reviewed event and date", async (tool, prepare, slug, status) => {
  save();
  const now = Date.UTC(2026, 5, 1);
  const actionDataBySlug = { ...ticketEventData, EVENTBRITE_LIST_EVENT_ORDERS: wrappedPage("orders", []),
    [slug]: { [status]: true } };
  scenario({ now, actionDataBySlug });
  const card = await prepareEvent(tool, targetInput);
  expect(card.preview).toEqual({ event: exampleEvent.name.text, when: "Sat, Dec 5, 6:30 – 8:00 PM CST" });
  expect(await invoke(tool, undefined, { ...card, draft_id: "missing" })).toMatchObject({ isError: true, body: { message: invalidEventDraft(prepare) } });
  scenario({ now: now + 15 * 60_000, actionDataBySlug });
  expect(await invoke(tool, undefined, card)).toMatchObject({ isError: true, body: { message: invalidEventDraft(prepare) } });
  const fresh = await prepareEvent(tool, targetInput);
  expect((await invoke(tool, undefined, fresh)).body[status]).toBe(true);
  expect((await invoke(tool, undefined, fresh)).isError).toBe(true);
  expect(actionCalls().filter(([action]) => action === slug)).toHaveLength(1);
});

test("natural event verbs accept spoken times and return a confirmation before writing", async () => {
  save();
  scenario({ actionDataBySlug: { EVENTBRITE_GET_EVENT: exampleEvent } });
  const schedule = { start: "Dec 20, 2026 7:00 PM", end: "Dec 20, 2026 8:00 PM" };
  const create = await invoke("create_event", undefined, { ...draftInput, ...schedule, organization_id: organization.id });
  const update = await invoke("update_event", undefined, { ...targetInput, ...schedule });
  expect(create.body.confirm_event_create_arguments.preview.when).toContain("7:00 – 8:00 PM");
  expect(update.body.confirm_event_update_arguments.preview.when).toContain("7:00 – 8:00 PM");
  expect(actionCalls()).toEqual([eventLookup]);
});
