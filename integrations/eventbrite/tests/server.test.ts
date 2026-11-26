import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import manifest from "../voiceos.integration.json";
import type { Event, Scenario } from "./mock-composio";

const root = join(import.meta.dir, "..");
const directory = mkdtempSync(join(tmpdir(), "voiceos-eventbrite-"));
const serverPath = join(directory, "server.ts");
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
const readNames = ["list_events", "get_event", "get_attendees", "get_orders"];
const names = ["connect_account", "connection_status", "disconnect_account", ...readNames].sort();
let client: Client;
let notifications: string[];

function scenario(config: Scenario = {}) { writeFileSync(scenarioPath, JSON.stringify(config)); }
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
  return { isError: Boolean(result.isError), body: JSON.parse(result.content[0].text) };
}

beforeAll(() => {
  const source = readFileSync(join(root, "server.ts"), "utf8");
  const browserImport = 'import { execFile } from "node:child_process";';
  expect(source.split(browserImport)).toHaveLength(2);
  expect(source.split("homedir()")).toHaveLength(2);
  writeFileSync(serverPath, source.replace(browserImport, `import { execFile } from ${JSON.stringify(mockPath)};`)
    .replace("homedir()", JSON.stringify(directory)));
  symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "dir");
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

test("manifest and server expose exactly the account and read tools with matching inputs and confirmations", async () => {
  const { tools } = await client.listTools();
  expect(tools.map(tool => tool.name).sort()).toEqual(names);
  expect(manifest.tools.map(tool => tool.name).sort()).toEqual(names);
  for (const tool of manifest.tools) {
    const registered = tools.find(actual => actual.name === tool.name)!;
    expect(registered.description).toBe(tool.description);
    expect(registered.inputSchema).toMatchObject(tool.inputSchema);
    if (!readNames.includes(tool.name)) expect(tool.uiCallable).toBe(true);
    const readOnly = tool.name === "connection_status" || readNames.includes(tool.name);
    expect(registered.annotations?.readOnlyHint).toBe(readOnly);
    if (readOnly) {
      expect(tool.confirmation).toBeUndefined();
      continue;
    }
    expect(tool.confirmation?.root.footer[0].items.map(item => item.role)).toEqual(["cancel", "confirm"]);
    for (const [, binding] of JSON.stringify(tool.confirmation).matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
      expect(Object.hasOwn(tool.inputSchema.properties, binding)).toBe(true);
    }
  }
  expect(manifest.tools[0].execution?.mode).toBe("background");
});

test("connect opens browser OAuth, saves private state, and returns pending before approval", async () => {
  scenario({ accountStatus: "INITIATED" });
  const progress: number[] = [];
  const result = await invoke("connect_account", value => progress.push(value.progress));
  expect(result).toMatchObject({ isError: false, body: { connected: false, status: "Authorization pending" } });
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
  expect((await invoke("connection_status")).body.status).toBe("Authorization pending");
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
  const [widget] = body._voiceos_glance.blocks;
  expect(widget.html).toContain("voiceos:invokeTool");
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

test("list_events resolves and caches one organization, sends defaults, and passes through the next cursor", async () => {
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
  expect(blocks[1].rows[0]).toMatchObject({ subtitle: "2026-12-05 18:30", badge: { text: "live" } });
  expect(blocks[1].rows[0].title.length).toBeLessThanOrEqual(60);

  scenario({ actionDataBySlug: { EVENTBRITE_LIST_ORGANIZATION_EVENTS: wrappedPage("events", []) } });
  const last = await invoke("list_events", undefined, { continuation: first.body.next_continuation });
  expect(last).toMatchObject({ isError: false, body: { events: [], next_continuation: null } });
  const args = { organization_id: organization.id, status: "all", time_filter: "current_future", order_by: "start_asc", page_size: 20 };
  expect(actionCalls()).toEqual([
    ["EVENTBRITE_LIST_USER_ORGANIZATIONS", {}],
    ["EVENTBRITE_LIST_ORGANIZATION_EVENTS", args],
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

test("get_event returns the full expanded event and shows timing in the event's local timezone", async () => {
  save();
  scenario({ actionData: { raw_response: exampleEvent } });
  const progress: number[] = [];
  const { isError, body } = await invoke("get_event", value => progress.push(value.progress), { event_id: exampleEvent.id });
  expect(isError).toBe(false);
  expect(body.event).toEqual(exampleEvent);
  expect(body._voiceos_glance.blocks).toEqual([
    { type: "header", title: "Printmaking workshop", trailing: "live" },
    { type: "keyValue", pairs: [
      ["When", "2026-12-05 18:30 – 2026-12-05 20:00 America/Chicago"],
      ["Where", "North Loop Arts Studio · 210 Main St, Minneapolis, MN"],
      ["Tickets", "1 ticket class · Capacity 25"],
      ["URL", exampleEvent.url],
    ] },
  ]);
  expect(actionCalls()).toEqual([["EVENTBRITE_GET_EVENT", { event_id: exampleEvent.id, expand: "venue,ticket_classes" }]]);
  expect(progress).toEqual([]);
  expect(notifications).toEqual([]);
});

test("get_attendees filters and pages, keeping emails out of the six-row card", async () => {
  save();
  const attendees = Array.from({ length: 7 }, (_, index) => ({
    ...exampleAttendee, id: String(index), checked_in: index < 3,
    profile: index === 1 ? { name: "visitor@example.test", email: "visitor@example.test" } : exampleAttendee.profile,
  }));
  scenario({ actionData: wrappedPage("attendees", attendees, "attendee-next", 24) });
  const { isError, body } = await invoke("get_attendees", undefined, { event_id: exampleEvent.id, status: "not_attending" });
  expect(isError).toBe(false);
  expect(body).toMatchObject({ total: 24, checked_in_on_page: 3, next_continuation: "attendee-next" });
  expect(body.attendees[0]).toEqual({
    name: "Jamie Park", email: "jamie@example.test", ticket_class: "General admission",
    status: "Attending", checked_in: true, order_id: exampleAttendee.order_id,
  });
  const blocks = body._voiceos_glance.blocks;
  expect(blocks).toHaveLength(3);
  expect(blocks[0].trailing).toBe("+1 more");
  expect(blocks[2].rows).toHaveLength(6);
  expect(blocks[2].rows[0]).toEqual({ title: "Jamie Park" });
  expect(JSON.stringify(blocks)).not.toContain("@example.test");
  scenario({ actionData: wrappedPage("attendees", []) });
  expect(await invoke("get_attendees", undefined, {
    event_id: exampleEvent.id, status: "not_attending", continuation: body.next_continuation,
  })).toMatchObject({ isError: false, body: { attendees: [], total: 0, checked_in_on_page: 0, next_continuation: null } });
  expect((await invoke("get_attendees", undefined, { event_id: exampleEvent.id, status: "all" })).isError).toBe(false);
  expect(actionCalls()).toEqual([
    ["EVENTBRITE_LIST_EVENT_ATTENDEES", { event_id: exampleEvent.id, status: "not_attending" }],
    ["EVENTBRITE_LIST_EVENT_ATTENDEES", { event_id: exampleEvent.id, status: "not_attending", continuation: "attendee-next" }],
    ["EVENTBRITE_LIST_EVENT_ATTENDEES", { event_id: exampleEvent.id }],
  ]);
});

test("get_orders defaults to active, passes the cursor, and shows gross totals and buyer names without email", async () => {
  save();
  // The SDK can return the Eventbrite body directly as well as under raw_response.
  const rows = Array.from({ length: 7 }, (_, index) => ({ ...exampleOrder, id: String(index) }));
  scenario({ actionData: wrappedPage("orders", rows, "order-next", 30).raw_response });
  const { isError, body } = await invoke("get_orders", undefined, { event_id: exampleEvent.id });
  expect(isError).toBe(false);
  expect(body).toMatchObject({ total: 30, next_continuation: "order-next" });
  expect(body.orders[0]).toEqual({
    id: "0", buyer_name: "Jamie Park", buyer_email: "jamie@example.test",
    created: exampleOrder.created, gross_total: exampleOrder.costs.gross, status: "placed",
  });
  const blocks = body._voiceos_glance.blocks;
  expect(blocks).toHaveLength(3);
  expect(blocks[0].trailing).toBe("+1 more");
  expect(blocks[1].items).toEqual([{ label: "Total orders", value: "30" }, { label: "Gross on page", value: "USD\u00a0188.93" }]);
  expect(blocks[2].rows).toHaveLength(6);
  expect(JSON.stringify(blocks)).not.toContain("jamie@example.test");
  scenario({ actionData: wrappedPage("orders", []) });
  expect(await invoke("get_orders", undefined, { event_id: exampleEvent.id, continuation: body.next_continuation }))
    .toMatchObject({ isError: false, body: { orders: [], total: 0, next_continuation: null } });
  expect((await invoke("get_orders", undefined, { event_id: exampleEvent.id, status: "all" })).isError).toBe(false);
  expect(actionCalls()).toEqual([
    ["EVENTBRITE_LIST_EVENT_ORDERS", { event_id: exampleEvent.id, status: "active" }],
    ["EVENTBRITE_LIST_EVENT_ORDERS", { event_id: exampleEvent.id, status: "active", continuation: "order-next" }],
    ["EVENTBRITE_LIST_EVENT_ORDERS", { event_id: exampleEvent.id, status: "both" }],
  ]);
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
