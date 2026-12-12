import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const targetArg = process.argv[2];
if (!targetArg) throw new Error("Usage: node scripts/verify-installed.mjs <installed Webflow folder>");
const target = resolve(targetArg);
const readJson = async (...parts) => JSON.parse(await readFile(join(target, ...parts), "utf8"));
const manifest = await readJson("voiceos.integration.json");
const pkg = await readJson("package.json");
const sourcePkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(pkg.version, sourcePkg.version, "installed version differs from reviewed source");
assert.equal(manifest.version, pkg.version);
assert.equal(pkg.dependencies["@composio/core"], "0.28.0");
assert.equal(pkg.dependencies.ajv, "8.17.1");
for (const name of ["@composio/core", "ajv"]) {
  const installed = await readJson("node_modules", name, "package.json");
  assert.equal(installed.version, pkg.dependencies[name], `${name} differs from package pin`);
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => !key.startsWith("COMPOSIO_") && !key.startsWith("WEBFLOW_") && typeof value === "string"));
const transport = new StdioClientTransport({ command: process.execPath, args: [join(target, "server.ts")], env, cwd: target, stderr: "pipe" });
let stderr = "";
transport.stderr?.on("data", chunk => { stderr += String(chunk).slice(0, 2000); });
const client = new Client({ name: "webflow-installed-qa", version: "1" });
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  const names = tools.map(tool => tool.name).sort();
  const manifestNames = manifest.tools.map(tool => tool.name).sort();
  const approvedProvider = ["list_sites", "publish_site", "list_collections", "get_collection", "create_collection_item", "update_collection_item", "delete_collection_item", "list_pages", "get_page_content", "update_page_content"].sort();
  const accountActions = ["connect_account", "connection_status", "disconnect_account"].sort();
  assert.equal(names.length, 13);
  assert.deepEqual(names, [...approvedProvider, ...accountActions].sort());
  assert.deepEqual(names, manifestNames);
  assert.equal(client.getServerVersion()?.version, pkg.version);
  const result = await client.callTool({ name: "list_sites", arguments: {} });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Composio project API key/);
  console.log(`${target}: version ${pkg.version}, ten approved provider tools plus three account actions, pinned Composio and ajv, and missing-key handling verified`);
} catch (error) {
  throw new Error(`${error.message}\nServer stderr: ${stderr}`, { cause: error });
} finally {
  await client.close();
}