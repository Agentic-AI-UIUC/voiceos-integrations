import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { tools, approved } from "./catalog.ts";
import { createMcpServer, execute } from "./server.ts";

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("./voiceos.integration.json", import.meta.url)), "utf8"));

test("only the ten approved Webflow actions are registered", () => {
  const server: any = createMcpServer();
  const expected = tools.map(tool => tool.name).sort();
  assert.equal(expected.length, 10);
  assert.equal(manifest.id, "com.voiceos.generated.webflow-manager");
  assert.deepEqual(Object.keys(server._registeredTools).sort(), expected);
  assert.deepEqual(manifest.tools.map((tool: any) => tool.name).sort(), expected);
  assert.equal(approved.size, 10);
});

test("MCP tools/list exposes exactly the manifest tools", async () => {
  const server = createMcpServer();
  const sdk = new Client({ name: "webflow-test", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), sdk.connect(clientSide)]);
  try {
    const listed = await sdk.listTools();
    assert.deepEqual(listed.tools.map(tool => tool.name).sort(), manifest.tools.map((tool: any) => tool.name).sort());
    assert.equal(sdk.getServerVersion()?.version, manifest.version);
  } finally { await sdk.close(); await server.close(); }
});

test("every write has a confirmation and no read has one", () => {
  for (const tool of tools) {
    const entry = manifest.tools.find((item: any) => item.name === tool.name);
    assert.equal(Boolean(entry.confirmation), tool.write, tool.name);
    assert.equal(entry.execution, undefined, `${tool.name} must execute in the foreground`);
    assert.match(entry.description, /Use when the user/i);
    assert.ok(entry.description.length <= 100, `${tool.name} description exceeds VoiceOS Actions panel limit`);
    if (tool.write) {
      const roles = entry.confirmation.root.footer[0].items.map((item: any) => item.role);
      assert.deepEqual(roles.sort(), ["cancel", "confirm"]);
    }
  }
});

test("network scope and secret setup stay narrow", () => {
  assert.deepEqual(manifest.permissions.find((item: any) => item.kind === "network").domains, ["backend.composio.dev"]);
  assert.equal(manifest.permissions.some((item: any) => item.kind === "background"), false);
  assert.equal(manifest.preferences.some((item: any) => item.description.includes("ca_Xfrg")), false);
  assert.equal(manifest.preferences.find((item: any) => item.name === "COMPOSIO_API_KEY").type, "password");
});

test("saved Webflow account preference reaches tool execution", async () => {
  const previous = process.env.WEBFLOW_CONNECTED_ACCOUNT_ID;
  process.env.WEBFLOW_CONNECTED_ACCOUNT_ID = "ca_voiceos_test";
  const fake: any = {
    client: { connectedAccounts: { retrieve: async () => ({
      id: "ca_voiceos_test", user_id: "qa_user", toolkit: { slug: "webflow" },
      auth_config: { auth_scheme: "OAUTH2" }, status: "ACTIVE"
    }) } },
    tools: {
      getRawComposioToolBySlug: async () => ({ inputParameters: { type: "object", properties: {} } }),
      execute: async (_slug: string, args: any) => {
        assert.equal(args.connectedAccountId, "ca_voiceos_test");
        assert.equal(args.userId, "qa_user");
        return { data: { sites: [] } };
      }
    }
  };
  try {
    assert.deepEqual(await execute(tools.find(tool => tool.name === "list_sites")!, {}, fake), { sites: [] });
  } finally {
    if (previous === undefined) delete process.env.WEBFLOW_CONNECTED_ACCOUNT_ID;
    else process.env.WEBFLOW_CONNECTED_ACCOUNT_ID = previous;
  }
});