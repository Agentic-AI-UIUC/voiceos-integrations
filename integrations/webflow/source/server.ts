import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Composio } from "@composio/core";
import Ajv from "ajv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { VERSION, approved, tools } from "./catalog.ts";

type State = { user?: string; account?: string; pending?: { id: string; url: string }; authConfig?: string };
const statePath = join(homedir(), ".voiceos", "webflow-composio", "connection.json");
const requestOptions = () => ({ signal: AbortSignal.timeout(60000), maxRetries: 0 });
const client = (providedKey?: string) => {
  const key = providedKey?.trim() || process.env.COMPOSIO_API_KEY?.trim();
  if (!key) throw new Error("Save your Composio project API key in VoiceOS Setup, then reload Webflow.");
  return new Composio({ apiKey: key, baseUrl: "https://backend.composio.dev", disableVersionCheck: true, logLevel: "error" });
};
async function loadState(): Promise<State> {
  try { return JSON.parse(await readFile(statePath, "utf8")); }
  catch (e: any) { if (e?.code === "ENOENT") return {}; throw new Error("Saved Webflow connection is unreadable. Reconnect in Setup."); }
}
async function saveState(state: State) {
  await mkdir(dirname(statePath), { recursive: true, mode: 0o700 });
  await writeFile(statePath, JSON.stringify(state), { mode: 0o600 });
}
function unwrap(value: any, depth = 0): any {
  if (depth > 8 || value == null) throw new Error("Malformed Composio response.");
  if (typeof value === "object") {
    if (value.success === false || value.successful === false || value.error || (Array.isArray(value.errors) && value.errors.length)) throw new Error("Webflow or Composio reported an error.");
    if (value.data !== undefined && value.response_data !== undefined && JSON.stringify(value.data) !== JSON.stringify(value.response_data)) throw new Error("Conflicting Composio response fields.");
    if (value.data !== undefined) return unwrap(value.data, depth + 1);
    if (value.response_data !== undefined) return unwrap(value.response_data, depth + 1);
  }
  return value;
}
function message(e: unknown, write: boolean, sent: boolean) {
  const raw = String((e as any)?.message || e);
  if (write && sent && /abort|timeout|timed out|ETIMEDOUT/i.test(raw)) return "The request timed out after being sent. Outcome unknown: inspect Webflow before retrying.";
  if (/401|expired|revoked|invalid.*token|unauthorized/i.test(raw)) return "Webflow authorization expired or was revoked. Reconnect Webflow in Setup.";
  if (/403|forbidden/i.test(raw)) return "Webflow denied this action. Check the granted Sites, CMS, and Pages scopes.";
  return raw.replace(/Bearer\s+\S+|(?:api[_-]?key|access_token|refresh_token|client_secret)\s*[:=]\s*\S+/gi, "[redacted]").slice(0, 400);
}
function verifyAccount(account: any, state: State) {
  if (!state.account || !state.user || account?.id !== state.account || account?.user_id !== state.user || account?.toolkit?.slug !== "webflow") throw new Error("Webflow account ownership could not be verified. Reconnect in Setup.");
  if (account?.auth_config?.auth_scheme !== "OAUTH2" && account?.authScheme !== "OAUTH2") throw new Error("The Webflow connection must use OAuth2.");
  if (account?.status !== "ACTIVE" || account?.isDisabled) throw new Error("Webflow authorization expired or was revoked. Reconnect in Setup.");
}
function mapArguments(input: Record<string, unknown>, schema: any) {
  if (schema?.type !== "object" || !schema.properties) throw new Error("Versioned Composio input schema is unavailable. No execution attempted.");
  const mapped: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(input)) {
    if (value === undefined) continue;
    const camel = name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
    const target = name in schema.properties ? name : camel in schema.properties ? camel : undefined;
    if (!target || target in mapped) throw new Error(`Composio schema does not accept ${name}. No execution attempted.`);
    mapped[target] = name === "open_graph" && typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()), v])) : value;
  }
  const ajv = new Ajv({ strict: false, allErrors: true });
  if (!ajv.validate(schema, mapped)) throw new Error(`Composio rejected input before execution: ${ajv.errorsText(ajv.errors)}`);
  return mapped;
}
function card(title: string, status: "Completed" | "Failed" | "Unknown", data?: any) {
  const blocks: any[] = [{ type: "header", title: title.slice(0, 60), trailing: status }];
  if (Array.isArray(data)) blocks.push({ type: "stats", items: [{ label: "Returned", value: String(data.length) }] });
  else if (data && typeof data === "object") {
    const rows = ["sites", "collections", "pages", "items"].find(k => Array.isArray(data[k]));
    if (rows) blocks.push({ type: "list", rows: data[rows].slice(0, 6).map((x: any) => ({ title: String(x.displayName || x.name || x.title || x.id || "Item").slice(0, 60), subtitle: String(x.id || "").slice(0, 80) })) });
  }
  if (blocks.length === 1) blocks.push({ type: "badges", items: [{ text: status === "Completed" ? "Success" : status, tone: status === "Completed" ? "good" : "bad" }] });
  return { blocks };
}
export async function execute(tool: (typeof tools)[number], input: Record<string, unknown>, c = client()) {
  if (!approved.has(tool.slug)) throw new Error("Unapproved Webflow action.");
  if (tool.name === "publish_site" && input.publish_to_webflow_subdomain !== true && (!Array.isArray(input.custom_domains) || input.custom_domains.length === 0)) throw new Error("Select staging or provide custom domain IDs before publishing.");
  if (tool.name === "update_page_content" && !["title", "slug", "seo", "open_graph"].some(k => input[k] !== undefined)) throw new Error("Provide at least one page metadata field to update.");
  const state = await loadState();
  const manual = process.env.WEBFLOW_CONNECTED_ACCOUNT_ID?.trim();
  if (manual) state.account = manual;
  if (!state.account) throw new Error("Webflow is not connected. Run npm run setup or save a connected account ID in VoiceOS Setup.");
  let sent = false;
  try {
    const account = await c.client.connectedAccounts.retrieve(state.account, requestOptions());
    if (manual === state.account && typeof account?.user_id === "string") state.user = account.user_id;
    verifyAccount(account, state);
    const raw = await c.tools.getRawComposioToolBySlug(tool.slug, { version: VERSION }, requestOptions());
    const args = mapArguments(input, raw.inputParameters);
    sent = true;
    const result = await c.tools.execute(tool.slug, { userId: state.user, connectedAccountId: state.account, arguments: args, version: VERSION }, requestOptions());
    const data = unwrap(result);
    if ("list" in tool && !Array.isArray(data) && !Array.isArray(data?.[tool.list])) throw new Error("Webflow returned an unrecognized list shape; no items were inferred.");
    return data;
  } catch (e) { throw new Error(message(e, tool.write, sent)); }
}
export function createMcpServer(run = execute) {
  const server = new McpServer({ name: "webflow", version: "1.0.2" });
  for (const tool of tools) server.registerTool(tool.name, {
    title: tool.title, description: `${tool.description} Via Composio OAuth2.`, inputSchema: tool.schema,
    annotations: { readOnlyHint: !tool.write, destructiveHint: tool.name === "publish_site" || tool.name === "delete_collection_item", idempotentHint: !tool.write, openWorldHint: true }
  }, async (args: any, extra: any) => {
    const token = extra?._meta?.progressToken;
    if (token !== undefined) await extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: 1, message: `Loading ${tool.title}` } }).catch(() => {});
    try {
      const data = await run(tool, args);
      const payload = { status: "completed", data, _voiceos_glance: card(tool.title, "Completed", data) };
      return { content: [{ type: "text", text: JSON.stringify(payload) }] };
    } catch (e: any) {
      const status = /Outcome unknown/.test(e.message) ? "unknown" : "failed";
      const payload = { status, error: e.message, _voiceos_glance: card(tool.title, status === "unknown" ? "Unknown" : "Failed") };
      return { isError: true, content: [{ type: "text", text: JSON.stringify(payload) }] };
    }
  });
  return server;
}
async function connect(authConfigInput: string, c = client()) {
  const state = await loadState();
  const authConfig = authConfigInput?.trim() || process.env.COMPOSIO_AUTH_CONFIG_ID?.trim();
  if (!authConfig) throw new Error("Enter a Webflow OAuth auth config ID from your Composio project.");
  const config = await c.authConfigs.get(authConfig, requestOptions());
  if (config?.toolkit?.slug !== "webflow" || config?.authScheme !== "OAUTH2") throw new Error("Auth config is not Webflow OAuth2.");
  if (!state.user) state.user = `voiceos-webflow-${randomUUID()}`;
  const link = await c.connectedAccounts.link(state.user, authConfig, {}, requestOptions());
  if (!link?.id || !link?.redirectUrl || new URL(link.redirectUrl).protocol !== "https:") throw new Error("Composio did not return a secure authorization link.");
  state.pending = { id: link.id, url: link.redirectUrl };
  state.authConfig = authConfig;
  await saveState(state);
  return link.redirectUrl as string;
}
async function check(c = client()) {
  const state = await loadState();
  if (!state.pending) {
    const accountId = process.env.WEBFLOW_CONNECTED_ACCOUNT_ID?.trim() || state.account;
    if (!accountId) return { status: "disconnected" };
    const account = await c.client.connectedAccounts.retrieve(accountId, requestOptions());
    if (account?.toolkit?.slug !== "webflow" || account?.auth_config?.auth_scheme !== "OAUTH2" || account?.status !== "ACTIVE") throw new Error("Webflow authorization expired or was revoked. Reconnect Webflow in Setup.");
    return { status: "connected" };
  }
  const raw = await c.client.connectedAccounts.retrieve(state.pending.id, requestOptions());
  if (raw?.status === "ACTIVE" && raw?.toolkit?.slug === "webflow" && raw?.user_id === state.user) {
    state.account = raw.id; delete state.pending; await saveState(state);
    return { status: "connected" };
  }
  return { status: "pending" };
}
async function disconnect(c = client()) {
  const state = await loadState();
  const accountId = process.env.WEBFLOW_CONNECTED_ACCOUNT_ID?.trim() || state.account;
  if (accountId) {
    const raw = await c.client.connectedAccounts.retrieve(accountId, requestOptions());
    state.account = accountId;
    state.user = raw?.user_id;
    verifyAccount(raw, state);
    const result = await c.connectedAccounts.delete(accountId, requestOptions());
    if (result?.success === false) throw new Error("Composio did not disconnect Webflow.");
  }
  delete state.account; delete state.pending; await saveState(state);
  return { status: process.env.WEBFLOW_CONNECTED_ACCOUNT_ID?.trim() ? "Disconnected in Composio. Remove the connected account ID from VoiceOS Setup before reconnecting." : "disconnected" };
}
async function setup() {
  const { createServer } = await import("node:http");
  const { execFile } = await import("node:child_process");
  const csrf = randomUUID();
  const page = `<!doctype html><html><meta charset="utf-8"><title>Connect Webflow</title><style>body{font:16px system-ui;max-width:560px;margin:8vh auto;padding:24px;color:#17203c}input{display:block;width:100%;padding:10px;margin:8px 0 20px}button{padding:12px;margin:6px;cursor:pointer}#status{padding:16px;background:#eef4ff}.ok{border-left:4px solid #168344}.error{border-left:4px solid #b52525}progress{width:100%}</style><h1>Connect Webflow</h1><p>Authorize Webflow through Composio. The project key stays in this page's memory and is never saved here. Also save it in VoiceOS Setup for tool calls.</p><label>Composio project API key<input id="key" type="password" autocomplete="off"></label><label>Webflow OAuth auth config ID<input id="authConfig" type="text" autocomplete="off" placeholder="ac_..."></label><button id="connect">Connect</button><button id="check">Check status</button><button id="disconnect">Disconnect</button><p><a id="authorize" target="_blank" rel="noopener noreferrer" hidden>Continue to Webflow authorization</a></p><progress hidden></progress><p id="status" role="status">Ready</p><script>const csrf='${csrf}'; for(const action of ['connect','check','disconnect']) document.getElementById(action).onclick=async()=>{if(action==='disconnect'&&!confirm('Disconnect Webflow?'))return;const p=document.querySelector('progress'),s=document.getElementById('status');p.hidden=false;s.textContent='Working…';try{const r=await fetch('/'+action,{method:'POST',headers:{'X-CSRF':csrf,'Content-Type':'application/json'},body:JSON.stringify({key:document.getElementById('key').value,authConfig:document.getElementById('authConfig').value})});const data=await r.json();if(!r.ok)throw Error(data.error);s.className='ok';s.textContent=data.status||'Open the Webflow authorization link, then check status.';if(data.url){const a=document.getElementById('authorize');a.href=data.url;a.hidden=false;}}catch(e){s.className='error';s.textContent='Error: '+e.message}finally{p.hidden=true}};</script></html>`;
  const web = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && req.url === "/") { res.setHeader("Content-Type", "text/html; charset=utf-8"); res.end(page); return; }
    const origin = `http://127.0.0.1:${(web.address() as any).port}`;
    if (req.method !== "POST" || req.headers["x-csrf"] !== csrf || req.headers.origin !== origin || !["/connect", "/check", "/disconnect"].includes(req.url || "")) { res.writeHead(403); res.end(JSON.stringify({ error: "Denied" })); return; }
    try {
      let body = "";
      for await (const part of req) { body += part; if (body.length > 4096) throw new Error("Request too large."); }
      const input = JSON.parse(body);
      const key = input.key;
      if ((typeof key !== "string" || !key.trim()) && !process.env.COMPOSIO_API_KEY?.trim()) throw new Error("Enter your Composio project API key or set it in .env.");
      const c = client(key);
      const data = req.url === "/connect" ? { url: await connect(input.authConfig, c) } : req.url === "/check" ? await check(c) : await disconnect(c);
      res.end(JSON.stringify(data));
    }
    catch (e) { res.writeHead(400); res.end(JSON.stringify({ error: message(e, false, false) })); }
  });
  web.listen(0, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${(web.address() as any).port}/`;
    console.error(`Webflow setup: ${url}`);
    const command = process.platform === "win32" ? "rundll32.exe" : process.platform === "darwin" ? "/usr/bin/open" : "xdg-open";
    execFile(command, process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url], { windowsHide: true }, () => {});
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--setup")) await setup();
  else await createMcpServer().connect(new StdioServerTransport());
}
