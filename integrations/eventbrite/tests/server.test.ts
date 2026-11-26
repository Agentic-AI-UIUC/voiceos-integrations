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
const names = ["connect_account", "connection_status", "disconnect_account"];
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
async function invoke(name: string, onprogress?: (value: { progress: number }) => void) {
  const result = await client.callTool({ name, arguments: {} }, undefined, { onprogress });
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

test("manifest and server expose exactly the account tools with matching inputs and confirmations", async () => {
  const { tools } = await client.listTools();
  expect(tools.map(tool => tool.name).sort()).toEqual(names);
  expect(manifest.tools.map(tool => tool.name).sort()).toEqual(names);
  for (const tool of manifest.tools) {
    const registered = tools.find(actual => actual.name === tool.name)!;
    expect(registered.description).toBe(tool.description);
    expect(registered.inputSchema).toMatchObject(tool.inputSchema);
    expect(tool.uiCallable).toBe(true);
    const readOnly = tool.name === "connection_status";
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
