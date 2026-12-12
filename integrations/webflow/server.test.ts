import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { tools, approved, accountTools } from "./catalog.ts";
import { createMcpServer, execute, message } from "./server.ts";
import { connect, check, disconnect, loadState, selectedAccount } from "./source/account.ts";
import { destinationUrls, validateWriteLabels } from "./source/review.ts";

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("./voiceos.integration.json", import.meta.url)), "utf8"));
const providerNames = tools.map(tool => tool.name).sort();
const accountNames = accountTools.map(tool => tool.name).sort();

test("ten approved provider actions and three separate account actions are registered", () => {
  const server: any = createMcpServer();
  assert.equal(providerNames.length, 10);
  assert.equal(approved.size, 10);
  assert.deepEqual(accountNames, ["connect_account", "connection_status", "disconnect_account"]);
  assert.equal(manifest.id, "com.voiceos.generated.webflow-manager");
  assert.deepEqual(Object.keys(server._registeredTools).sort(), [...providerNames, ...accountNames].sort());
  assert.deepEqual(manifest.tools.map((tool: any) => tool.name).sort(), [...providerNames, ...accountNames].sort());
});

test("MCP tools/list matches the manifest, including version and inputs", async () => {
  const server = createMcpServer();
  const sdk = new Client({ name: "webflow-test", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), sdk.connect(clientSide)]);
  try {
    const listed = await sdk.listTools();
    assert.deepEqual(listed.tools.map(tool => tool.name).sort(), manifest.tools.map((tool: any) => tool.name).sort());
    assert.equal(sdk.getServerVersion()?.version, manifest.version);
    for (const tool of listed.tools) {
      const entry = manifest.tools.find((item: any) => item.name === tool.name);
      assert.deepEqual(Object.keys(tool.inputSchema.properties || {}).sort(), Object.keys(entry.inputSchema.properties || {}).sort(), tool.name);
    }
  } finally { await sdk.close(); await server.close(); }
});

for (const tool of tools.filter(tool => tool.write)) test(`${tool.name} has read-only named targets and a native Cancel`, () => {
  const entry = manifest.tools.find((item: any) => item.name === tool.name);
  assert.equal(entry.execution, undefined);
  const roles = entry.confirmation.root.footer[0].items.map((item: any) => item.role);
  assert.deepEqual(roles, ["cancel", "confirm"]);
  const children = entry.confirmation.root.children.flatMap((item: any) => item.children || []);
  assert.equal(children.some((item: any) => item.type === "textField" || item.type === "widget"), false);
  const text = children.map((item: any) => item.text || "").join(" ");
  assert.match(text, /{{(?:site_name|collection_name|page_name)}}/);
  if (tool.name === "publish_site") assert.match(text, /{{destination_urls}}/);
  if (["create_collection_item", "update_collection_item", "delete_collection_item"].includes(tool.name)) assert.match(text, /{{item_name}}/);
});

test("connect and disconnect have Cancel, status is read-only", () => {
  for (const name of ["connect_account", "disconnect_account"]) {
    const entry = manifest.tools.find((item: any) => item.name === name);
    assert.deepEqual(entry.confirmation.root.footer[0].items.map((item: any) => item.role), ["cancel", "confirm"]);
  }
  assert.equal(manifest.tools.find((item: any) => item.name === "connection_status").confirmation, undefined);
});

test("network, secret setup, and descriptions remain narrow", () => {
  assert.deepEqual(manifest.permissions.find((item: any) => item.kind === "network").domains, ["backend.composio.dev"]);
  assert.equal(manifest.permissions.some((item: any) => item.kind === "background"), false);
  assert.equal(manifest.preferences.some((item: any) => item.description.includes("ca_Xfrg")), false);
  assert.equal(manifest.preferences.find((item: any) => item.name === "COMPOSIO_API_KEY").type, "password");
  for (const entry of manifest.tools) assert.ok(entry.description.length <= 100, entry.name);
});

test("saved Webflow account preference reaches read execution", async () => {
  const previous = process.env.WEBFLOW_CONNECTED_ACCOUNT_ID;
  process.env.WEBFLOW_CONNECTED_ACCOUNT_ID = "ca_voiceos_test";
  const fake: any = {
    client: { connectedAccounts: { retrieve: async () => ({ id: "ca_voiceos_test", user_id: "qa_user", toolkit: { slug: "webflow" }, auth_config: { auth_scheme: "OAUTH2" }, status: "ACTIVE" }) } },
    tools: { getRawComposioToolBySlug: async () => ({ inputParameters: { type: "object", properties: {} } }), execute: async (_slug: string, args: any) => { assert.equal(args.connectedAccountId, "ca_voiceos_test"); assert.equal(args.userId, "qa_user"); return { data: { sites: [] } }; } }
  };
  try { assert.deepEqual(await execute(tools.find(tool => tool.name === "list_sites")!, {}, fake), { sites: [] }); }
  finally { if (previous === undefined) delete process.env.WEBFLOW_CONNECTED_ACCOUNT_ID; else process.env.WEBFLOW_CONNECTED_ACCOUNT_ID = previous; }
});

test("all five write labels are checked against Composio reads", async () => {
  const site = { id: "s1", displayName: "QA site", shortName: "qa-site", customDomains: [] };
  const collection = { id: "c1", displayName: "QA items" };
  const item = { id: "i1", fieldData: { name: "Example" } };
  const page = { id: "p1", title: "Home" };
  const read = async (slug: string) => ({ WEBFLOW_GET_SITE_INFO: site, WEBFLOW_GET_COLLECTION: collection, WEBFLOW_GET_COLLECTION_ITEM: item, WEBFLOW_GET_PAGE: page } as any)[slug];
  const cases: [string, Record<string, unknown>][] = [
    ["publish_site", { site_id: "s1", site_name: "QA site", publish_to_webflow_subdomain: true, destination_urls: "https://qa-site.webflow.io" }],
    ["create_collection_item", { collection_id: "c1", collection_name: "QA items", item_name: "New", field_data: { name: "New" } }],
    ["update_collection_item", { collection_id: "c1", collection_name: "QA items", item_id: "i1", item_name: "Example" }],
    ["delete_collection_item", { collection_id: "c1", collection_name: "QA items", item_id: "i1", item_name: "Example" }],
    ["update_page_content", { page_id: "p1", page_name: "Home", title: "New title" }]
  ];
  for (const [name, input] of cases) {
    await validateWriteLabels(name, input, read);
    const label = name === "publish_site" ? "site_name" : name === "update_page_content" ? "page_name" : "collection_name";
    await assert.rejects(validateWriteLabels(name, { ...input, [label]: "Wrong target" }, read), /no write was sent/i, name);
  }
  assert.equal(destinationUrls(site, { publish_to_webflow_subdomain: true }), "https://qa-site.webflow.io");
});

test("in-app OAuth connect, pending status, completion, and disconnect suppress manual fallback", async () => {
  const folder = await mkdtemp(join(tmpdir(), "webflow-account-test-"));
  const file = join(folder, "connection.json");
  const previous = process.env.WEBFLOW_CONNECTED_ACCOUNT_ID;
  delete process.env.WEBFLOW_CONNECTED_ACCOUNT_ID;
  let status = "INITIATED";
  let accountId = "ca_test";
  const fake: any = {
    authConfigs: { get: async () => ({ toolkit: { slug: "webflow" }, authScheme: "OAUTH2" }) },
    connectedAccounts: { link: async () => ({ id: accountId, redirectUrl: "https://connect.composio.dev/authorize/test" }), delete: async () => ({ success: true }) },
    client: { connectedAccounts: { retrieve: async (id: string) => ({ id, user_id: (await loadState(file)).user, toolkit: { slug: "webflow" }, auth_config: { auth_scheme: "OAUTH2" }, status }) } }
  };
  try {
    const url = await connect("ac_test", fake, file);
    assert.match(url, /^https:/);
    assert.equal((await check(fake, file)).status, "pending");
    status = "ACTIVE";
    assert.equal((await check(fake, file)).status, "connected");
    process.env.WEBFLOW_CONNECTED_ACCOUNT_ID = accountId;
    assert.equal((await disconnect(fake, file)).status, "disconnected");
    const state = await loadState(file);
    assert.equal(state.disconnectedAccountId, accountId);
    assert.equal(selectedAccount(state), undefined);
  } finally { if (previous === undefined) delete process.env.WEBFLOW_CONNECTED_ACCOUNT_ID; else process.env.WEBFLOW_CONNECTED_ACCOUNT_ID = previous; await rm(folder, { recursive: true, force: true }); }
});

test("expired OAuth, invalid project key, and timed-out writes have distinct messages", () => {
  assert.match(message(new Error("401 unauthorized"), false, false), /authorization expired or was revoked/i);
  assert.match(message(new Error("APIKey_InvalidAPIKey"), false, false), /project API key/i);
  assert.match(message(new Error("ETIMEDOUT"), true, true), /Outcome unknown/i);
});
