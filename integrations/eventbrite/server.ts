import { Composio } from "@composio/core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const server = new McpServer({ name: "composio-eventbrite", version: "1.0.0" });
const toolkit = "eventbrite";
const allowedActions = new Set([
  "EVENTBRITE_LIST_ORGANIZATION_EVENTS",
  "EVENTBRITE_GET_EVENT",
  "EVENTBRITE_LIST_EVENT_ATTENDEES",
  "EVENTBRITE_LIST_EVENT_ORDERS",
  "EVENTBRITE_CREATE_EVENT",
  "EVENTBRITE_UPDATE_EVENT",
  "EVENTBRITE_CREATE_TICKET_CLASS",
  "EVENTBRITE_PUBLISH_EVENT",
  "EVENTBRITE_CANCEL_EVENT",
  "EVENTBRITE_LIST_USER_ORGANIZATIONS",
]);
// All allowed Eventbrite tools share this Composio version (checked 2026-11-26).
const eventbriteVersion = "20261101_00";
const reconnectMessage = "Eventbrite connection expired. Say 'connect me to Eventbrite' to reconnect.";
const pendingStatuses = ["INITIATED", "INITIALIZING", "PENDING"];
const stateDirectory = join(homedir(), ".voiceos");
const stateFile = join(stateDirectory, "eventbrite-composio-user.json");
const stateSchema = z.object({
  userId: z.string().startsWith("voiceos-eventbrite-"),
  accountId: z.string().min(1).optional(),
  pending: z.object({ id: z.string().min(1) }).optional(),
  rejectedAccountId: z.string().min(1).optional(),
}).strict();
type State = z.infer<typeof stateSchema>;
type Account = Awaited<ReturnType<Composio["connectedAccounts"]["get"]>>;
type AccountResult = { connected: boolean; status: string; message: string };
type GlanceBlock = { type: string; [key: string]: unknown };
type ToolOutput = {
  data: Record<string, unknown> & { message: string };
  blocks: GlanceBlock[];
};
type ProgressContext = RequestHandlerExtra<ServerRequest, ServerNotification>;

let client: Composio | undefined;
let changingAccount = false;
let watcher: AbortController | undefined;

function api() {
  const apiKey = process.env.COMPOSIO_API_KEY?.trim();
  if (!apiKey) throw new Error("Add your Composio API key in Eventbrite settings first.");
  return client ??= new Composio({
    apiKey, baseURL: "https://backend.composio.dev", allowTracking: false, disableVersionCheck: true,
  });
}

function hasErrorCode(error: unknown, code: string) {
  return (error as NodeJS.ErrnoException)?.code === code;
}

async function readState(): Promise<State | undefined> {
  let contents: string;
  try { contents = await readFile(stateFile, "utf8"); }
  catch (error) {
    if (hasErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
  try { return stateSchema.parse(JSON.parse(contents)); }
  catch { throw new Error("Invalid local Eventbrite connection state. Restore or reset eventbrite-composio-user.json before reconnecting."); }
}

async function saveState(state: State, initialize = false) {
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  const temporary = `${stateFile}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    if (initialize) await link(temporary, stateFile);
    else await rename(temporary, stateFile);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function initializeState(): Promise<State> {
  const state = { userId: `voiceos-eventbrite-${randomUUID()}` };
  try { await saveState(state, true); }
  catch (error) {
    if (hasErrorCode(error, "EEXIST")) return await readState() ?? await initializeState();
    throw error;
  }
  return state;
}

function selectedId(state?: State) {
  return state?.pending?.id ?? state?.accountId;
}

function isActive(account: Account | undefined, state: State): account is Account & { status: "ACTIVE" } {
  return account?.status === "ACTIVE" && !account.isDisabled && account.id !== state.rejectedAccountId;
}

function httpStatus(error: unknown) {
  const value = error as { status?: number; cause?: { status?: number } };
  return value?.status ?? value?.cause?.status;
}

async function getAccount(id: string, signal = AbortSignal.timeout(8000)) {
  try {
    const account = await api().connectedAccounts.get(id, { signal, maxRetries: 0 });
    if (account.toolkit.slug !== toolkit) throw new Error("Saved connection belongs to another integration.");
    return account;
  } catch (error) {
    if (httpStatus(error) === 404) return undefined;
    throw error;
  }
}

function actionError(error: unknown, signal: AbortSignal) {
  const message = error instanceof Error ? error.message : "Composio request failed.";
  const status = httpStatus(error);
  if (signal.aborted || status === 504 || /\b(?:timed out|timeout)\b/i.test(message)) {
    return new Error("Eventbrite took too long to respond. Check Eventbrite before retrying a change.");
  }
  if (status === 401 || /\b(?:401|unauthori[sz]ed)\b/i.test(message) ||
      /\b(?:expired|revoked|inactive|disabled)\b/i.test(message) &&
      (/\b(?:token|oauth|authorization|connection|credentials?)\b/i.test(message) ||
        /^(?:expired|revoked|inactive|disabled)$/i.test(message))) {
    return new Error(reconnectMessage);
  }
  return new Error(message);
}

export async function executeAction(slug: string, args: Record<string, unknown>) {
  if (!allowedActions.has(slug)) throw new Error("This Eventbrite action is not approved.");
  if (changingAccount) throw new Error("An Eventbrite account change is running. Try again when it finishes.");
  const state = await readState();
  const id = selectedId(state);
  if (!state || !id) throw new Error("Eventbrite is disconnected. Say 'connect me to Eventbrite' to connect.");
  const signal = AbortSignal.timeout(20000);
  let account;
  try { account = await getAccount(id, signal); }
  catch (error) { throw actionError(error, signal); }
  if (!isActive(account, state)) {
    if (account && !account.isDisabled && pendingStatuses.includes(account.status)) {
      throw new Error("Finish authorizing Eventbrite in your browser, then refresh your connection status.");
    }
    throw new Error(reconnectMessage);
  }
  const current = await readState();
  if (changingAccount || selectedId(current) !== id) {
    throw new Error("The Eventbrite connection changed. Check its status before trying again.");
  }
  if (current?.rejectedAccountId === id) throw new Error(reconnectMessage);
  try {
    const response = await api().tools.execute(slug, {
      userId: state.userId, connectedAccountId: id, arguments: args, version: eventbriteVersion,
    }, { signal });
    const data = response.data as { raw_response?: unknown } | null;
    const provider = (data?.raw_response ?? data) as { status_code?: number; error_description?: string } | null;
    if (provider?.status_code === 401) throw new Error(reconnectMessage);
    if (!response.successful || response.error || provider?.error_description) {
      throw new Error(provider?.error_description || response.error || "Composio could not complete the Eventbrite action.");
    }
    return response.data;
  } catch (error) {
    const failure = actionError(error, signal);
    if (failure.message === reconnectMessage && !changingAccount) {
      await changeAccount(async () => {
        const current = await readState();
        if (current && selectedId(current) === id) await saveState({ ...current, rejectedAccountId: id });
      });
    }
    throw failure;
  }
}

function statusGlance(title: string, message: string): GlanceBlock[] {
  return [{ type: "header", title: title.slice(0, 60) },
    { type: "keyValue", pairs: [["Status", message]] }];
}

function result(data: Record<string, unknown>, blocks: GlanceBlock[], isError = false) {
  return { isError, content: [{ type: "text" as const, text: JSON.stringify({
    ...data, _voiceos_glance: { blocks },
  }) }] };
}

function sanitizedError(error: unknown) {
  let message = error instanceof Error ? error.message : "Composio request failed.";
  const key = process.env.COMPOSIO_API_KEY?.trim();
  if (key) message = message.replaceAll(key, "[redacted]");
  return message.replace(/https?:\/\/[^\s"<>]+/g, "[link redacted]")
    .replace(/\bBearer\s+[\w.+/=-]+/gi, "Bearer [redacted]")
    .replace(/\b(access[_ -]?token|refresh[_ -]?token|api[_ -]?key|client[_ -]?secret)["']?\s*[:=]\s*["']?[^\s"',}]+/gi, "$1=[redacted]")
    .slice(0, 500);
}

async function progress(extra: ProgressContext, message: string, progress: number) {
  const progressToken = extra._meta?.progressToken;
  if (progressToken === undefined) return;
  try {
    await extra.sendNotification({
      method: "notifications/progress",
      params: { progressToken, progress, total: 100, message },
    });
  } catch { /* UI delivery does not determine the outcome of the action. */ }
}

async function notifyWrite(message: string) {
  try {
    await server.server.request({
      method: "voiceos/reminders/trigger", params: { message: message.slice(0, 1900), speak: false },
    }, z.object({ notificationId: z.string() }), { timeout: 4000 });
    return true;
  } catch {
    console.error("VoiceOS could not queue the Eventbrite notification.");
    return false;
  }
}

async function withFeedback(title: string, write: boolean, extra: ProgressContext, run: () => Promise<ToolOutput>) {
  if (write) await progress(extra, `${title}…`, 0);
  let output: ToolOutput;
  let isError = false;
  try { output = await run(); }
  catch (error) {
    const message = sanitizedError(error);
    output = { data: { error: message, message }, blocks: statusGlance("Eventbrite error", message) };
    isError = true;
  }
  if (write) {
    const pending = output.data.status === "Authorization pending";
    await progress(extra, `${title}: ${isError ? "failed" : pending ? "authorization pending" : "finished"}`, 100);
    if (!pending) output.data.notificationQueued = await notifyWrite(`Eventbrite — ${title}: ${output.data.message}`);
  }
  return result(output.data, output.blocks, isError);
}

function accountGlance(data: AccountResult) {
  const initial = JSON.stringify(data).replace(/</g, "\\u003c");
  // This small result widget is needed for account controls. It never touches
  // credentials: calls go through VoiceOS's uiCallable tool bridge.
  const html = `<!doctype html><html><meta charset="utf-8"><style>
    *{box-sizing:border-box;scrollbar-width:none}::-webkit-scrollbar{display:none}
    :root{--k-radius:26px;--ink:#fff;--muted:#b5b5b5;--line:#ffffff26}
    html[data-theme=light]{--ink:#171717;--muted:#555;--line:#0002}
    body{margin:0;padding:20px;color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;background:transparent}
    h3{margin:0 0 8px;font-size:18px}p{margin:0 0 18px;color:var(--muted)}
    .buttons{display:flex;gap:12px;flex-wrap:wrap}button{min-height:44px;border:1px solid var(--line);border-radius:12px;padding:10px 18px;background:transparent;color:var(--ink);font:inherit;cursor:pointer}
    button.primary{background:#c6380e;border-color:#c6380e;color:white}button:disabled{opacity:.5;cursor:default}
    [aria-busy=true] #status:before{content:"";display:inline-block;width:10px;height:10px;border:2px solid var(--line);border-top-color:#c6380e;border-radius:50%;animation:spin .8s linear infinite;margin-right:7px}
    @keyframes spin{to{transform:rotate(360deg)}}
    </style><body><h3>Eventbrite account</h3><p id="status" role="status" aria-live="polite"></p>
    <div class="buttons"><button id="account" class="primary" disabled></button><button id="refresh" disabled>Refresh</button></div>
    <script>(()=>{
      let data=${initial},capable=false,pending=null;
      const account=document.getElementById('account'),refresh=document.getElementById('refresh'),status=document.getElementById('status');
      function paint(){status.textContent=data.message;account.textContent=data.connected?'Disconnect':'Connect';account.disabled=refresh.disabled=!capable||!!pending;document.body.setAttribute('aria-busy',String(!!pending));resize()}
      function resize(){if(!document.hidden&&document.documentElement.offsetWidth){const height=Math.ceil(document.documentElement.getBoundingClientRect().height);if(height>=8)parent.postMessage({type:'voiceos:resize',height},'*')}}
      function call(name){if(!capable||pending)return;const bytes=new Uint32Array(4);crypto.getRandomValues(bytes);const id=Array.from(bytes,n=>n.toString(16)).join('_');
        const timer=setTimeout(()=>{if(pending&&pending.id===id){pending=null;data.message='No final response received. Refresh status before trying again.';paint()}},210000);
        pending={id,timer};data.message=name==='connect_account'?'Waiting for browser authorization…':name==='disconnect_account'?'Disconnecting Eventbrite…':'Checking connection…';paint();
        parent.postMessage({type:'voiceos:invokeTool',name,args:{},requestId:id},'*')}
      addEventListener('message',event=>{if(event.source!==parent||!event.data)return;const m=event.data;
        if(m.type==='voiceos:init'){capable=!!(m.capabilities&&m.capabilities.invokeTool);document.documentElement.dataset.theme=m.theme&&m.theme.mode||'dark';if(typeof m.radius==='number')document.documentElement.style.setProperty('--k-radius',Math.max(0,Math.min(48,m.radius))+'px');if(!capable)data.message+=' Use voice commands to connect or disconnect on this VoiceOS version.';paint()}
        if(m.type==='voiceos:toolResult'&&pending&&m.requestId===pending.id&&['completed','failed','cancelled','unknown'].includes(m.status)){
          clearTimeout(pending.timer);pending=null;let payload;try{const block=m.result&&m.result.content&&m.result.content.find(x=>x.type==='text');if(block)payload=JSON.parse(block.text)}catch{}
          if(payload&&typeof payload.connected==='boolean')data=payload;
          else data.message=payload&&payload.error||m.error||(m.status==='cancelled'?'Cancelled.':m.status==='completed'?'Request finished. Refresh to verify connection status.':'Could not verify the outcome. Refresh status before retrying.');paint()}
      });
      account.onclick=()=>call(data.connected?'disconnect_account':'connect_account');refresh.onclick=()=>call('connection_status');
      if(window.ResizeObserver)new ResizeObserver(resize).observe(document.documentElement);paint();
    })()</script></body></html>`;
  return [{ type: "widget", html, height: 210, label: "Eventbrite account controls", data }];
}

function accountOutput(data: AccountResult): ToolOutput {
  return { data, blocks: accountGlance(data) };
}

async function changeAccount<T>(run: () => Promise<T>) {
  if (changingAccount) throw new Error("An Eventbrite account change is already running.");
  changingAccount = true;
  try { return await run(); }
  finally { changingAccount = false; }
}

function stopWatcher() {
  watcher?.abort();
  watcher = undefined;
}

function watchConnection(id: string) {
  const controller = new AbortController();
  watcher = controller;
  const deadline = Date.now() + 180000;
  const poll = async () => {
    if (controller.signal.aborted || Date.now() >= deadline) return;
    try {
      const account = await getAccount(id, AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]));
      if (controller.signal.aborted) return;
      if (account?.status === "ACTIVE" && !account.isDisabled && !changingAccount) {
        const saved = await changeAccount(async () => {
          const state = await readState();
          if (state?.pending?.id !== id || state.rejectedAccountId === id || controller.signal.aborted) return false;
          await saveState({ userId: state.userId, accountId: id });
          return true;
        });
        if (saved) await notifyWrite("Eventbrite connected successfully. Your account is ready to use.");
        return;
      }
      if (account && (account.isDisabled || ["FAILED", "EXPIRED", "REVOKED", "INACTIVE"].includes(account.status))) {
        await notifyWrite("Eventbrite authorization didn't finish. Say 'connect me to Eventbrite' to try again.");
        return;
      }
    } catch {
      // A transient polling failure can be retried until the authorization window closes.
    }
    schedule();
  };
  const schedule = () => {
    if (!controller.signal.aborted) setTimeout(() => void poll(), 2000).unref();
  };
  schedule();
}

function openBrowser(url: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const done = (error: Error | null) => error ? reject(new Error("Could not open Eventbrite authorization in your browser.")) : resolve();
    if (platform() === "win32") {
      execFile("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-Command",
        "Start-Process -FilePath $env:EVENTBRITE_BROWSER_URL -ErrorAction Stop",
      ], { env: { ...process.env, EVENTBRITE_BROWSER_URL: url }, windowsHide: true, signal }, done);
    } else {
      execFile("/usr/bin/open", [url], { signal }, done);
    }
  });
}

async function connect() {
  const composio = api();
  const state = await readState() ?? await initializeState();
  const id = selectedId(state);
  const signal = AbortSignal.timeout(12000);
  const account = id ? await getAccount(id, signal) : undefined;
  if (isActive(account, state)) {
    stopWatcher();
    if (state.pending) await saveState({ userId: state.userId, accountId: account.id });
    return accountOutput({ connected: true, status: "Connected", message: "Eventbrite authorization verified." });
  }
  const options = { signal, maxRetries: 0 };
  const session = await composio.sessions.create(state.userId, {
    toolkits: [toolkit], tools: { [toolkit]: { enable: [] } }, sandbox: { enable: false },
  }, options);
  const request = await session.authorize(toolkit, undefined, options);
  const url = URL.parse(request.redirectUrl ?? "");
  if (url?.protocol !== "https:" || url.username || url.password || !request.id) {
    throw new Error("Composio did not return a valid HTTPS authorization link.");
  }
  stopWatcher();
  await saveState({ ...state, pending: { id: request.id } });
  await openBrowser(url.href, signal);
  watchConnection(request.id);
  return accountOutput({
    connected: false, status: "Authorization pending",
    message: "Finish authorizing Eventbrite in your browser, then refresh this card.",
  });
}

async function connectionStatus() {
  const state = await readState();
  const id = selectedId(state);
  const account = id ? await getAccount(id) : undefined;
  if (state && isActive(account, state)) {
    return accountOutput({ connected: true, status: "Connected", message: "Eventbrite is connected and ready to use." });
  }
  const status = account?.isDisabled ? "Disabled"
    : id && state?.rejectedAccountId === id ? "EXPIRED"
    : account?.status ?? "Disconnected";
  if (pendingStatuses.includes(status)) {
    return accountOutput({
      connected: false, status: "Authorization pending",
      message: "Finish authorizing Eventbrite in your browser, then refresh this card.",
    });
  }
  return accountOutput({
    connected: false, status,
    message: status === "Disconnected" ? "Eventbrite is disconnected. Connect to authorize in your browser." : reconnectMessage,
  });
}

async function disconnect() {
  stopWatcher();
  const state = await readState();
  if (state) {
    for (const id of new Set([state.accountId, state.pending?.id])) {
      if (!id || !await getAccount(id)) continue;
      try {
        const deleted = await api().connectedAccounts.delete(id, { signal: AbortSignal.timeout(8000), maxRetries: 0 });
        if (deleted.success !== true) throw new Error("Composio did not confirm the Eventbrite connection was deleted.");
      } catch (error) {
        if (httpStatus(error) !== 404) throw error;
      }
    }
    await saveState({ userId: state.userId });
  }
  return accountOutput({ connected: false, status: "Disconnected", message: "Eventbrite is disconnected from this installation." });
}

server.registerTool("connect_account", {
  title: "Connect Eventbrite",
  description: "Connect Eventbrite through Composio OAuth. Use when asked to connect, authorize, or reconnect Eventbrite. Verify a saved connection or open browser authorization and return pending. Only report connected when connected=true.",
  inputSchema: z.object({}).strict(),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
}, async (_input, extra) => withFeedback("Connect Eventbrite", true, extra, () => changeAccount(connect)));

server.registerTool("connection_status", {
  title: "Eventbrite account",
  description: "Show Eventbrite connection status with Connect, Disconnect, and Refresh controls. Use when asked about the saved account, connection status, or browser approval.",
  inputSchema: z.object({}).strict(),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
}, async (_input, extra) => withFeedback("Check Eventbrite connection", false, extra, connectionStatus));

server.registerTool("disconnect_account", {
  title: "Disconnect Eventbrite",
  description: "Remove this installation's saved and pending Eventbrite connections from Composio. Use when explicitly asked to disconnect or unlink Eventbrite.",
  inputSchema: z.object({}).strict(),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, async (_input, extra) => withFeedback("Disconnect Eventbrite", true, extra, () => changeAccount(disconnect)));

const requiredText = z.string().min(1);
const continuationInput = z.string().min(1).optional();
const eventIdSchema = z.object({ event_id: requiredText }).strict();
const listEventsSchema = z.object({
  status: z.enum(["live", "draft", "started", "ended", "canceled", "all"]).default("all"),
  time_filter: z.enum(["current_future", "past", "all"]).default("current_future"),
  organization_id: requiredText.optional(),
  continuation: continuationInput,
}).strict();
const attendeesSchema = eventIdSchema.extend({
  status: z.enum(["attending", "not_attending", "all"]).optional(),
  continuation: continuationInput,
});
const ordersSchema = eventIdSchema.extend({
  status: z.enum(["active", "inactive", "all"]).default("active"),
  continuation: continuationInput,
});

const paginationSchema = z.object({
  continuation: requiredText.nullish(),
  has_more_items: z.boolean().optional(),
  object_count: z.number().int().nonnegative().optional(),
}).optional();

// Composio can wrap the Eventbrite body in raw_response and/or data, possibly nested (seen in monday).
function readPayload(data: unknown): unknown {
  const layer = data as { raw_response?: unknown; data?: unknown } | null;
  const nested = layer?.raw_response ?? layer?.data;
  return nested && typeof nested === "object" ? readPayload(nested) : data;
}

function parseResponse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  console.error("Unexpected Eventbrite response shape:", parsed.error.message);
  throw new Error("Eventbrite returned an unexpected response.");
}

function readPage<T>(data: unknown, key: string, row: z.ZodType<T, z.ZodTypeDef, unknown>) {
  const page = parseResponse(z.object({ pagination: paginationSchema }).passthrough(), readPayload(data));
  const records = parseResponse(row.array(), page[key]);
  const next_continuation = page.pagination?.has_more_items === false ? null : page.pagination?.continuation ?? null;
  return { records, total: page.pagination?.object_count ?? records.length, next_continuation };
}

const organizationSchema = z.object({ id: requiredText, name: z.string() });
let singleOrganization: { accountId: string; organizationId: string } | undefined;

async function resolveOrganization(organizationId?: string) {
  if (organizationId) return { organizationId };
  const accountId = selectedId(await readState());
  if (singleOrganization && singleOrganization.accountId === accountId) {
    return { organizationId: singleOrganization.organizationId };
  }
  const organizations: z.infer<typeof organizationSchema>[] = [];
  const seen = new Set<string>();
  let continuation: string | null = null;
  do {
    const page = readPage(await executeAction("EVENTBRITE_LIST_USER_ORGANIZATIONS", continuation ? { continuation } : {}),
      "organizations", organizationSchema);
    organizations.push(...page.records);
    continuation = page.next_continuation;
    if (continuation && seen.has(continuation)) throw new Error("Eventbrite repeated an organization page.");
    if (continuation) seen.add(continuation);
  } while (continuation);

  if (accountId !== selectedId(await readState())) {
    throw new Error("The Eventbrite connection changed. Check its status before trying again.");
  }
  if (organizations.length === 1 && accountId) {
    const organizationId = organizations[0].id;
    singleOrganization = { accountId, organizationId };
    return { organizationId };
  }
  return { organizations };
}

function cardText(text: string) {
  return text.replace(/[^\s<>"(),;:@]+@[^\s<>"(),;:@]+\.[^\s<>"(),;:@]+/g, "[email hidden]").trim();
}

function cardTitle(text: string) {
  return cardText(text).slice(0, 60).trimEnd();
}

type GlanceRow = { title: string; subtitle?: string; trailing?: string; badge?: { text: string } };

function pageGlance(title: string, count: number, rows: GlanceRow[], stats?: GlanceBlock): GlanceBlock[] {
  return [
    { type: "header", title, ...(count > rows.length ? { trailing: `+${count - rows.length} more` } : {}) },
    ...(stats ? [stats] : []),
    { type: "list", rows },
  ];
}

const eventTimeSchema = z.object({ local: z.string(), timezone: z.string().optional() }).passthrough();
const eventSchema = z.object({
  id: requiredText,
  name: z.object({ text: z.string().nullish() }).passthrough().nullish(),
  status: requiredText,
  start: eventTimeSchema.nullish(),
  end: eventTimeSchema.nullish(),
  url: z.string().nullish(),
  online_event: z.boolean().optional(),
  venue: z.object({
    name: z.string().nullish(),
    address: z.object({ localized_address_display: z.string().nullish() }).passthrough().nullish(),
  }).passthrough().nullish(),
  ticket_classes: z.array(z.unknown()).nullish(),
  capacity: z.number().nullish(),
}).passthrough();

function localTime(time: z.infer<typeof eventTimeSchema>) {
  return cardText(time.local).replace("T", " ").slice(0, 16);
}

async function listEvents({ organization_id, time_filter, status, continuation }: z.infer<typeof listEventsSchema>): Promise<ToolOutput> {
  const resolved = await resolveOrganization(organization_id);
  if (resolved.organizations) {
    const { organizations } = resolved;
    const message = organizations.length ? "Which Eventbrite organization should I use?" : "No Eventbrite organizations found.";
    return {
      data: { organizations, message, next_continuation: null },
      blocks: organizations.length
        ? pageGlance("Choose an organization", organizations.length, organizations.slice(0, 6).map(org => ({ title: cardTitle(org.name || org.id) })))
        : statusGlance("Eventbrite organizations", message),
    };
  }

  const page = readPage(await executeAction("EVENTBRITE_LIST_ORGANIZATION_EVENTS", {
    organization_id: resolved.organizationId, status, time_filter, order_by: "start_asc", page_size: 20,
    ...(continuation === undefined ? {} : { continuation }),
  }), "events", eventSchema);
  const events = page.records.map(event => ({
    id: event.id, name: event.name?.text ?? null, status: event.status,
    start: event.start?.local ?? null, end: event.end?.local ?? null, url: event.url ?? null,
  }));
  const message = events.length ? `Found ${events.length} events on this page.` : "No matching Eventbrite events.";
  return {
    data: { organization_id: resolved.organizationId, events, next_continuation: page.next_continuation, message },
    blocks: events.length
      ? pageGlance("Eventbrite events", events.length, page.records.slice(0, 6).map(event => ({
        title: cardTitle(event.name?.text || "Untitled event"),
        subtitle: event.start ? localTime(event.start) : undefined,
        badge: { text: cardText(event.status) },
      })))
      : statusGlance("Eventbrite events", message),
  };
}

async function fetchEvent(eventId: string) {
  return parseResponse(eventSchema, readPayload(await executeAction("EVENTBRITE_GET_EVENT", {
    event_id: eventId, expand: "venue,ticket_classes",
  })));
}

async function getEvent(eventId: string): Promise<ToolOutput> {
  const event = await fetchEvent(eventId);
  const title = event.name?.text || "Eventbrite event";
  const start = event.start ? localTime(event.start) : undefined;
  const end = event.end ? localTime(event.end) : undefined;
  const when = [start && end ? `${start} – ${end}` : start ?? end, event.start?.timezone ?? event.end?.timezone]
    .filter(Boolean).join(" ");
  const venue = [event.venue?.name, event.venue?.address?.localized_address_display].filter(Boolean).join(" · ");
  const classCount = event.ticket_classes?.length;
  const tickets = [
    classCount === undefined ? undefined : `${classCount} ticket ${classCount === 1 ? "class" : "classes"}`,
    event.capacity != null ? `Capacity ${event.capacity}` : undefined,
  ].filter(Boolean).join(" · ");
  return {
    data: { event, message: `Retrieved ${title}.` },
    blocks: [
      { type: "header", title: cardTitle(title), trailing: cardText(event.status) },
      { type: "keyValue", pairs: [
        ["When", cardText(when) || "Time unavailable"],
        ["Where", event.online_event ? "Online" : cardText(venue) || "Venue unavailable"],
        ["Tickets", tickets || "Ticket details unavailable"],
        ...(event.url ? [["URL", cardText(event.url)]] : []),
      ] },
    ],
  };
}

const attendeeSchema = z.object({
  profile: z.object({ name: z.string().nullish(), email: z.string().nullish() }).nullish(),
  ticket_class_name: z.string().nullish(),
  status: requiredText,
  checked_in: z.boolean(),
  order_id: requiredText,
});

async function getAttendees({ event_id, status, continuation }: z.infer<typeof attendeesSchema>): Promise<ToolOutput> {
  const page = readPage(await executeAction("EVENTBRITE_LIST_EVENT_ATTENDEES", {
    event_id,
    ...(status && status !== "all" ? { status } : {}),
    ...(continuation === undefined ? {} : { continuation }),
  }), "attendees", attendeeSchema);
  const attendees = page.records.map(attendee => ({
    name: attendee.profile?.name ?? null, email: attendee.profile?.email ?? null,
    ticket_class: attendee.ticket_class_name ?? null, status: attendee.status,
    checked_in: attendee.checked_in, order_id: attendee.order_id,
  }));
  const checkedIn = attendees.filter(attendee => attendee.checked_in).length;
  const message = attendees.length ? `Found ${attendees.length} attendees on this page.` : "No matching Eventbrite attendees.";
  return {
    data: { attendees, total: page.total, checked_in_on_page: checkedIn, next_continuation: page.next_continuation, message },
    blocks: pageGlance("Eventbrite attendees", attendees.length,
      attendees.slice(0, 6).map(attendee => ({ title: cardTitle(attendee.name || "Unnamed attendee") })),
      { type: "stats", items: [{ label: "Total attendees", value: String(page.total) }, { label: "Checked in on page", value: String(checkedIn) }] }),
  };
}

const moneySchema = z.object({ currency: z.string().regex(/^[A-Z]{3}$/), value: z.number().int(), display: z.string().optional() });
const orderSchema = z.object({
  id: requiredText, name: z.string().nullish(), email: z.string().nullish(),
  created: requiredText, status: requiredText,
  costs: z.object({ gross: moneySchema.nullish() }).nullish(),
});

function orderGross(orders: { gross_total: z.infer<typeof moneySchema> | null }[]) {
  const totals = new Map<string, number>();
  for (const { gross_total } of orders) {
    if (!gross_total) return "Unavailable";
    const { currency, value } = gross_total;
    totals.set(currency, (totals.get(currency) ?? 0) + value);
  }
  return Array.from(totals, ([currency, amount]) => {
    const format = new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code" });
    return format.format(amount / 10 ** format.resolvedOptions().maximumFractionDigits);
  }).join(" · ") || "0";
}

async function getOrders({ event_id, status, continuation }: z.infer<typeof ordersSchema>): Promise<ToolOutput> {
  const page = readPage(await executeAction("EVENTBRITE_LIST_EVENT_ORDERS", {
    event_id, status: status === "all" ? "both" : status,
    ...(continuation === undefined ? {} : { continuation }),
  }), "orders", orderSchema);
  const orders = page.records.map(order => ({
    id: order.id, buyer_name: order.name ?? null, buyer_email: order.email ?? null,
    created: order.created, gross_total: order.costs?.gross ?? null, status: order.status,
  }));
  const message = orders.length ? `Found ${orders.length} orders on this page.` : "No matching Eventbrite orders.";
  return {
    data: { orders, total: page.total, next_continuation: page.next_continuation, message },
    blocks: pageGlance("Eventbrite orders", orders.length, orders.slice(0, 6).map(order => ({
      title: cardTitle(order.buyer_name || `Order ${order.id}`),
      trailing: order.gross_total?.display ? cardText(order.gross_total.display) : undefined,
      badge: { text: cardText(order.status) },
    })), { type: "stats", items: [{ label: "Total orders", value: String(page.total) }, { label: "Gross on page", value: orderGross(orders) }] }),
  };
}

server.registerTool("list_events", {
  title: "List Eventbrite events",
  description: "Use when the user asks to browse Eventbrite events or find an event_id by name. If the result lists organizations, ask which one to use and pass its organization_id. For the next page, reuse the filters and organization_id with next_continuation as continuation.",
  inputSchema: listEventsSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, (input, extra) => withFeedback("List Eventbrite events", false, extra, () => listEvents(input)));

server.registerTool("get_event", {
  title: "Get Eventbrite event",
  description: "Use when the user asks for Eventbrite event details, venue, capacity, or ticket classes. Call list_events to find the event_id when the user names the event.",
  inputSchema: eventIdSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, ({ event_id }, extra) => withFeedback("Get Eventbrite event", false, extra, () => getEvent(event_id)));

server.registerTool("get_attendees", {
  title: "Get Eventbrite attendees",
  description: "Use when the user asks for the attendee list or check-ins for an Eventbrite event. Call list_events to find the event_id when the user names the event. For the next page, reuse the filters with next_continuation as continuation.",
  inputSchema: attendeesSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, (input, extra) => withFeedback("Get Eventbrite attendees", false, extra, () => getAttendees(input)));

server.registerTool("get_orders", {
  title: "Get Eventbrite orders",
  description: "Use when the user asks for ticket orders or order totals for an Eventbrite event. Call list_events to find the event_id when the user names the event. For the next page, reuse the filters with next_continuation as continuation.",
  inputSchema: ordersSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, (input, extra) => withFeedback("Get Eventbrite orders", false, extra, () => getOrders(input)));

await server.connect(new StdioServerTransport());
