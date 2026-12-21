// Portable VoiceOS Webflow MCP server. Generated from source/server.ts and source/catalog.ts. Run npm run build after editing source.

// source/server.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { Composio } from "@composio/core";
import Ajv from "ajv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

// source/catalog.ts
import { z } from "zod";
var id = z.string().min(1);
var label = z.string().min(1);
var object = z.record(z.unknown());
var changeSummary = z.string().min(1).describe("One readable line per changed field in the form Field: value. No JSON or unchanged fields.");
var pagination = { limit: z.number().int().min(1).max(100).optional(), offset: z.number().int().min(0).optional() };
var VERSION = "20260826_00";
var tools = [
  { name: "list_sites", title: "List sites", slug: "WEBFLOW_LIST_WEBFLOW_SITES", description: "Use when the user asks which Webflow sites they can access. Returns names and domain details for review.", schema: {}, write: false, list: "sites" },
  { name: "publish_site", title: "Publish site", slug: "WEBFLOW_PUBLISH_SITE", description: "Use when the user asks to publish a site. First list sites to get its name and destination URLs.", schema: { site_id: id, site_name: label, destination_urls: label, custom_domains: z.array(id).optional(), publish_to_webflow_subdomain: z.boolean().optional() }, write: true },
  { name: "list_collections", title: "List collections", slug: "WEBFLOW_LIST_COLLECTIONS", description: "Use when the user asks to browse CMS collections in a Webflow site.", schema: { site_id: id }, write: false, list: "collections" },
  { name: "get_collection", title: "Get collection", slug: "WEBFLOW_GET_COLLECTION", description: "Use when the user asks for a collection or an item name before editing or deleting it.", schema: { collection_id: id, item_id: id.optional() }, write: false },
  { name: "create_collection_item", title: "Create collection item", slug: "WEBFLOW_CREATE_COLLECTION_ITEM", description: "Create a CMS item. Read its collection name first. Do not add a slug unless the user asks.", schema: { collection_id: id, collection_name: label, item_name: label, field_data: object, is_draft: z.boolean().optional(), change_summary: changeSummary }, write: true },
  { name: "update_collection_item", title: "Update collection item", slug: "WEBFLOW_UPDATE_COLLECTION_ITEM_V2", description: "Use when the user asks to edit a CMS item. Get the item and collection names first.", schema: { collection_id: id, collection_name: label, item_id: id, item_name: label, field_data: object, is_draft: z.boolean().optional(), change_summary: changeSummary }, write: true },
  { name: "delete_collection_item", title: "Delete collection item", slug: "WEBFLOW_DELETE_COLLECTION_ITEM", description: "Use when the user asks to delete a CMS item. Get its item and collection names first.", schema: { collection_id: id, collection_name: label, item_id: id, item_name: label }, write: true },
  { name: "list_pages", title: "List pages", slug: "WEBFLOW_LIST_PAGES", description: "Use when the user asks which pages a Webflow site has or needs a page name for review.", schema: { site_id: id, ...pagination }, write: false, list: "pages" },
  { name: "get_page_content", title: "Get page content", slug: "WEBFLOW_GET_PAGE_DOM", description: "Use when the user asks to read the content or DOM of a Webflow page.", schema: { page_id: id, locale_id: id.optional(), ...pagination }, write: false },
  { name: "update_page_content", title: "Update page content", slug: "WEBFLOW_UPDATE_PAGE_METADATA", description: "Use when the user asks to update page metadata or SEO. List pages to get its current name first.", schema: { page_id: id, page_name: label, locale_id: id.optional(), title: id.optional(), slug: id.optional(), seo: z.object({ title: z.string().optional(), description: z.string().optional() }).optional(), open_graph: z.object({ title: z.string().optional(), description: z.string().optional(), title_copied: z.boolean().optional(), description_copied: z.boolean().optional() }).optional(), change_summary: changeSummary }, write: true }
];
var approved = new Set(tools.map((t) => t.slug));
var accountTools = [
  { name: "connect_account", title: "Connect Webflow", description: "Use when the user asks to link Webflow. Return the Composio OAuth2 authorization link.", write: true, schema: { auth_config_id: id.optional() } },
  { name: "connection_status", title: "Webflow connection status", description: "Use when the user asks whether Webflow is connected or OAuth is pending.", write: false, schema: {} },
  { name: "disconnect_account", title: "Disconnect Webflow", description: "Use when the user asks to unlink Webflow. Does not delete site content.", write: true, schema: {} }
];

// source/account.ts
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
var statePath = join(homedir(), ".voiceos", "webflow-composio", "connection.json");
var accountRequestOptions = () => ({ signal: AbortSignal.timeout(6e4), maxRetries: 0 });
async function loadState(file = statePath) {
  try {
    return JSON.parse(await readFile(file, "utf8")) || {};
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    throw new Error("Saved Webflow connection is unreadable. Reconnect Webflow.");
  }
}
async function saveState(state, file = statePath) {
  await mkdir(dirname(file), { recursive: true, mode: 448 });
  await writeFile(file, JSON.stringify(state), { mode: 384 });
}
function selectedAccount(state) {
  const manual = process.env.WEBFLOW_CONNECTED_ACCOUNT_ID?.trim();
  return manual && manual !== state.disconnectedAccountId ? manual : state.account;
}
function assertWebflow(account, id2, user) {
  if (account?.id !== id2 || account?.toolkit?.slug !== "webflow" || user && account?.user_id !== user) throw new Error("Webflow account ownership could not be verified. Reconnect Webflow.");
  if (account?.auth_config?.auth_scheme !== "OAUTH2" && account?.authScheme !== "OAUTH2") throw new Error("The Webflow connection must use OAuth2.");
}
async function connect(authConfigInput, c, file = statePath) {
  const state = await loadState(file);
  const authConfig = authConfigInput?.trim() || process.env.COMPOSIO_AUTH_CONFIG_ID?.trim() || state.authConfig;
  if (!authConfig) throw new Error("Save your Webflow OAuth auth config ID in VoiceOS Setup, or provide it when connecting.");
  const config = await c.authConfigs.get(authConfig, accountRequestOptions());
  if (config?.toolkit?.slug !== "webflow" || config?.authScheme !== "OAUTH2") throw new Error("Auth config is not Webflow OAuth2.");
  if (!state.user) state.user = `voiceos-webflow-${randomUUID()}`;
  if (state.pending?.url) return state.pending.url;
  const link = await c.connectedAccounts.link(state.user, authConfig, {}, accountRequestOptions());
  if (!link?.id || !link?.redirectUrl || new URL(link.redirectUrl).protocol !== "https:") throw new Error("Composio did not return a secure authorization link.");
  state.pending = { id: link.id, url: link.redirectUrl };
  state.authConfig = authConfig;
  await saveState(state, file);
  return link.redirectUrl;
}
async function check(c, file = statePath) {
  const state = await loadState(file);
  if (state.pending) {
    const raw2 = await c.client.connectedAccounts.retrieve(state.pending.id, accountRequestOptions());
    if (raw2?.status === "ACTIVE") {
      assertWebflow(raw2, state.pending.id, state.user);
      state.account = raw2.id;
      delete state.pending;
      delete state.disconnectedAccountId;
      await saveState(state, file);
      return { status: "connected", message: "Webflow is connected and ready to use." };
    }
    return { status: "pending", message: "Finish Webflow authorization in your browser, then check status again.", authorization_url: state.pending.url };
  }
  const id2 = selectedAccount(state);
  if (!id2) return { status: "disconnected", message: "Webflow is not connected. Ask to connect Webflow." };
  const raw = await c.client.connectedAccounts.retrieve(id2, accountRequestOptions());
  assertWebflow(raw, id2, state.account ? state.user : void 0);
  if (raw.status !== "ACTIVE" || raw.isDisabled) return { status: "expired", message: "Webflow authorization expired or was revoked. Reconnect Webflow." };
  return { status: "connected", message: "Webflow is connected and ready to use." };
}
async function disconnect(c, file = statePath) {
  const state = await loadState(file);
  const id2 = selectedAccount(state);
  if (id2) {
    const raw = await c.client.connectedAccounts.retrieve(id2, accountRequestOptions());
    assertWebflow(raw, id2, state.account ? state.user : void 0);
    const result = await c.connectedAccounts.delete(id2, accountRequestOptions());
    if (result?.success === false) throw new Error("Composio did not disconnect Webflow.");
    state.disconnectedAccountId = id2;
  }
  delete state.account;
  delete state.pending;
  await saveState(state, file);
  return { status: "disconnected", message: "Webflow was disconnected in Composio. Your site content was not deleted." };
}

// source/review.ts
var reviewOnlyFields = /* @__PURE__ */ new Set(["site_name", "destination_urls", "collection_name", "item_name", "page_name", "change_summary"]);
var label2 = (key) => key.split("_").map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" ");
var lines = (name, value) => {
  if (value === void 0) return [];
  if (value && typeof value === "object" && !Array.isArray(value)) return Object.entries(value).flatMap(([key, child]) => lines(name + " " + (name === "SEO" || name === "Open Graph" ? label2(key).toLowerCase() : label2(key)), child));
  const display = Array.isArray(value) ? value.map((item) => String(item)).join(", ") : value === null ? "Empty" : typeof value === "boolean" ? value ? "Yes" : "No" : String(value);
  return [name + ": " + display];
};
function changeSummary2(name, input) {
  const result = [];
  if (name === "create_collection_item" || name === "update_collection_item") {
    const fields = input.field_data;
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error("Provide CMS fields before review. No write was sent.");
    for (const [key, value] of Object.entries(fields)) result.push(...lines(label2(key), value));
    if (input.is_draft !== void 0) result.push(...lines("Draft", input.is_draft));
  }
  if (name === "update_page_content") {
    for (const key of ["title", "slug", "seo", "open_graph"]) {
      const prefix = key === "seo" ? "SEO" : key === "open_graph" ? "Open Graph" : label2(key);
      result.push(...lines(prefix, input[key]));
    }
    if (input.locale_id !== void 0) result.push(...lines("Locale", input.locale_id));
  }
  return result.join("\n");
}
function validateChangeSummary(name, input) {
  const expected = changeSummary2(name, input);
  if (!expected) throw new Error("No changes were provided for review. No write was sent.");
  const normalized = (text) => text.replace(/\r\n/g, "\n").split("\n").map((line) => line.trim().toLowerCase()).filter(Boolean).sort().join("\n");
  if (typeof input.change_summary !== "string" || normalized(input.change_summary) !== normalized(expected)) {
    throw new Error("Review summary must match the requested fields. Use: " + expected + ". No write was sent.");
  }
}
var same = (given, actual, label3) => {
  if (typeof given !== "string" || !given.trim()) throw new Error(`Provide the ${label3} from a fresh Webflow read before requesting this write.`);
  if (given.trim() !== actual) throw new Error(`${label3} no longer matches Webflow. Read the target again before retrying. No write was sent.`);
};
var siteName = (site) => site?.displayName || site?.name;
var collectionName = (collection) => collection?.displayName || collection?.name;
var itemName = (item) => item?.fieldData?.name || item?.name;
var pageName = (page) => page?.title || page?.name;
var unwrapped = (data, field) => data?.[field] || data;
function destinationUrls(site, input) {
  const urls = [];
  if (input.publish_to_webflow_subdomain === true) {
    if (!site?.shortName) throw new Error("Webflow did not return the staging subdomain. No publish was sent.");
    urls.push(`https://${site.shortName}.webflow.io`);
  }
  const domains = Array.isArray(site?.customDomains) ? site.customDomains : [];
  for (const id2 of Array.isArray(input.custom_domains) ? input.custom_domains : []) {
    const domain = domains.find((d) => d.id === id2);
    if (!domain) throw new Error("A custom domain is not attached to this site. No publish was sent.");
    const host = domain.url || domain.name || domain.domain;
    if (typeof host !== "string" || !host) throw new Error("Webflow did not return a custom domain URL. No publish was sent.");
    urls.push(`https://${host.replace(/^https?:\/\//, "").replace(/\/$/, "")}`);
  }
  if (!urls.length) throw new Error("Select staging or a custom domain before publishing.");
  return urls.join(", ");
}
async function validateWriteLabels(name, input, read) {
  if (["create_collection_item", "update_collection_item", "update_page_content"].includes(name)) validateChangeSummary(name, input);
  if (name === "publish_site") {
    const site = unwrapped(await read("WEBFLOW_GET_SITE_INFO", { site_id: input.site_id }), "site");
    if (site?.id !== input.site_id) throw new Error("Webflow returned a different site. No publish was sent.");
    same(input.site_name, siteName(site), "site name");
    same(input.destination_urls, destinationUrls(site, input), "destination URLs");
  }
  if (["create_collection_item", "update_collection_item", "delete_collection_item"].includes(name)) {
    const collection = unwrapped(await read("WEBFLOW_GET_COLLECTION", { collection_id: input.collection_id }), "collection");
    if (collection?.id !== input.collection_id) throw new Error("Webflow returned a different collection. No write was sent.");
    same(input.collection_name, collectionName(collection), "collection name");
    if (name === "create_collection_item") same(input.item_name, input.field_data?.name, "new item name");
    else {
      const item = unwrapped(await read("WEBFLOW_GET_COLLECTION_ITEM", { collection_id: input.collection_id, item_id: input.item_id }), "item");
      if (item?.id !== input.item_id) throw new Error("Webflow returned a different item. No write was sent.");
      same(input.item_name, itemName(item), "item name");
    }
  }
  if (name === "update_page_content") {
    const page = unwrapped(await read("WEBFLOW_GET_PAGE", { page_id: input.page_id, ...input.locale_id ? { locale_id: input.locale_id } : {} }), "page");
    if (page?.id !== input.page_id) throw new Error("Webflow returned a different page. No write was sent.");
    same(input.page_name, pageName(page), "page name");
  }
}

// source/server.ts
var requestOptions = accountRequestOptions;
var client = (providedKey) => {
  const key = providedKey?.trim() || process.env.COMPOSIO_API_KEY?.trim();
  if (!key) throw new Error("Save your Composio project API key in VoiceOS Setup, then reload Webflow.");
  return new Composio({ apiKey: key, baseUrl: "https://backend.composio.dev", disableVersionCheck: true, logLevel: "error" });
};
function unwrap(value, depth = 0) {
  if (depth > 8 || value == null) throw new Error("Malformed Composio response.");
  if (typeof value === "object") {
    if (value.success === false || value.successful === false || value.error || Array.isArray(value.errors) && value.errors.length) {
      const detail = JSON.stringify({ status: value.status, statusCode: value.statusCode, code: value.code, error: value.error, errors: value.errors });
      if (/\b404\b|not.?found/i.test(detail)) throw new Error("Webflow returned 404.");
      if (/Provided IDs are invalid:\s*Collection ID/i.test(detail)) throw new Error("Invalid Webflow collection ID. List collections and choose a valid one.");
      throw new Error("Webflow or Composio reported an error.");
    }
    if (value.data !== void 0 && value.response_data !== void 0 && JSON.stringify(value.data) !== JSON.stringify(value.response_data)) throw new Error("Conflicting Composio response fields.");
    if (value.data !== void 0) return unwrap(value.data, depth + 1);
    if (value.response_data !== void 0) return unwrap(value.response_data, depth + 1);
  }
  return value;
}
function message(e, write, sent, toolName) {
  const raw = String(e?.message || e);
  if (write && sent && /abort|timeout|timed out|ETIMEDOUT/i.test(raw)) return "The request timed out after being sent. Outcome unknown: inspect Webflow before retrying.";
  if (/APIKey_InvalidAPIKey|invalid API key/i.test(raw)) return "Composio rejected the project API key. Update it in VoiceOS Setup and reload.";
  if (/401|expired|revoked|invalid.*token|unauthorized/i.test(raw)) return "Webflow authorization expired or was revoked. Reconnect Webflow in VoiceOS.";
  if (/403|forbidden/i.test(raw)) return "Webflow denied this action. Check the granted Sites, CMS, and Pages scopes.";
  if (toolName === "get_collection" && /\b404\b|not.?found/i.test(raw)) return "No collection with that ID.";
  return raw.replace(/Bearer\s+\S+|(?:api[_-]?key|access_token|refresh_token|client_secret)\s*[:=]\s*\S+/gi, "[redacted]").slice(0, 400);
}
function verifyAccount(account, state) {
  if (!state.account || !state.user || account?.id !== state.account || account?.user_id !== state.user || account?.toolkit?.slug !== "webflow") throw new Error("Webflow account ownership could not be verified. Reconnect in Setup.");
  if (account?.auth_config?.auth_scheme !== "OAUTH2" && account?.authScheme !== "OAUTH2") throw new Error("The Webflow connection must use OAuth2.");
  if (account?.status !== "ACTIVE" || account?.isDisabled) throw new Error("Webflow authorization expired or was revoked. Reconnect in Setup.");
}
function mapArguments(input, schema) {
  if (schema?.type !== "object" || !schema.properties) throw new Error("Versioned Composio input schema is unavailable. No execution attempted.");
  const mapped = {};
  for (const [name, value] of Object.entries(input)) {
    if (value === void 0) continue;
    const camel = name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
    const target = name in schema.properties ? name : camel in schema.properties ? camel : void 0;
    if (!target || target in mapped) throw new Error(`Composio schema does not accept ${name}. No execution attempted.`);
    mapped[target] = name === "open_graph" && typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()), v])) : value;
  }
  const ajv = new Ajv({ strict: false, allErrors: true });
  if (!ajv.validate(schema, mapped)) throw new Error(`Composio rejected input before execution: ${ajv.errorsText(ajv.errors)}`);
  return mapped;
}
function detailWidget(detail, authorizationUrl) {
  const escape = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const url = authorizationUrl && new URL(authorizationUrl);
  if (url && url.protocol !== "https:") throw new Error("Composio returned an insecure authorization URL.");
  const link = url ? `<a id="authorize" href="${escape(url.href)}">Open Webflow sign-in \u2197</a>` : "";
  const html = `<!doctype html><html><meta charset="utf-8"><style>body{margin:0;padding:12px 14px;color:#f5f5f7;font:14px/1.45 system-ui;background:transparent}p{margin:0;overflow-wrap:anywhere}a{display:inline-block;margin-top:12px;padding:8px 12px;border-radius:9px;background:#1677f2;color:white;text-decoration:none;font-weight:600}html[data-theme=light] body{color:#202124}</style><body><p>${escape(detail)}</p>${link}<script>function resize(){if(!document.hidden&&document.documentElement.offsetWidth)parent.postMessage({type:'voiceos:resize',height:Math.ceil(document.documentElement.getBoundingClientRect().height)},'*')}addEventListener('message',e=>{if(e.source===parent&&e.data?.type==='voiceos:init'){document.documentElement.dataset.theme=e.data.theme?.mode||'dark';resize()}});document.getElementById('authorize')?.addEventListener('click',e=>{e.preventDefault();parent.postMessage({type:'voiceos:openUrl',url:${JSON.stringify(url?.href || "")}},'*')});addEventListener('load',resize);new ResizeObserver(resize).observe(document.documentElement)</script></body></html>`;
  const height = Math.min(320, Math.max(url ? 108 : 76, 40 + Math.ceil(detail.length / 38) * 21 + (url ? 54 : 0)));
  return { type: "widget", html, height, label: url ? "Open Webflow sign-in" : "Webflow message" };
}
function card(title, status, data, error) {
  const blocks = [{ type: "header", title: title.slice(0, 60), trailing: status }];
  if (error) blocks.push(detailWidget(error));
  if (Array.isArray(data)) blocks.push({ type: "stats", items: [{ label: "Returned", value: String(data.length) }] });
  else if (data && typeof data === "object") {
    const rows = ["sites", "collections", "pages", "items"].find((k) => Array.isArray(data[k]));
    if (rows) blocks.push({ type: "list", rows: data[rows].slice(0, 6).map((x) => ({ title: String(x.displayName || x.name || x.title || x.id || "Item").slice(0, 60), subtitle: String(x.id || "").slice(0, 80) })) });
  }
  if (blocks.length === 1) blocks.push({ type: "badges", items: [{ text: status === "Completed" ? "Success" : status, tone: status === "Completed" ? "good" : "bad" }] });
  return { blocks };
}
async function execute(tool, input, c = client()) {
  if (!approved.has(tool.slug)) throw new Error("Unapproved Webflow action.");
  if (tool.name === "publish_site" && input.publish_to_webflow_subdomain !== true && (!Array.isArray(input.custom_domains) || input.custom_domains.length === 0)) throw new Error("Select staging or provide custom domain IDs before publishing.");
  if (tool.name === "update_page_content" && !["title", "slug", "seo", "open_graph"].some((k) => input[k] !== void 0)) throw new Error("Provide at least one page metadata field to update.");
  const state = await loadState();
  const accountId = selectedAccount(state);
  if (!accountId) throw new Error("Webflow is not connected. Ask VoiceOS to connect Webflow.");
  let sent = false;
  try {
    const account = await c.client.connectedAccounts.retrieve(accountId, requestOptions());
    state.account = accountId;
    if (typeof account?.user_id === "string" && process.env.WEBFLOW_CONNECTED_ACCOUNT_ID?.trim() === accountId) state.user = account.user_id;
    verifyAccount(account, state);
    const read = async (slug, args2) => unwrap(await c.tools.execute(slug, { userId: state.user, connectedAccountId: accountId, arguments: args2, version: VERSION }, requestOptions()));
    if (tool.write) await validateWriteLabels(tool.name, input, read);
    const raw = await c.tools.getRawComposioToolBySlug(tool.slug, { version: VERSION }, requestOptions());
    const providerInput = Object.fromEntries(Object.entries(input).filter(([key]) => !reviewOnlyFields.has(key) && !(tool.name === "get_collection" && key === "item_id")));
    const args = mapArguments(providerInput, raw.inputParameters);
    sent = true;
    const result = await c.tools.execute(tool.slug, { userId: state.user, connectedAccountId: accountId, arguments: args, version: VERSION }, requestOptions());
    let data = unwrap(result);
    if (tool.name === "get_collection" && input.item_id) data = { ...data, item: await read("WEBFLOW_GET_COLLECTION_ITEM", { collection_id: input.collection_id, item_id: input.item_id }) };
    if ("list" in tool && !Array.isArray(data) && !Array.isArray(data?.[tool.list])) throw new Error("Webflow returned an unrecognized list shape; no items were inferred.");
    return data;
  } catch (e) {
    throw new Error(message(e, tool.write, sent, tool.name));
  }
}
function accountCard(title, status, detail, authorizationUrl) {
  const blocks = [{ type: "header", title, trailing: status }, detailWidget(detail, authorizationUrl)];
  return { blocks };
}
function openAuthorization(url) {
  const target = new URL(url);
  if (target.protocol !== "https:") throw new Error("Composio returned an insecure authorization URL.");
  const command = process.platform === "win32" ? "rundll32.exe" : process.platform === "darwin" ? "/usr/bin/open" : "xdg-open";
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", target.href] : [target.href];
  return new Promise((resolve, reject) => execFile(command, args, { timeout: 8e3, windowsHide: true }, (error) => error ? reject(new Error("Could not open the authorization browser. Use the authorization link in the result or local setup page.")) : resolve()));
}
function createMcpServer(run = execute, open = openAuthorization) {
  const server = new McpServer({ name: "webflow", version: "1.0.8" });
  let accountMutation = false;
  for (const tool of tools) server.registerTool(tool.name, {
    title: tool.title,
    description: tool.description,
    inputSchema: tool.schema,
    annotations: { readOnlyHint: !tool.write, destructiveHint: tool.name === "publish_site" || tool.name === "delete_collection_item", idempotentHint: !tool.write, openWorldHint: true }
  }, async (args, extra) => {
    const token = extra?._meta?.progressToken;
    if (token !== void 0) await extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: 1, message: `Loading ${tool.title}` } }).catch(() => {
    });
    try {
      const data = await run(tool, args);
      const payload = { status: "completed", data, _voiceos_glance: card(tool.title, "Completed", data) };
      return { content: [{ type: "text", text: JSON.stringify(payload) }] };
    } catch (e) {
      const status = /Outcome unknown/.test(e.message) ? "unknown" : "failed";
      const error = message(e, tool.write, false, tool.name);
      const payload = { status, error, _voiceos_glance: card(tool.title, status === "unknown" ? "Unknown" : "Failed", void 0, error) };
      return { isError: true, content: [{ type: "text", text: JSON.stringify(payload) }] };
    }
  });
  for (const tool of accountTools) server.registerTool(tool.name, {
    title: tool.title,
    description: tool.description,
    inputSchema: tool.schema,
    annotations: { readOnlyHint: !tool.write, destructiveHint: tool.name === "disconnect_account", idempotentHint: !tool.write, openWorldHint: true }
  }, async (args, extra) => {
    const token = extra?._meta?.progressToken;
    if (token !== void 0) await extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: 1, message: `Loading ${tool.title}` } }).catch(() => {
    });
    try {
      if (tool.write && accountMutation) throw new Error("Another Webflow account operation is in progress.");
      if (tool.write) accountMutation = true;
      let result;
      try {
        const c = client();
        if (tool.name === "connect_account") {
          const current = await check(c);
          if (current.status === "connected") result = current;
          else {
            const authorization_url = await connect(args.auth_config_id, c);
            try {
              await open(authorization_url);
              result = { status: "pending", message: "Webflow authorization opened in your browser. Finish it, then ask for connection status.", authorization_url };
            } catch {
              result = { status: "pending", message: "Could not open your browser. Use the authorization link below, then ask for connection status.", authorization_url };
            }
          }
        } else if (tool.name === "connection_status") result = await check(c);
        else result = await disconnect(c);
      } finally {
        if (tool.write) accountMutation = false;
      }
      return { content: [{ type: "text", text: JSON.stringify({ ...result, _voiceos_glance: accountCard(tool.title, result.status === "connected" ? "Connected" : result.status === "pending" ? "Pending" : "Disconnected", result.message, result.authorization_url) }) }] };
    } catch (e) {
      const error = message(e, false, false);
      return { isError: true, content: [{ type: "text", text: JSON.stringify({ status: "failed", error, _voiceos_glance: accountCard(tool.title, "Failed", error) }) }] };
    }
  });
  return server;
}
async function setup() {
  const { createServer } = await import("node:http");
  const { execFile: execFile2 } = await import("node:child_process");
  const csrf = randomUUID2();
  const page = `<!doctype html><html><meta charset="utf-8"><title>Connect Webflow</title><style>body{font:16px system-ui;max-width:560px;margin:8vh auto;padding:24px;color:#17203c}input{display:block;width:100%;padding:10px;margin:8px 0 20px}button{padding:12px;margin:6px;cursor:pointer}#status{padding:16px;background:#eef4ff}.ok{border-left:4px solid #168344}.error{border-left:4px solid #b52525}progress{width:100%}</style><h1>Connect Webflow</h1><p>Authorize Webflow through Composio. The project key stays in this page's memory and is never saved here. Also save it in VoiceOS Setup for tool calls.</p><label>Composio project API key<input id="key" type="password" autocomplete="off"></label><label>Webflow OAuth auth config ID<input id="authConfig" type="text" autocomplete="off" placeholder="ac_..."></label><button id="connect">Connect</button><button id="check">Check status</button><button id="disconnect">Disconnect</button><p><a id="authorize" target="_blank" rel="noopener noreferrer" hidden>Continue to Webflow authorization</a></p><progress hidden></progress><p id="status" role="status">Ready</p><script>const csrf='${csrf}'; for(const action of ['connect','check','disconnect']) document.getElementById(action).onclick=async()=>{if(action==='disconnect'&&!confirm('Disconnect Webflow?'))return;const p=document.querySelector('progress'),s=document.getElementById('status');p.hidden=false;s.textContent='Working\xC3\u0192\xC2\xA2\xC3\xA2\xE2\u20AC\u0161\xC2\xAC\xC3\u201A\xC2\xA6';try{const r=await fetch('/'+action,{method:'POST',headers:{'X-CSRF':csrf,'Content-Type':'application/json'},body:JSON.stringify({key:document.getElementById('key').value,authConfig:document.getElementById('authConfig').value})});const data=await r.json();if(!r.ok)throw Error(data.error);s.className='ok';s.textContent=data.status||'Open the Webflow authorization link, then check status.';if(data.url){const a=document.getElementById('authorize');a.href=data.url;a.hidden=false;}}catch(e){s.className='error';s.textContent='Error: '+e.message}finally{p.hidden=true}};</script></html>`;
  const web = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && req.url === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(page);
      return;
    }
    const origin = `http://127.0.0.1:${web.address().port}`;
    if (req.method !== "POST" || req.headers["x-csrf"] !== csrf || req.headers.origin !== origin || !["/connect", "/check", "/disconnect"].includes(req.url || "")) {
      res.writeHead(403);
      res.end(JSON.stringify({ error: "Denied" }));
      return;
    }
    try {
      let body = "";
      for await (const part of req) {
        body += part;
        if (body.length > 4096) throw new Error("Request too large.");
      }
      const input = JSON.parse(body);
      const key = input.key;
      if ((typeof key !== "string" || !key.trim()) && !process.env.COMPOSIO_API_KEY?.trim()) throw new Error("Enter your Composio project API key or set it in .env.");
      const c = client(key);
      const data = req.url === "/connect" ? { url: await connect(input.authConfig, c) } : req.url === "/check" ? await check(c) : await disconnect(c);
      res.end(JSON.stringify(data));
    } catch (e) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: message(e, false, false) }));
    }
  });
  web.listen(0, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${web.address().port}/`;
    console.error(`Webflow setup: ${url}`);
    const command = process.platform === "win32" ? "rundll32.exe" : process.platform === "darwin" ? "/usr/bin/open" : "xdg-open";
    execFile2(command, process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url], { windowsHide: true }, () => {
    });
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--setup")) await setup();
  else await createMcpServer().connect(new StdioServerTransport());
}
export {
  accountCard,
  createMcpServer,
  execute,
  message,
  openAuthorization,
  unwrap
};
