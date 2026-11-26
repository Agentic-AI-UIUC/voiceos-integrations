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

await server.connect(new StdioServerTransport());
