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
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const server = new McpServer({ name: "composio-eventbrite", version: "1.0.5" });
const toolkit = "eventbrite";
const allowedActions = new Set([
  "EVENTBRITE_LIST_ORGANIZATION_EVENTS",
  "EVENTBRITE_GET_EVENT",
  "EVENTBRITE_LIST_EVENT_ATTENDEES",
  "EVENTBRITE_LIST_EVENT_ORDERS",
  "EVENTBRITE_LIST_TICKET_CLASSES",
  "EVENTBRITE_CREATE_EVENT",
  "EVENTBRITE_UPDATE_EVENT",
  "EVENTBRITE_PUBLISH_EVENT",
  "EVENTBRITE_UNPUBLISH_EVENT",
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
  organizationId: z.string().min(1).optional(),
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
let verifiedOrganization: { accountId: string; organizationId: string } | undefined;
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

async function saveState(state: State, { initialize, ifCurrent }: { initialize?: boolean; ifCurrent?: State } = {}) {
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  const temporary = `${stateFile}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    // A preference write must never restore a replaced connection or overwrite newer account state.
    if (ifCurrent && (!isDeepStrictEqual(await readState(), ifCurrent) || changingAccount)) return;
    if (initialize) await link(temporary, stateFile);
    else await rename(temporary, stateFile);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function initializeState(): Promise<State> {
  const state = { userId: `voiceos-eventbrite-${randomUUID()}` };
  try { await saveState(state, { initialize: true }); }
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
    return new CardError("Eventbrite took too long to respond. Check Eventbrite before retrying a change.", "Timed out. Check Eventbrite before retrying.");
  }
  if (status === 401 || /\b(?:401|unauthori[sz]ed)\b/i.test(message) ||
      /\b(?:expired|revoked|inactive|disabled)\b/i.test(message) &&
      (/\b(?:token|oauth|authorization|connection|credentials?)\b/i.test(message) ||
        /^(?:expired|revoked|inactive|disabled)$/i.test(message))) {
    return new Error(reconnectMessage);
  }
  // The SDK replaces HTTP failures with a generic message; surface Eventbrite's own explanation.
  const body = (error as { cause?: { error?: { error_description?: unknown; message?: unknown; error?: { message?: unknown } } } })?.cause?.error;
  const detail = body?.error_description ?? body?.error?.message ?? body?.message;
  if (typeof detail === "string" && detail.trim()) return new Error(detail, { cause: (error as Error).cause });
  return error instanceof Error ? error : new Error(message);
}

async function activeConnection() {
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
  return { userId: state.userId, id, signal };
}

export async function executeAction(slug: string, args: Record<string, unknown>) {
  if (!allowedActions.has(slug)) throw new Error("This Eventbrite action is not approved.");
  const { userId, id, signal } = await activeConnection();
  try {
    const response = await api().tools.execute(slug, {
      userId, connectedAccountId: id, arguments: args, version: eventbriteVersion,
    }, { signal });
    const provider = readPayload(response.data) as {
      status_code?: number; error?: unknown; error_description?: string;
    } | null;
    if (provider?.status_code === 401) throw new Error(reconnectMessage);
    if (!response.successful || response.error || provider?.error_description || (provider?.status_code ?? 0) >= 400) {
      const code = typeof provider?.error === "string" ? provider.error : undefined;
      throw new Error(provider?.error_description || response.error || code || "Composio could not complete the Eventbrite action.",
        { cause: provider });
    }
    return response.data;
  } catch (error) {
    if (verifiedOrganization?.accountId === id && verifiedOrganization.organizationId === args.organization_id) {
      verifiedOrganization = undefined;
    }
    throw await actionFailure(error, id, signal);
  }
}

async function actionFailure(error: unknown, id: string, signal: AbortSignal) {
  const failure = actionError(error, signal);
  if (failure.message === reconnectMessage && !changingAccount) {
    await changeAccount(async () => {
      const current = await readState();
      if (current && selectedId(current) === id) await saveState({ ...current, rejectedAccountId: id });
    });
  }
  return failure;
}

function validateTicketEventId(eventId: string) {
  if (!eventId || /\D/.test(eventId)) throw new Error("An Eventbrite ticket event ID must contain only digits.");
}

const ticketClassIdSchema = z.string().regex(/^\d+$/, "An Eventbrite ticket class ID must contain only digits.");

async function executeTicketRequest(eventId: string, ticketClass: Record<string, unknown>, classId?: string) {
  validateTicketEventId(eventId);
  const endpoint = `/v3/events/${eventId}/ticket_classes/${classId === undefined ? "" : `${ticketClassIdSchema.parse(classId)}/`}`;
  const { userId, id, signal } = await activeConnection();
  try {
    // Composio's ticket write actions strip fields such as donation and visibility.
    const { status, data } = await api().tools.proxyExecute({
      userId, connectedAccountId: id, method: "POST", endpoint,
      body: { ticket_class: ticketClass },
    }, { signal });
    if (status === 401) throw new Error(reconnectMessage);
    if (status >= 400) {
      const body = readPayload(data) as { error_description?: unknown; error?: unknown } | null;
      const detail = [body?.error_description, body?.error].find(value => typeof value === "string" && value.trim());
      throw new Error(typeof detail === "string" ? detail : `Eventbrite could not ${classId === undefined ? "create" : "update"} the ticket class.`);
    }
    return written(z.object({ id: requiredText }).passthrough(), data).payload;
  } catch (error) {
    throw await actionFailure(error, id, signal);
  }
}

const statusLimit = 45;

function statusGlance(title: string, message: string, trailing?: string): GlanceBlock[] {
  return [{ type: "header", title: title.slice(0, 60), ...(trailing && { trailing }) },
    { type: "keyValue", pairs: [["Status", fit(cardText(message), statusLimit)]] }];
}

// VoiceOS drops a whole keyValue block if any label exceeds 32 chars or any value is empty or over 64.
function fit(text: string, max: number) {
  const clean = text.replace(/\s+/g, " ").trim() || "—";
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function fitGlance(blocks: GlanceBlock[]) {
  return blocks.map(block => block.type !== "keyValue" ? block : {
    ...block, pairs: (block.pairs as [string, string][]).map(([label, value]) => [fit(label, 32), fit(value, 64)]),
  });
}

function result(data: Record<string, unknown>, blocks: GlanceBlock[], isError = false) {
  return { isError, content: [{ type: "text" as const, text: JSON.stringify({
    ...data, _voiceos_glance: { blocks: fitGlance(blocks) },
  }) }] };
}

function sanitizedError(error: unknown) {
  let message = error instanceof Error ? error.message : "Composio request failed.";
  const key = process.env.COMPOSIO_API_KEY?.trim();
  if (key) message = message.replaceAll(key, "[redacted]");
  return message.replace(/https?:\/\/[^\s"<>]+/g, url =>
    /^https:\/\/www\.eventbrite\.com\/manage\/events\/\d+\/details$/.test(url) ? url : "[link redacted]")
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

class CardError extends Error {
  constructor(message: string, readonly cardStatus: string, readonly editUrl?: string) {
    super(message);
  }
}

async function withFeedback(title: string, mode: "read" | "write" | "account", extra: ProgressContext, run: () => Promise<ToolOutput>,
  failedAction = title[0].toLowerCase() + title.slice(1)) {
  if (mode !== "read") await progress(extra, `${title}…`, 0);
  let output: ToolOutput;
  let isError = false;
  try { output = await run(); }
  catch (error) {
    const message = sanitizedError(error);
    const status = error instanceof CardError ? error.cardStatus
      : message === reconnectMessage ? "Reconnect your Eventbrite account."
      : message.split(/(?<=\.)\s+/).find(sentence => sentence.length <= statusLimit) ?? message;
    const blocks = pageGlance(cardTitle(`Can't ${failedAction}`), 1, [{ title: fit(cardText(status), 60) }]);
    if (error instanceof CardError && error.editUrl) blocks.push(...eventLinks(undefined, error.editUrl));
    output = { data: { error: message, message }, blocks };
    isError = true;
  }
  if (mode !== "read") {
    const pending = output.data.status === "Authorization pending";
    await progress(extra, `${title}: ${isError ? "failed" : pending ? "authorization pending" : "finished"}`, 100);
    if (mode === "account" && !pending) output.data.notificationQueued = await notifyWrite(`Eventbrite — ${title}: ${output.data.message}`);
  }
  return result(output.data, output.blocks, isError);
}

function accountGlance(data: AccountResult): GlanceBlock[] {
  const status = data.status === "Authorization pending" ? "Finish authorization in your browser."
    : data.message === reconnectMessage ? "Reconnect your Eventbrite account."
    : data.status === "Disconnected" ? "Disconnected from Eventbrite." : data.message;
  return statusGlance("Eventbrite", status, data.status);
}

function accountOutput(data: AccountResult): ToolOutput {
  return { data, blocks: accountGlance(data) };
}

async function changeAccount<T>(run: () => Promise<T>) {
  if (changingAccount) throw new Error("An Eventbrite account change is already running.");
  changingAccount = true;
  verifiedOrganization = undefined;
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
    message: "Finish authorizing Eventbrite in your browser.",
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
      message: "Finish authorizing Eventbrite in your browser.",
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
}, async (_input, extra) => withFeedback("Connect Eventbrite", "account", extra, () => changeAccount(connect)));

server.registerTool("connection_status", {
  title: "Eventbrite account",
  description: "Show whether Eventbrite is connected. Use when asked about the saved account, connection status, or browser approval.",
  inputSchema: z.object({}).strict(),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
}, async (_input, extra) => withFeedback("Check Eventbrite connection", "read", extra, connectionStatus));

server.registerTool("disconnect_account", {
  title: "Disconnect Eventbrite",
  description: "Remove this installation's saved and pending Eventbrite connections from Composio. Use when explicitly asked to disconnect or unlink Eventbrite.",
  inputSchema: z.object({}).strict(),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, async (_input, extra) => withFeedback("Disconnect Eventbrite", "account", extra, () => changeAccount(disconnect)));

const requiredText = z.string().min(1);
const continuationInput = z.string().min(1).optional();
const eventIdSchema = z.object({ event_id: requiredText }).strict();
const listEventsSchema = z.object({
  status: z.enum(["live", "draft", "started", "ended", "canceled", "all"]).default("all"),
  time_filter: z.enum(["current_future", "past", "all"]).default("current_future"),
  organization_id: requiredText.optional(),
  change_organization: z.boolean().optional(),
  continuation: continuationInput,
}).strict();
const findEventSchema = z.object({
  name: z.string().trim().min(1),
  organization_id: requiredText.optional(),
  change_organization: z.boolean().optional(),
}).strict();
const attendeesSchema = eventIdSchema.extend({
  event_name: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).optional(),
  status: z.enum(["attending", "not_attending", "all"]).optional(),
});
const ordersSchema = eventIdSchema.extend({
  status: z.enum(["active", "inactive", "all"]).default("active"),
});
const eventTargetSchema = eventIdSchema.extend({ event_name: z.string().min(1) });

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

function readPage<T>(data: unknown, key: string, row: z.ZodType<T, z.ZodTypeDef, unknown>, requestedCursor?: string) {
  const page = parseResponse(z.object({ pagination: paginationSchema }).passthrough(), readPayload(data));
  const records = parseResponse(row.array(), page[key]);
  if (page.pagination?.has_more_items && !page.pagination.continuation) throw new Error("Eventbrite did not provide the next page cursor.");
  const next_continuation = page.pagination?.has_more_items === false ? null : page.pagination?.continuation ?? null;
  const total = page.pagination?.object_count ?? (requestedCursor || next_continuation ? null : records.length);
  return { records, total, next_continuation };
}

const organizationSchema = z.object({ id: requiredText, name: z.string() });

async function resolveOrganization(organizationId?: string, change = false) {
  const state = await readState();
  const accountId = selectedId(state);
  if (organizationId) {
    if (state && accountId && state.organizationId !== organizationId) {
      verifiedOrganization = undefined;
      try { await saveState({ ...state, organizationId }, { ifCurrent: state }); }
      catch { console.error("Could not save the Eventbrite organization preference."); }
    }
    return { organizationId };
  }
  if (!change && verifiedOrganization && verifiedOrganization.accountId === accountId &&
      verifiedOrganization.organizationId === state?.organizationId) return { organizationId: verifiedOrganization.organizationId };
  verifiedOrganization = undefined;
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
  if (!change) {
    if (state?.organizationId) {
      if (accountId && organizations.some(org => org.id === state.organizationId)) {
        verifiedOrganization = { accountId, organizationId: state.organizationId };
        return { organizationId: state.organizationId };
      }
    } else if (organizations.length === 1) return { organizationId: organizations[0].id };
  }
  return { organizations };
}

function cardText(text: string) {
  return text.replace(/[^\s<>"(),;:@]+@[^\s<>"(),;:@]+\.[^\s<>"(),;:@]+/g, "[email hidden]").trim();
}

function eventStatus(status: string) {
  const text = cardText(status);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function cardTitle(text: string) {
  return cardText(text).slice(0, 60).trimEnd();
}

type GlanceRow = { title: string; subtitle?: string; trailing?: string; badge?: { text: string } };

function pageGlance(title: string, count: number, rows: GlanceRow[]): GlanceBlock[] {
  return [
    { type: "header", title, ...(count > rows.length ? { trailing: `+${count - rows.length} more` } : {}) },
    { type: "list", rows },
  ];
}

function organizationChoices(organizations: z.infer<typeof organizationSchema>[]): ToolOutput {
  const message = organizations.length ? "Which Eventbrite organization should I use?" : "No Eventbrite organizations found.";
  return {
    data: { organizations, message, next_continuation: null },
    blocks: organizations.length
      ? pageGlance("Choose an organization", organizations.length, organizations.slice(0, 6).map(org => ({ title: cardTitle(org.name || org.id) })))
      : statusGlance("Eventbrite organizations", message),
  };
}

const eventTimeSchema = z.object({ local: z.string(), timezone: z.string().optional(), utc: z.string().optional() }).passthrough();
const eventSchema = z.object({
  id: requiredText,
  name: z.object({ text: z.string().nullish() }).passthrough().nullish(),
  summary: z.string().nullish(),
  description: z.object({ text: z.string().nullish() }).passthrough().nullish(),
  status: requiredText,
  start: eventTimeSchema.nullish(),
  end: eventTimeSchema.nullish(),
  url: z.string().nullish(),
  online_event: z.boolean().optional(),
  is_reserved_seating: z.boolean().optional(),
  listed: z.boolean().optional(),
  venue_id: z.string().nullish(),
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

// Same wording as the create/update cards, e.g. "Thu, Dec 10, 6:00 – 7:00 PM CST".
function eventWhen(start?: z.infer<typeof eventTimeSchema> | null, end?: z.infer<typeof eventTimeSchema> | null) {
  const timezone = start?.timezone ?? end?.timezone;
  const from = start?.utc ?? end?.utc;
  if (timezone && from) {
    try { return cardText(timePreview(from, end?.utc ?? from, timezone)); } catch { /* fall back to Eventbrite's local text */ }
  }
  const [a, b] = [start && localTime(start), end && localTime(end)];
  return [a && b ? `${a} – ${b}` : a ?? b, timezone].filter(Boolean).join(" ") || undefined;
}

async function listEventPage({ organization_id, status, time_filter, continuation, order_by = "start_asc" }: z.infer<typeof listEventsSchema> & { organization_id: string; order_by?: "start_asc" | "start_desc" }) {
  return readPage(await executeAction("EVENTBRITE_LIST_ORGANIZATION_EVENTS", {
    organization_id, status, time_filter, order_by, page_size: 20,
    ...(continuation === undefined ? {} : { continuation }),
  }), "events", eventSchema);
}

async function listEvents(input: z.infer<typeof listEventsSchema>): Promise<ToolOutput> {
  const resolved = await resolveOrganization(input.organization_id, input.change_organization);
  if (resolved.organizations) return organizationChoices(resolved.organizations);

  const page = await listEventPage({ ...input, organization_id: resolved.organizationId });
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
        subtitle: eventWhen(event.start, event.end),
        badge: { text: eventStatus(event.status) },
      })))
      : statusGlance("Eventbrite events", message),
  };
}

const normalizeName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

// Newest first so the 10-page cap covers upcoming events in large organizations.
async function findEvent({ name, organization_id, change_organization }: z.infer<typeof findEventSchema>) {
  const resolved = await resolveOrganization(organization_id, change_organization);
  if (resolved.organizations) return organizationChoices(resolved.organizations).data;

  const query = normalizeName(name);
  const exact: { event_id: string; event_name: string; start: string | null; status: string }[] = [];
  const contains: typeof exact = [];
  let continuation: string | undefined;
  for (let index = 0; index < 10; index++) {
    const page = await listEventPage({ organization_id: resolved.organizationId, status: "all", time_filter: "all", continuation, order_by: "start_desc" });
    for (const event of page.records) {
      const event_name = event.name?.text;
      if (!event_name) continue;
      const candidate = normalizeName(event_name);
      if (!candidate.includes(query)) continue;
      const matches = candidate === query ? exact : contains;
      matches.push({ event_id: event.id, event_name, start: event.start?.local ?? null, status: event.status });
    }
    if (!page.next_continuation) break;
    continuation = page.next_continuation;
  }

  const events = [...exact, ...contains].slice(0, 10);
  const message = events.length === 0 ? `No Eventbrite event matches '${name}'. Use list_events to browse.`
    : events.length === 1 ? "Found 1 matching event." : `Found ${events.length} matching events; ask the user which one.`;
  return { events, message };
}

async function fetchEvent(eventId: string) {
  return parseResponse(eventSchema, readPayload(await executeAction("EVENTBRITE_GET_EVENT", {
    event_id: eventId, expand: "venue,ticket_classes",
  })));
}

// Link-only panel. VoiceOS drops widgets under 60px tall and opens the URL itself.
function eventLinks(viewUrl: string | null | undefined, editUrl?: string) {
  const view = viewUrl?.startsWith("https://") ? viewUrl : undefined;
  const url = view || editUrl;
  if (!url) return [];
  const label = view ? "View on Eventbrite" : "Edit on Eventbrite";
  const html = `<!doctype html><meta charset="utf-8"><style>
:root{--link:#7eafff}html[data-theme=light]{--link:#205db2}
html,body{height:100%}body{margin:0;padding:0 14px;display:flex;align-items:center;gap:12px;background:transparent;
  font:13px/18px -apple-system,BlinkMacSystemFont,system-ui,sans-serif}
button{cursor:pointer;color:var(--link);border:0;background:transparent;font:inherit;font-weight:500;padding:0}
button:hover{text-decoration:underline}button:disabled{opacity:.5;cursor:default}
</style><button id="url" disabled>${label} ↗</button>${view && editUrl ? '<button id="editUrl" disabled>Edit on Eventbrite ↗</button>' : ''}<script>
addEventListener('message',event=>{if(event.source!==parent||event.data?.type!=='voiceos:init')return;
  document.documentElement.dataset.theme=event.data.theme?.mode??'dark';
  for(const button of document.querySelectorAll('button')){
    const link=event.data.data?.[button.id];
    button.disabled=typeof link!=='string';
    button.onclick=()=>parent.postMessage({type:'voiceos:openUrl',url:link},'*');
  }
});
</script>`;
  return [{ type: "widget", label, height: 60, html, data: { url, editUrl: view ? editUrl : undefined } }];
}

function eventEditLink(id: string) {
  return `https://www.eventbrite.com/manage/events/${encodeURIComponent(id)}/details`;
}

function venueTba(event: z.infer<typeof eventSchema>) {
  return !event.online_event && !event.venue?.name?.trim() && !event.venue?.address?.localized_address_display?.trim() && !event.venue_id;
}

async function getEvent(eventId: string): Promise<ToolOutput> {
  const event = await fetchEvent(eventId);
  const title = event.name?.text || "Eventbrite event";
  const when = eventWhen(event.start, event.end);
  const venue = [event.venue?.name, event.venue?.address?.localized_address_display].filter(Boolean).join(" · ");
  const edit_url = venueTba(event) ? eventEditLink(event.id) : undefined;
  const classCount = event.ticket_classes?.length;
  const tickets = [
    classCount === undefined ? undefined : classCount ? `${classCount} ticket ${classCount === 1 ? "class" : "classes"}` : "No ticket classes yet",
    event.capacity ? `Capacity ${event.capacity}` : undefined,
  ].filter(Boolean).join(" · ");
  return {
    data: { event, edit_url, message: `Retrieved ${title}.${edit_url ? ` Edit on Eventbrite: ${edit_url}` : ""}` },
    blocks: [
      { type: "header", title: cardTitle(title), trailing: eventStatus(event.status) },
      { type: "keyValue", pairs: [
        ["When", when ?? "Time unavailable"],
        ["Where", event.online_event ? "Online" : cardText(venue) || "To be announced"],
        ["Tickets", tickets || "Ticket details unavailable"],
        ...(event.listed === undefined ? [] : [["Visibility", event.listed ? "Listed publicly" : "Unlisted"]]),
        ["Description", cardText(event.summary || event.description?.text || "")],
      ] },
      ...eventLinks(event.url, edit_url),
    ],
  };
}

async function readAggregatePages<T>(slug: string, args: Record<string, unknown>, key: string, row: z.ZodType<T, z.ZodTypeDef, unknown>) {
  const records: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  let total: number | null = null;
  for (let i = 0; i < 20; i++) {
    const raw = await executeAction(slug, { ...args, ...(cursor && { continuation: cursor }) });
    const page = readPage(raw, key, row, cursor ?? undefined);
    if (i === 0) total = page.total;
    records.push(...page.records);
    cursor = page.next_continuation;
    if (!cursor) return { total, records, complete: true };
    if (seen.has(cursor)) throw new Error(`Eventbrite repeated a page of ${key}.`);
    seen.add(cursor);
  }
  return { total, records, complete: false };
}

const attendeeSchema = z.object({
  checked_in: z.boolean(),
  profile: z.object({
    name: z.string().nullish(), first_name: z.string().nullish(), last_name: z.string().nullish(),
  }).nullish(),
});

function findAttendees(records: z.infer<typeof attendeeSchema>[], query: string, complete: boolean) {
  const search = normalizeName(query);
  const matches = [];
  for (const { profile, checked_in } of records) {
    const name = profile?.name?.trim() || [profile?.first_name, profile?.last_name].filter(Boolean).join(" ").trim();
    // Eventbrite may use an email as a display name. Never return it as a match.
    if (!name || name.includes("@")) {
      complete = false;
      continue;
    }
    const full = normalizeName(name);
    const first = normalizeName(profile?.first_name || full.split(" ")[0]);
    if (search === first || search === full) matches.push({ name, checked_in });
  }
  return { matches, matches_complete: complete };
}

async function getAttendees({ event_id, event_name, status, name }: z.infer<typeof attendeesSchema>): Promise<ToolOutput> {
  const { total, records, complete } = await readAggregatePages("EVENTBRITE_LIST_EVENT_ATTENDEES", {
    event_id, ...(status && status !== "all" ? { status } : {}),
  }, "attendees", attendeeSchema);
  const eventName = event_name ?? (await fetchEvent(event_id)).name?.text;
  const checkedIn = records.filter(attendee => attendee.checked_in).length;
  const registrationCount = total === null ? "Attendee total unavailable" : `${total} ${total === 1 ? "attendee" : "attendees"} in total`;
  const message = `${registrationCount}; ${complete ? "" : "at least "}${checkedIn} checked in.`;
  return {
    data: { total, checked_in: checkedIn, checked_in_complete: complete, message,
      ...(name && findAttendees(records, name, complete)) },
    blocks: [
      { type: "header", title: `${fit(cardText(eventName || "Untitled event"), 48)} · Attendees` },
      { type: "stats", items: [
        { label: "Total attendees", value: String(total ?? "Unavailable") },
        { label: "Checked in", value: complete ? String(checkedIn) : `≥ ${checkedIn}` },
      ] },
    ],
  };
}

const ticketClassSchema = z.object({
  id: requiredText, name: requiredText,
  free: z.boolean(), donation: z.boolean(), hidden: z.boolean(),
  description: z.string().nullish(),
  cost: z.object({ display: z.string().optional(), value: z.number().int().nonnegative().optional() }).nullish(),
  quantity_sold: z.number().int().nonnegative(), quantity_total: z.number().int().nonnegative(),
  on_sale_status: z.string().nullish(),
  sales_start: z.string().datetime({ offset: true, local: true }).nullish(),
  sales_end: z.string().datetime({ offset: true, local: true }).nullish(),
  minimum_quantity: z.number().int().nullish(), maximum_quantity: z.number().int().nullish(),
});

function ticketUtc(value: string) {
  return /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`;
}

async function fetchTicketClasses(event_id: string) {
  const records: z.infer<typeof ticketClassSchema>[] = [];
  const seen = new Set<string>();
  let continuation: string | null = null;
  do {
    const page = readPage(await executeAction("EVENTBRITE_LIST_TICKET_CLASSES", {
      event_id, ...(continuation ? { continuation } : {}),
    }), "ticket_classes", ticketClassSchema);
    records.push(...page.records);
    continuation = page.next_continuation;
    if (continuation && seen.has(continuation)) throw new Error("Eventbrite repeated a ticket class page.");
    if (continuation) seen.add(continuation);
  } while (continuation);
  return records;
}

function ticketType(ticket: z.infer<typeof ticketClassSchema>) {
  return ticket.donation ? "Donation" : ticket.free ? "Free" : "Paid";
}

function ticketSaleState(ticket: z.infer<typeof ticketClassSchema>, localStart: string | null) {
  const upcoming = localStart ? `Sales start ${localStart}` : "Sales not started";
  switch (ticket.on_sale_status?.toUpperCase()) {
    case "AVAILABLE":
    case "ON_SALE": return "On sale";
    case "SOLD_OUT": return "Sold out";
    case "NOT_YET_ON_SALE":
    case "UNAVAILABLE_BEFORE_START": return upcoming;
    case "SALES_ENDED":
    case "UNAVAILABLE_AFTER_END": return "Sales ended";
  }
  if (ticket.quantity_total > 0 && ticket.quantity_sold >= ticket.quantity_total) return "Sold out";
  if (ticket.sales_end && Date.parse(ticketUtc(ticket.sales_end)) <= Date.now()) return "Sales ended";
  if (ticket.sales_start && Date.parse(ticketUtc(ticket.sales_start)) > Date.now()) return upcoming;
  return "On sale";
}

async function listTicketClasses({ event_id, event_name }: z.infer<typeof eventTargetSchema>): Promise<ToolOutput> {
  const event = await requireMatchingEvent(event_id, event_name);
  const title = cardTitle(event.name?.text || event_name);
  const timezone = event.start?.timezone ?? event.end?.timezone ?? "UTC";
  const formatSaleTime = (value?: string | null) => {
    if (!value) return null;
    const utc = ticketUtc(value);
    return timePreview(utc, utc, timezone);
  };
  const ticket_classes = (await fetchTicketClasses(event_id)).map(ticket => {
    const type = ticketType(ticket).toLowerCase();
    const sold = ticket.quantity_sold;
    const total = ticket.quantity_total;
    const start = formatSaleTime(ticket.sales_start);
    return {
      id: ticket.id, name: ticket.name, type, price: type === "paid" ? ticket.cost?.display ?? null : null,
      // Eventbrite reports draft-event tickets as available, but nobody can buy them until the event is published.
      quantity_sold: sold, sale_state: event.status === "draft" ? "Not on sale (draft)" : ticketSaleState(ticket, start), sold, total, remaining: Math.max(0, total - sold), on_sale_status: ticket.on_sale_status ?? null,
      sales_start: start, sales_end: formatSaleTime(ticket.sales_end),
      minimum_quantity: ticket.minimum_quantity ?? null, maximum_quantity: ticket.maximum_quantity ?? null,
      hidden: ticket.hidden,
    };
  });
  const count = ticket_classes.length;
  const message = count ? `Found ${count} ticket ${count === 1 ? "class" : "classes"}.` : "No ticket classes yet.";
  return {
    data: { event_id, ticket_classes, message },
    blocks: count ? [
      { type: "header", title },
      { type: "keyValue", pairs: ticket_classes.slice(0, 5).map(ticket => {
        const name = cardText(ticket.name);
        const label = ticket.hidden ? `${fit(name, 23)} (Hidden)` : name;
        const price = ticket.type === "free" ? "Free" : ticket.type === "donation" ? "Donation" : ticket.price ?? "Price unavailable";
        return [label, `${ticket.sale_state} · ${ticket.sold}/${ticket.total} sold · ${price}`];
      }) },
    ] : statusGlance(title, message),
  };
}

const moneySchema = z.object({ currency: z.string().regex(/^[A-Z]{3}$/), value: z.number().int() });
const orderSchema = z.object({
  costs: z.object({ gross: moneySchema.nullish() }).nullish(),
});

function orderAmount(currency: string, value: number) {
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency });
  return format.format(value / 10 ** format.resolvedOptions().maximumFractionDigits);
}

function orderGross(orders: z.infer<typeof orderSchema>[]) {
  const totals = new Map<string, number>();
  for (const order of orders) {
    const gross = order.costs?.gross;
    if (!gross) return "Unavailable";
    const { currency, value } = gross;
    totals.set(currency, (totals.get(currency) ?? 0) + value);
  }
  return Array.from(totals, ([currency, value]) => orderAmount(currency, value)).join(" · ") || "—";
}

async function getOrders({ event_id, status }: z.infer<typeof ordersSchema>): Promise<ToolOutput> {
  const { total, records, complete } = await readAggregatePages("EVENTBRITE_LIST_EVENT_ORDERS", {
    event_id, status: status === "all" ? "both" : status,
  }, "orders", orderSchema);
  const gross = !complete && !records.length ? "0" : orderGross(records);
  const lowerBound = !complete && gross !== "Unavailable";
  const orderCount = total === null ? "Order total unavailable." : `${total} ${total === 1 ? "order" : "orders"} in total.`;
  const message = `${orderCount} Gross: ${lowerBound ? "at least " : ""}${gross}.`;
  return {
    data: { total, gross, gross_complete: complete && gross !== "Unavailable", message },
    blocks: [
      { type: "header", title: "Eventbrite orders" },
      { type: "stats", items: [
        { label: "Total orders", value: String(total ?? "Unavailable") },
        { label: "Total", value: lowerBound ? `≥ ${gross}` : gross },
      ] },
    ],
  };
}

server.registerTool("list_events", {
  title: "List Eventbrite events",
  description: "Use when the user asks to browse Eventbrite events. Use change_organization only when the user asks for another organization. Otherwise reuse the saved choice. If the result lists organizations, ask which one to use and pass its organization_id. For the next page, reuse the filters and organization_id with next_continuation as continuation.",
  inputSchema: listEventsSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, (input, extra) => withFeedback("List Eventbrite events", "read", extra, () => listEvents(input)));

server.registerTool("find_event", {
  title: "Find Eventbrite event",
  description: "Use this silent lookup to get event_id and event_name by name before calling any per-event tool. If several events match, ask which one. Use change_organization only when the user asks for another organization. Otherwise reuse the saved choice. If the result lists organizations, ask which one to use and search again with its organization_id.",
  inputSchema: findEventSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, input => prepareOutput(() => findEvent(input)));

server.registerTool("get_event", {
  title: "Get Eventbrite event",
  description: "Use when the user asks for Eventbrite event details, venue, capacity, or ticket classes. Call find_event to find the event_id when the user names the event.",
  inputSchema: eventIdSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, ({ event_id }, extra) => withFeedback("Get Eventbrite event", "read", extra, () => getEvent(event_id)));

server.registerTool("get_attendees", {
  title: "Get Eventbrite attendees",
  description: "For 'Did Sarah check in?' or 'Is Sarah registered?', pass the person's first or full name in name. Answer by voice using matches. Ask for clarification for multiple matches. If matches_complete is false, explain the search was incomplete and never conclude someone is absent. For attendance totals omit name. Never display names or list attendees. Always get fresh data. Pass event_id and event_name from find_event.",
  inputSchema: attendeesSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, (input, extra) => withFeedback("Get Eventbrite attendees", "read", extra, () => getAttendees(input),
  input.event_name ? `get attendees for ${input.event_name}` : undefined));

server.registerTool("list_ticket_classes", {
  title: "List Eventbrite ticket classes",
  description: "Read ticket classes for questions like what tickets are available or how many VIP tickets are left. Call find_event to find the event_id and event_name. Returns ticket class IDs and names for update_ticket_class.",
  inputSchema: eventTargetSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, (input, extra) => withFeedback("List Eventbrite ticket classes", "read", extra, () => listTicketClasses(input),
  `list tickets for ${input.event_name}`));

server.registerTool("get_orders", {
  title: "Get Eventbrite orders",
  description: "Use only for order counts and gross sales. For registration or check-in questions about a person, call get_attendees with their name. Always fetch fresh totals. For buyer details or individual orders, direct the user to Eventbrite. Use find_event to resolve named events.",
  inputSchema: ordersSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, (input, extra) => withFeedback("Get Eventbrite orders", "read", extra, () => getOrders(input)));

const currencyCode = z.string().regex(/^[A-Z]{3}$/);
// Confirmation-card text fields can submit "" for untouched fields and strings for numbers.
const blank = (value: unknown) => value === "" || value === null ? undefined : value;
const cardNumber = (value: unknown) => {
  const raw = blank(value);
  return typeof raw === "string" && raw.trim() && Number.isFinite(Number(raw)) ? Number(raw) : raw;
};
const editedText = () => z.preprocess(blank, z.string().min(1).optional());
const prepareCreateEventSchema = z.object({
  name: z.string().min(1),
  start: z.string().min(1),
  end: z.string().min(1),
  timezone: z.string().min(1),
  description: editedText(),
  online_event: z.boolean().default(false),
  currency: z.preprocess(blank, currencyCode.default("USD")),
  listed: z.boolean().default(true),
  organization_id: requiredText.optional(),
  change_organization: z.boolean().optional(),
}).strict();
const prepareUpdateEventSchema = z.object({
  replaces_draft_id: z.string().min(1).optional(),
  start_fresh: z.boolean().optional(),
  event_id: z.string().min(1).optional(),
  event_name: z.string().min(1).optional(),
  name: editedText(),
  description: editedText(),
  start: editedText(),
  end: editedText(),
  timezone: editedText(),
  online_event: z.boolean().optional(),
  listed: z.boolean().optional(),
  capacity: z.preprocess(cardNumber, z.number().int().min(1).optional()),
});
// Preserve added or missing preview rows so the draft comparison can reject them.
const createEventSchema = z.object({
  draft_id: z.string().min(1),
  preview: z.object({ when: z.string(), format: z.string(), visibility: z.string(), currency: z.string() }).partial().passthrough(),
  name: z.string().min(1),
  description: editedText(),
}).strict();
const updateEventSchema = z.object({
  draft_id: z.string().min(1),
  preview: z.object({
    event: z.string(), name: z.string(), description: z.string(), when: z.string(),
    format: z.string(), visibility: z.string(), capacity: z.string(), capacityWarning: z.string(), timeWarning: z.string(),
    previousWhen: z.string(),
  }).partial().passthrough(),
}).strict();
const ticketClassFields = z.object({
  name: z.string().min(1),
  quantity_total: z.number().int().positive(),
  type: z.enum(["Free", "Paid", "Donation"]),
  price: z.number().finite().nonnegative().optional(),
  sales_start: z.string().min(1).optional(),
  sales_end: z.string().min(1).optional(),
  minimum_quantity: z.number().int().positive().optional(),
  maximum_quantity: z.number().int().positive().optional(),
});
const createTicketClassSchema = eventTargetSchema.extend({ ...ticketClassFields.shape, description: editedText() }).strict();
const updateTicketClassSchema = eventTargetSchema.extend({
  ...ticketClassFields.partial().shape,
  ticket_class_id: ticketClassIdSchema,
  ticket_class_name: z.string().min(1),
  description: z.string().min(1).optional(),
  visibility: z.enum(["Visible", "Hidden"]).optional(),
}).strict();
// Preserve added or missing preview rows so the draft comparison can reject them.
const confirmTicketCreateSchema = z.object({
  draft_id: z.string().min(1),
  preview: z.object({
    event: z.string(), type: z.string(), quantity: z.string(), price: z.string(), sales_start: z.string(), sales_end: z.string(),
    minimum_quantity: z.string(), maximum_quantity: z.string(),
  }).partial().passthrough(),
  name: z.string().min(1),
  description: editedText(),
}).strict();
const confirmTicketUpdateSchema = z.object({
  draft_id: z.string().min(1),
  preview: z.object({
    event: z.string(), ticket: z.string(), name: z.string(), description: z.string(), type: z.string(), price: z.string(),
    quantity: z.string(), sales_start: z.string(), sales_end: z.string(), minimum_quantity: z.string(),
    maximum_quantity: z.string(), visibility: z.string(), sold: z.string(),
  }).partial().passthrough(),
}).strict();

async function requireMatchingEvent(eventId: string, eventName: string) {
  const event = await fetchEvent(eventId);
  const expected = normalizeName(eventName);
  if (!expected || event.id !== eventId || normalizeName(event.name?.text ?? "") !== expected) {
    throw new CardError("The Eventbrite event no longer matches the confirmed name. Re-check the event with find_event before trying again.", "Event name changed. Check the event again.");
  }
  return event;
}

function htmlText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function eventDescription(text: string) {
  return { html: htmlText(text).replace(/\r\n|[\r\n]/g, "<br>") };
}

function timezoneOffsetFormat(timezone: string | undefined) {
  if (!timezone) throw new Error("Specify the event's IANA timezone, such as America/New_York.");
  try {
    if (/^[A-Za-z]/.test(timezone)) return new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "longOffset" });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  throw new Error("Enter a valid IANA timezone, such as America/New_York.");
}

function utcString(epoch: number) {
  return new Date(epoch).toISOString().replace(".000Z", "Z");
}

function localTimestamp(value: string) {
  const readable = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), (\d{4}) (1[0-2]|[1-9]):([0-5]\d) (AM|PM)$/.exec(value);
  if (!readable) return value;
  const [, month, day, year, hour, minute, period] = readable;
  const monthNumber = "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(month) / 3 + 1;
  const hours = Number(hour) % 12 + (period === "PM" ? 12 : 0);
  return `${year}-${String(monthNumber).padStart(2, "0")}-${day.padStart(2, "0")}T${String(hours).padStart(2, "0")}:${minute}`;
}

function eventTime(value: string, timezone: string | undefined, invalidDateMessage = "Enter event times as valid local dates like Dec 20, 2026 7:00 PM or YYYY-MM-DDTHH:mm.") {
  const local = localTimestamp(value);
  const timestamp = Date.parse(`${local}:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) ||
      !Number.isFinite(timestamp) || utcString(timestamp).slice(0, 16) !== local) {
    throw new Error(invalidDateMessage);
  }

  const format = timezoneOffsetFormat(timezone);
  const offsetAt = (epoch: number) => {
    const offset = format.formatToParts(epoch).find(part => part.type === "timeZoneName")!.value;
    if (offset === "GMT") return 0;
    const [, sign, hours, minutes, seconds] = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(offset)!;
    return (sign === "-" ? -1 : 1) * (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds ?? 0)) * 1000;
  };
  // Sample both sides of a transition, then confirm each candidate with its actual offset.
  const offsets = new Set([-86400000, 0, 86400000].map(delta => offsetAt(timestamp + delta)));
  const matches = [...offsets].filter(offset => offsetAt(timestamp - offset) === offset);
  if (matches.length !== 1) {
    throw new Error(matches.length === 0
      ? "This local event time does not exist in the selected timezone. Choose a different time."
      : "This local event time occurs twice in the selected timezone. Choose an unambiguous time.");
  }
  return { timezone: timezone!, utc: utcString(timestamp - matches[0]) };
}

// Eventbrite already applied the write, so an odd response shape must not read as failure (a retry would duplicate it).
function written<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, raw: unknown) {
  const payload = readPayload(raw);
  const parsed = schema.safeParse(payload);
  if (!parsed.success) console.error("Unexpected Eventbrite write response shape:", parsed.error.message);
  return { record: parsed.success ? parsed.data : undefined, payload };
}

function validateEventRange(start: string, end: string) {
  if (Date.parse(end) <= Date.parse(start)) throw new Error("The event end must be after its start.");
}

type EventTime = ReturnType<typeof eventTime>;
type EventChanges = { name?: string; description?: string; capacity?: number; start?: EventTime; end?: EventTime; online_event?: boolean; listed?: boolean };
type PreservedTimes = Partial<Record<"start" | "end", { utc: string; timezone?: string }>>;
type UpdateRequest = Omit<z.infer<typeof prepareUpdateEventSchema>, "replaces_draft_id" | "start_fresh">;
type EventDraft =
  | { kind: StatusAction; event_id: string; event_name: string }
  | { kind: "create"; organizationId: string; start: EventTime; end: EventTime; online_event: boolean; currency: string; listed: boolean }
  | { kind: "update"; event_id: string; event_name: string; changes: EventChanges; timeFields: string[];
      preservedTimes: PreservedTimes; request: UpdateRequest }
  | { kind: "ticket_create"; event_id: string; fields: Record<string, unknown>; summary: string; details: string }
  | { kind: "ticket_update"; event_id: string; ticket_class_id: string; ticket_name: string; fields: Record<string, unknown>;
      details: string[]; buyersNote: string };
type StoredDraft = EventDraft & { preview: Record<string, string>; created: number; expires: number };

const eventDrafts = new Map<string, StoredDraft>();
const draftTools: Record<EventDraft["kind"], string> = {
  publish: "publish_event", unpublish: "unpublish_event", cancel: "cancel_event", create: "create_event", update: "update_event",
  ticket_create: "create_ticket_class", ticket_update: "update_ticket_class",
};
function eventDraftError(kind: EventDraft["kind"]) {
  return new Error(`The ${kind.startsWith("ticket") ? "ticket" : "event"} preview changed, expired, or was already used. Call ${draftTools[kind]} again.`);
}

function saveEventDraft(draft: EventDraft, preview: Record<string, string>) {
  const now = Date.now();
  for (const [id, entry] of eventDrafts) {
    if (entry.expires <= now || (draft.kind === "create" && entry.kind === "create")) eventDrafts.delete(id);
  }
  const draft_id = randomUUID();
  eventDrafts.set(draft_id, { ...draft, preview, created: now, expires: now + 15 * 60_000 });
  return { draft_id, preview };
}

function takeEventDraft<K extends EventDraft["kind"]>(id: string, kind: K, preview: unknown) {
  const draft = eventDrafts.get(id);
  if (!draft || draft.kind !== kind || draft.expires <= Date.now() || !isDeepStrictEqual(draft.preview, preview)) {
    throw eventDraftError(kind);
  }
  eventDrafts.delete(id);
  return draft as StoredDraft & { kind: K };
}

function timePreview(startUtc: string, endUtc: string, timeZone: string) {
  const start = new Date(startUtc);
  const end = new Date(endUtc);
  const year = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" });
  const currentYear = year.format(Date.now());
  const showYear = year.format(start) !== currentYear || year.format(end) !== currentYear;
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
    ...(showYear ? { year: "numeric" } : {}),
  });
  // ICU versions differ on "Dec 4 at 6:00 PM" vs "Dec 4, 6:00 PM"; always use the comma like event ranges.
  const range = format.formatRange(start, end).replace(/\s/g, " ").replace(" at ", ", ");
  const zone = (date: Date) => format.formatToParts(date).find(part => part.type === "timeZoneName")?.value;
  const startZone = zone(start);
  // ICU can omit the start zone when the clocks change during a same-day range.
  if (startZone && startZone !== zone(end) &&
      !format.formatRangeToParts(start, end).some(part => part.type === "timeZoneName" && part.value === startZone)) {
    return `${range} (starts in ${startZone})`;
  }
  return range;
}

function eventFormat(online: boolean) {
  return online ? "Online" : "In person · venue to be announced";
}

function eventVisibility(listed: boolean) {
  return listed ? "Listed publicly" : "Unlisted";
}

async function prepareCreateEvent(input: z.infer<typeof prepareCreateEventSchema>) {
  const { organization_id, name, description, timezone, online_event, currency, listed } = input;
  const start = eventTime(input.start, timezone);
  const end = eventTime(input.end, timezone);
  validateEventRange(start.utc, end.utc);
  const resolved = await resolveOrganization(organization_id, input.change_organization);
  if (resolved.organizations) {
    const choice = organizationChoices(resolved.organizations);
    return { ...choice.data, _voiceos_glance: { blocks: fitGlance(choice.blocks) } };
  }

  const preview = {
    when: timePreview(start.utc, end.utc, timezone),
    format: eventFormat(online_event), visibility: eventVisibility(listed), currency,
  };
  const draft = saveEventDraft({
    kind: "create", organizationId: resolved.organizationId, start, end, online_event, currency, listed,
  }, preview);
  return { confirm_event_create_arguments: { ...draft, name, description } };
}

async function createEvent(input: z.infer<typeof createEventSchema>): Promise<ToolOutput> {
  const draft = takeEventDraft(input.draft_id, "create", input.preview);
  const { organizationId, start, end, online_event, currency, listed } = draft;
  const raw = await executeAction("EVENTBRITE_CREATE_EVENT", {
    organization_id: organizationId,
    event: {
      name: { html: htmlText(input.name) },
      start, end,
      ...(input.description === undefined ? {} : { description: eventDescription(input.description) }),
      online_event, currency, listed,
    },
  });
  const { record: event, payload } = written(eventSchema, raw);
  const id = z.object({ id: requiredText }).safeParse(payload);
  const edit_url = id.success ? eventEditLink(id.data.id) : undefined;
  const message = "Created an Eventbrite draft. Add a ticket class before publishing." +
    (!draft.online_event && edit_url ? ` Edit on Eventbrite: ${edit_url}` : "");
  return {
    data: { event: event ?? payload, edit_url, message },
    blocks: [
      { type: "header", title: cardTitle(event?.name?.text || input.name), trailing: "Draft" },
      { type: "keyValue", pairs: [
        ["When", draft.preview.when],
        ["Next", "Add a ticket class before publishing."],
      ] },
      ...eventLinks(undefined, edit_url),
    ],
  };
}

function existingEventUtc(time: z.infer<typeof eventTimeSchema> | null | undefined) {
  if (typeof time?.utc === "string" && Number.isFinite(Date.parse(time.utc))) return time.utc;
  throw new Error("Eventbrite did not provide the current event schedule. Re-check it before updating the time.");
}

// A spoken revision makes VoiceOS abort the paused turn, so the agent loses the open card's draft_id.
// Chain onto the newest unconfirmed card for the same event instead; the merged card shows every change.
const chainWindow = 10 * 60_000;

function pendingUpdateDraft(eventId: string | undefined) {
  const now = Date.now();
  let found: [string, StoredDraft & { kind: "update" }] | undefined;
  for (const [id, draft] of eventDrafts) {
    if (draft.kind === "update" && draft.event_id === eventId && draft.expires > now &&
        draft.created > now - chainWindow && (!found || draft.created >= found[1].created)) found = [id, draft];
  }
  return found;
}

function dropUpdateDrafts(eventId: string | undefined) {
  for (const [id, draft] of eventDrafts) if (draft.kind === "update" && draft.event_id === eventId) eventDrafts.delete(id);
}

async function prepareUpdateEvent({ replaces_draft_id, start_fresh, ...input }: z.infer<typeof prepareUpdateEventSchema>) {
  let request: UpdateRequest = input;
  if (start_fresh && !replaces_draft_id) dropUpdateDrafts(input.event_id);
  const chained = replaces_draft_id ? [replaces_draft_id, eventDrafts.get(replaces_draft_id)] as const
    : start_fresh ? undefined : pendingUpdateDraft(input.event_id);
  const priorId = chained?.[0];
  if (chained) {
    const prior = chained[1];
    if (!prior || prior.kind !== "update" || prior.expires <= Date.now()) {
      throw new Error("The pending event update is unavailable. Call update_event again without replaces_draft_id.");
    }
    if (input.event_id !== undefined && input.event_id !== prior.event_id) {
      throw new Error("Keep the same event when revising pending changes, or call update_event again without replaces_draft_id.");
    }
    const added = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    request = { ...prior.request, ...added, event_id: prior.event_id, event_name: prior.event_name };
  }
  const { event_id, event_name, name, description, start, end, timezone, online_event, listed, capacity } = request;
  if (!event_id || !event_name) throw new Error("Call find_event to find the event_id and current event_name.");
  const current = await requireMatchingEvent(event_id, event_name);
  if ([name, description, start, end, timezone, online_event, listed, capacity].every(value => value === undefined)) {
    throw new Error("Provide at least one event field to update.");
  }

  const changes: EventChanges = {};
  const preview: Record<string, string> = { event: event_name };
  if (name !== undefined) { changes.name = name; preview.name = fit(name, 64); }
  if (description !== undefined) { changes.description = description; preview.description = fit(description, 64); }
  const timeFields: string[] = [];
  const preservedTimes: PreservedTimes = {};
  if (start !== undefined || end !== undefined || timezone !== undefined) {
    const startZone = timezone ?? current.start?.timezone ?? current.end?.timezone;
    const endZone = timezone ?? current.end?.timezone ?? current.start?.timezone;
    const newStart = start === undefined ? undefined : eventTime(start, startZone);
    const newEnd = end === undefined ? undefined : eventTime(end, endZone);
    const startUtc = newStart?.utc ?? existingEventUtc(current.start);
    const endUtc = newEnd?.utc ?? existingEventUtc(current.end);
    validateEventRange(startUtc, endUtc);
    if (newStart) { changes.start = newStart; timeFields.push("start"); }
    if (newEnd) { changes.end = newEnd; timeFields.push("end"); }
    if (timezone !== undefined) {
      timeFields.push("timezone");
      if (!newStart && !newEnd) {
        timezoneOffsetFormat(timezone);
        changes.start = { timezone, utc: startUtc };
        changes.end = { timezone, utc: endUtc };
      }
    }
    if (!newStart) preservedTimes.start = { utc: startUtc, timezone: current.start?.timezone };
    if (!newEnd) preservedTimes.end = { utc: endUtc, timezone: current.end?.timezone };
    preview.when = timePreview(startUtc, endUtc, newStart?.timezone ?? newEnd?.timezone ?? timezone!);
    const previousWhen = eventWhen(current.start, current.end);
    if (previousWhen) preview.previousWhen = previousWhen;
  }
  if (online_event !== undefined) {
    changes.online_event = online_event;
    preview.format = eventFormat(online_event);
  }
  if (listed !== undefined) {
    changes.listed = listed;
    preview.visibility = eventVisibility(listed);
  }
  if (capacity !== undefined) { changes.capacity = capacity; preview.capacity = String(capacity); }

  const liveTimeChange = current.status.toLowerCase() === "live" && timeFields.length > 0;
  if (capacity !== undefined || liveTimeChange) {
    const expanded = z.array(z.object({ quantity_sold: z.number().int().nonnegative() })).safeParse(current.ticket_classes);
    const tickets = expanded.success ? expanded.data : await fetchTicketClasses(event_id);
    const sold = tickets.reduce((sum, ticket) => sum + ticket.quantity_sold, 0);
    const soldTickets = `${sold} ${sold === 1 ? "ticket" : "tickets"}`;
    if (capacity !== undefined && capacity < sold) preview.capacityWarning = `Capacity is below the ${soldTickets} already sold.`;
    if (liveTimeChange && sold) preview.timeWarning = `This event is live with ${soldTickets} sold. Ticket holders will see the new time.`;
  }

  const draft = saveEventDraft({ kind: "update", event_id, event_name, changes, timeFields, preservedTimes, request }, preview);
  if (priorId) eventDrafts.delete(priorId);
  return { confirm_event_update_arguments: draft };
}

async function updateEvent(input: z.infer<typeof updateEventSchema>): Promise<ToolOutput> {
  const { event_id, event_name, changes, timeFields, preservedTimes } = takeEventDraft(input.draft_id, "update", input.preview);
  dropUpdateDrafts(event_id); // leftover cards for this event must not chain into the next update
  const { name, description, capacity } = changes;
  const eventPatch = {
    ...(name === undefined ? {} : { name: { html: htmlText(name) } }),
    ...(description === undefined ? {} : { description: eventDescription(description) }),
    ...(changes.online_event === undefined ? {} : { online_event: changes.online_event }),
    ...(changes.listed === undefined ? {} : { listed: changes.listed }),
    ...(capacity === undefined ? {} : { capacity }),
  };
  const changed = [...Object.keys(eventPatch), ...timeFields];
  const current = await requireMatchingEvent(event_id, event_name);
  for (const field of ["start", "end"] as const) {
    const reviewed = preservedTimes[field];
    if (reviewed && (current[field]?.utc !== reviewed.utc || current[field]?.timezone !== reviewed.timezone)) {
      throw eventDraftError("update");
    }
  }

  const raw = await executeAction("EVENTBRITE_UPDATE_EVENT", {
    event_id,
    event: { ...eventPatch, ...(changes.start ? { start: changes.start } : {}), ...(changes.end ? { end: changes.end } : {}) },
  });
  const { record: event, payload } = written(eventSchema, raw);
  const labels = [
    ...(timeFields.length ? ["time"] : []),
    ...Object.keys(eventPatch).map(field => field === "online_event" ? "format" : field === "listed" ? "visibility" : field),
  ];
  const changeList = new Intl.ListFormat("en-US").format(labels);
  const message = `Updated Eventbrite event fields: ${changeList}.`;
  const summary = `Updated ${changeList}.`;
  const status = summary.length <= statusLimit ? summary : `Updated ${labels.slice(0, 2).join(", ")} +${labels.length - 2} more.`;
  const blocks = statusGlance(cardTitle(event?.name?.text || name || event_name), status);
  const pairs: [string, string][] = [];
  if (timeFields.length && event?.start && event.end) pairs.push(["When", eventWhen(event.start, event.end) ?? "Time unavailable"]);
  if (capacity !== undefined) pairs.push(["Capacity", String(capacity)]);
  if (pairs.length) blocks.push({ type: "keyValue", pairs });
  return { data: { event: event ?? payload, changed_fields: changed, message }, blocks };
}

async function prepareOutput(run: () => Promise<Record<string, unknown>>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await run()) }] };
  } catch (error) {
    const message = sanitizedError(error);
    return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: message, message }) }] };
  }
}

function ticketCurrencyScale(currency: unknown) {
  if (typeof currency !== "string" || !currencyCode.safeParse(currency).success) {
    throw new Error("Eventbrite did not provide the event currency. Re-check the event before setting a paid price.");
  }
  const digits = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
  return { scale: 10 ** digits, digits };
}

function ticketCost(price: number, currency: unknown) {
  const { scale, digits } = ticketCurrencyScale(currency);
  const amount = Math.round(price * scale);
  if (!Number.isSafeInteger(amount) || amount / scale !== price) {
    throw new Error(`Enter a price representable in ${currency} with at most ${digits} decimal places.`);
  }
  return `${currency},${amount}`;
}

function ticketPricing(type: z.infer<typeof createTicketClassSchema>["type"], price: number | undefined, currency: unknown) {
  if (type === "Donation") {
    if (price !== undefined) throw new Error("Donation tickets have no fixed price.");
    return { fields: { donation: true, free: false } };
  }
  if (type === "Free") {
    if (price) throw new Error("Free tickets can't have a price.");
    return { fields: { free: true } };
  }
  if (!price) throw new Error("Give a price for a paid ticket, or make it free.");
  const cost = ticketCost(price, currency);
  const display = new Intl.NumberFormat("en-US", { style: "currency", currency: String(currency) }).format(price);
  return { fields: { free: false, cost }, price: display };
}

async function requireTicketEvent(eventId: string, eventName: string) {
  validateTicketEventId(eventId);
  const event = await requireMatchingEvent(eventId, eventName);
  if (event.is_reserved_seating === true) {
    throw new Error("Tiered (reserved seating) events aren't supported. Manage their tickets on eventbrite.com.");
  }
  return event;
}

function validateTicketLimits(quantity: number, minimum?: number | null, maximum?: number | null) {
  if ((minimum ?? 1) > quantity || (maximum ?? 1) > quantity) {
    throw new Error("Per-order limits can't exceed the total ticket quantity.");
  }
  if (maximum != null && maximum < (minimum ?? 1)) {
    throw new Error("Maximum per order must be at least the minimum per order.");
  }
}

function ticketSalesTime(value: string | undefined, timezone: string | undefined) {
  if (value === undefined) return undefined;
  if (!timezone) {
    throw new Error("Eventbrite did not provide the event timezone. Set sales dates on eventbrite.com.");
  }
  return eventTime(value, timezone, "Enter sales dates as Dec 11, 2026 8:00 PM or YYYY-MM-DDTHH:mm in the event's local time.").utc;
}

function validateTicketSales(start: string | undefined, end: string | undefined, eventEnd: string | undefined) {
  const endTime = Date.parse(end ?? "");
  const eventEndTime = Date.parse(eventEnd ?? "");
  if (!Number.isFinite(endTime) || !Number.isFinite(eventEndTime)) {
    throw new Error("Eventbrite did not provide the event schedule. Re-check the event before setting ticket sales dates.");
  }
  if (start && Date.parse(start) >= endTime) throw new Error("Sales end must be after sales start.");
  if (endTime > eventEndTime) throw new Error("Sales end can't be after the event ends.");
}

function salesPreview(utc: string | undefined, timezone: string | undefined) {
  return utc && timezone ? timePreview(utc, utc, timezone) : undefined;
}

function withoutBlanks(rows: Record<string, string | undefined>) {
  return Object.fromEntries(Object.entries(rows).filter(([, value]) => value !== undefined)) as Record<string, string>;
}

async function prepareCreateTicketClass(input: z.infer<typeof createTicketClassSchema>) {
  const { event_id, event_name, name, description, type, price, quantity_total, minimum_quantity, maximum_quantity } = input;
  const event = await requireTicketEvent(event_id, event_name);
  const pricing = ticketPricing(type, price, event.currency);
  validateTicketLimits(quantity_total, minimum_quantity, maximum_quantity);
  const timezone = event.start?.timezone ?? event.end?.timezone;
  const sales_start = ticketSalesTime(input.sales_start, timezone);
  const sales_end = ticketSalesTime(input.sales_end, timezone) ?? event.start?.utc;
  validateTicketSales(sales_start, sales_end, event.end?.utc);

  const eventName = event.name?.text || event_name;
  const summary = [type.toLowerCase(), pricing.price, `${quantity_total} ${quantity_total === 1 ? "spot" : "spots"}`].filter(Boolean).join(", ");
  const details = [type, pricing.price, `${quantity_total} ${quantity_total === 1 ? "ticket" : "tickets"}`].filter(Boolean).join(" · ");
  const preview = withoutBlanks({
    event: eventName, type, quantity: String(quantity_total), price: pricing.price,
    sales_start: salesPreview(sales_start, timezone),
    sales_end: input.sales_end === undefined ? undefined : salesPreview(sales_end, timezone),
    minimum_quantity: minimum_quantity?.toString(), maximum_quantity: maximum_quantity?.toString(),
  });
  const draft = saveEventDraft({
    kind: "ticket_create", event_id, summary, details,
    fields: { ...pricing.fields, quantity_total, sales_start, sales_end, minimum_quantity, maximum_quantity },
  }, preview);
  return { confirm_ticket_create_arguments: { ...draft, name, ...(description === undefined ? {} : { description }) } };
}

async function createTicketClass(input: z.infer<typeof confirmTicketCreateSchema>): Promise<ToolOutput> {
  const draft = takeEventDraft(input.draft_id, "ticket_create", input.preview);
  const { name, description } = input;
  const ticket_class = await executeTicketRequest(draft.event_id, { ...draft.fields, name, description });
  const message = `Created the ${name} ticket class (${draft.summary}) for ${draft.preview.event}.`;
  const named = `${cardText(name)} ticket created: ${draft.details}`;
  const status = named.length <= statusLimit ? named : `Ticket created: ${draft.details}`;
  return { data: { event_id: draft.event_id, ticket_class, message }, blocks: statusGlance(cardTitle(name), status) };
}

function ticketPrice(ticket: { cost?: { display?: string | null } | null }, type: string) {
  return type === "Paid" ? ticket.cost?.display ?? undefined : type;
}

async function prepareUpdateTicketClass(input: z.infer<typeof updateTicketClassSchema>) {
  const { event_id, event_name, ticket_class_id, ticket_class_name, visibility } = input;
  const event = await requireTicketEvent(event_id, event_name);
  const ticket = (await fetchTicketClasses(event_id)).find(ticket => ticket.id === ticket_class_id);
  if (!ticket) throw new Error("The Eventbrite ticket class was not found. Call list_ticket_classes again.");
  if (normalizeName(ticket.name) !== normalizeName(ticket_class_name)) {
    throw new CardError("The Eventbrite ticket class no longer matches the confirmed name. Call list_ticket_classes again.", "Ticket name changed. Check the class again.");
  }

  const fields: Record<string, unknown> = {};
  const details: string[] = [];
  const preview: Record<string, string> = { event: event.name?.text || event_name, ticket: ticket.name };
  for (const [field, label] of [
    ["name", "name"], ["description", "description"], ["quantity_total", "quantity"],
    ["minimum_quantity", "min per order"], ["maximum_quantity", "max per order"],
  ] as const) {
    const value = input[field];
    const current = field === "description" ? ticket.description ?? "" : ticket[field];
    if (value === undefined || value === current) continue;
    fields[field] = value;
    details.push(field === "description" ? "description changed" : `${label} ${value}`);
    const key = field === "quantity_total" ? "quantity" : field;
    preview[key] = field === "description" ? fit(String(value), 64) : `${current ?? "None"} → ${value}`;
  }

  const currentType = ticketType(ticket);
  const type = input.type ?? currentType;
  const quantity = input.quantity_total ?? ticket.quantity_total;
  let pricingChanged = false;
  if (input.type !== undefined || input.price !== undefined) {
    const currentValue = ticket.cost?.value;
    const price = input.price ?? (type === "Paid" && currentType === "Paid" && currentValue !== undefined
      ? currentValue / ticketCurrencyScale(event.currency).scale : undefined);
    const pricing = ticketPricing(type, price, event.currency);
    const typeChanged = type !== currentType;
    const priceChanged = type === "Paid" && (typeChanged || pricing.fields.cost !== `${event.currency},${currentValue}`);
    pricingChanged = typeChanged || priceChanged;
    if (pricingChanged) {
      Object.assign(fields, pricing.fields);
      // Eventbrite retains paid costs and requires a quantity when leaving the donation type.
      if (currentType === "Paid" && typeChanged) fields.cost = ticketCost(0, event.currency);
      if (currentType === "Donation" && typeChanged) {
        fields.donation = false;
        fields.quantity_total = quantity;
      }
      if (typeChanged) {
        details.push(`type ${type.toLowerCase()}`);
        preview.type = `${currentType} → ${type}`;
      }
      if (priceChanged) {
        details.push(`price ${pricing.price}`);
        const before = currentType === "Paid" ? ticketPrice(ticket, currentType) : undefined;
        preview.price = before ? `${before} → ${pricing.price}` : pricing.price!;
      }
    }
  }

  const timezone = event.start?.timezone ?? event.end?.timezone;
  const start = ticketSalesTime(input.sales_start, timezone);
  const end = ticketSalesTime(input.sales_end, timezone);
  const currentStart = ticket.sales_start ? ticketUtc(ticket.sales_start) : undefined;
  const currentEnd = ticket.sales_end ? ticketUtc(ticket.sales_end) : undefined;
  if (start !== undefined && Date.parse(start) !== Date.parse(currentStart ?? "")) {
    fields.sales_start = start;
    details.push(`sales start ${input.sales_start}`);
    preview.sales_start = `${salesPreview(currentStart, timezone) ?? "Not set"} → ${salesPreview(start, timezone)}`;
  }
  if (end !== undefined && Date.parse(end) !== Date.parse(currentEnd ?? "")) {
    fields.sales_end = end;
    details.push(`sales end ${input.sales_end}`);
    preview.sales_end = `${salesPreview(currentEnd, timezone) ?? "Not set"} → ${salesPreview(end, timezone)}`;
  }
  if (visibility !== undefined && (visibility === "Hidden") !== ticket.hidden) {
    fields.hidden = visibility === "Hidden";
    details.push(visibility.toLowerCase());
    preview.visibility = `${ticket.hidden ? "Hidden" : "Visible"} → ${visibility}`;
  }
  if (!details.length) throw new Error("Nothing to change.");

  if (quantity < ticket.quantity_sold) throw new Error(`${ticket.quantity_sold} tickets are already sold; quantity can't go below that.`);
  validateTicketLimits(quantity, input.minimum_quantity ?? ticket.minimum_quantity, input.maximum_quantity ?? ticket.maximum_quantity);
  if (start !== undefined || end !== undefined) {
    validateTicketSales(start ?? currentStart, end ?? currentEnd ?? event.start?.utc, event.end?.utc);
  }

  if (ticket.quantity_sold > 0) preview.sold = String(ticket.quantity_sold);
  const buyersNote = ticket.quantity_sold > 0 && pricingChanged ? " Existing buyers keep what they paid." : "";
  const draft = saveEventDraft({
    kind: "ticket_update", event_id, ticket_class_id, ticket_name: ticket.name, fields, details, buyersNote,
  }, preview);
  return { confirm_ticket_update_arguments: draft };
}

async function updateTicketClass(input: z.infer<typeof confirmTicketUpdateSchema>): Promise<ToolOutput> {
  const draft = takeEventDraft(input.draft_id, "ticket_update", input.preview);
  const { details } = draft;
  const ticket_class = await executeTicketRequest(draft.event_id, draft.fields, draft.ticket_class_id);
  const message = `Updated ${draft.ticket_name}: ${details.join(", ")}.${draft.buyersNote}`;
  const summary = `Updated: ${details.join(", ")}.`;
  const status = summary.length <= statusLimit ? summary : `Updated ${details.length} ticket ${details.length === 1 ? "setting" : "settings"}.`;
  const title = typeof draft.fields.name === "string" ? draft.fields.name : draft.ticket_name;
  return { data: { event_id: draft.event_id, ticket_class, message }, blocks: statusGlance(cardTitle(title), status) };
}

server.registerTool("create_event", {
  title: "Prepare Eventbrite draft",
  description: "Use when the user asks to create an Eventbrite event or change the time before confirming a new draft. Use local times like Dec 20, 2026 7:00 PM or YYYY-MM-DDTHH:mm and an IANA timezone. Use change_organization only when the user asks for another organization. Otherwise reuse the saved choice. If the result lists organizations, ask which one to use and call create_event again with its organization_id. Then call confirm_event_create with the returned arguments unchanged; that shows the confirmation card.",
  inputSchema: prepareCreateEventSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, input => prepareOutput(() => prepareCreateEvent(input)));

server.registerTool("confirm_event_create", {
  title: "Create Eventbrite draft",
  description: "Only call with the arguments returned by create_event.",
  inputSchema: createEventSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
}, (input, extra) => withFeedback("Create Eventbrite draft", "write", extra, () => createEvent(input),
  `create ${input.name}`));

server.registerTool("update_event", {
  title: "Prepare Eventbrite event update",
  description: "Use when the user asks to change an Eventbrite event's name, description, time, timezone, online setting, listing, or capacity. Call find_event to find its event_id and current event_name. Pass only the newly requested changes, with local times like Dec 20, 2026 7:00 PM or YYYY-MM-DDTHH:mm. Unconfirmed changes from a recent Update card for the same event carry over automatically, so one card shows them all; pass replaces_draft_id if you know that card's draft_id. Pass start_fresh: true when the user cancelled the earlier card or wants to drop its pending changes. Then call confirm_event_update with the returned arguments unchanged; that shows the confirmation card.",
  inputSchema: prepareUpdateEventSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, input => prepareOutput(() => prepareUpdateEvent(input)));

server.registerTool("confirm_event_update", {
  title: "Update Eventbrite event",
  description: "Only call with the arguments returned by update_event.",
  inputSchema: updateEventSchema,
  annotations: { readOnlyHint: false, openWorldHint: true },
}, (input, extra) => withFeedback("Update Eventbrite event", "write", extra, () => updateEvent(input),
  input.preview.event ? `update ${input.preview.event}` : undefined));

server.registerTool("create_ticket_class", {
  title: "Prepare Eventbrite ticket class",
  description: "Use when the user asks to add an Eventbrite ticket class. Get event_id and event_name from find_event. Set type to Free, Paid, or Donation. For paid tickets only, give price as a number in the event currency's major units. Give sales dates in the event's local time, like Dec 11, 2026 8:00 PM. Sales end defaults to the event start. Then call confirm_ticket_create with the returned arguments unchanged; that shows the confirmation card. Type, price, quantity, sales dates, and per-order limits are read-only on the card. To change them, cancel and call create_ticket_class again.",
  inputSchema: createTicketClassSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, input => prepareOutput(() => prepareCreateTicketClass(input)));

server.registerTool("confirm_ticket_create", {
  title: "Create Eventbrite ticket class",
  description: "Only call with the arguments returned by create_ticket_class.",
  inputSchema: confirmTicketCreateSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
}, (input, extra) => withFeedback("Create Eventbrite ticket class", "write", extra, () => createTicketClass(input),
  input.preview.event ? `create tickets for ${input.preview.event}` : undefined));

server.registerTool("update_ticket_class", {
  title: "Prepare Eventbrite ticket class update",
  description: "Use to change an Eventbrite ticket class. Get event_id and event_name from find_event and copy ticket_class_id and ticket_class_name from list_ticket_classes. Pass only requested changes. Use Hidden to hide and Visible to unhide. Give sales dates in the event's local time, like Dec 11, 2026 8:00 PM, and price in the event currency's major units. If asked to delete a class, say deletion is unsupported and offer to hide it. Never hide a class unless the user asks. Then call confirm_ticket_update with the returned arguments unchanged; that shows the confirmation card. To revise a pending card, cancel and call update_ticket_class again with all changes.",
  inputSchema: updateTicketClassSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, input => prepareOutput(() => prepareUpdateTicketClass(input)));

server.registerTool("confirm_ticket_update", {
  title: "Update Eventbrite ticket class",
  description: "Only call with the arguments returned by update_ticket_class.",
  inputSchema: confirmTicketUpdateSchema,
  annotations: { readOnlyHint: false, openWorldHint: true },
}, (input, extra) => withFeedback("Update Eventbrite ticket class", "write", extra, () => updateTicketClass(input),
  input.preview.event ? `update tickets for ${input.preview.event}` : undefined));

const publishRequirements: [pattern: RegExp, message: string, status: string, link?: "edit"][] = [
  [/\bEVENT_TAX_SETTINGS_MISSING\b/i,
    "Complete your tax settings on Eventbrite before publishing paid tickets.", "Complete tax settings before publishing.", "edit"],
  [/(?:payout|checkout)[^.]{0,80}(?:not[ _](?:set[ _]?up|configured|enabled)|missing|required|incomplete)|(?:set up|configure|complete)[^.]*(?:payout|checkout)/i,
    "Eventbrite can't publish paid tickets until payouts are set up for this organization on eventbrite.com.", "Set up payouts before publishing."],
  [/\b(?:NO_TICKETS?|NO_TICKET_CLASS(?:ES)?|TICKET_CLASS_REQUIRED)\b|\b(?:no|missing|at least one) ticket\b|\bticket[ _]class(?:es)?\W+(?:this field )?(?:is )?(?:required|missing)\b/i,
    "Add at least one ticket class before publishing.", "Add a ticket class before publishing."],
  [/\b(?:NO_VENUE|VENUE_REQUIRED)\b|\b(?:no|missing) (?:event )?venue\b|\bvenue(?:_id)?\W+(?:this field )?(?:is )?(?:required|missing)\b|\b(?:must|required to) (?:have|specify|provide) a venue\b/i,
    "Add a venue on eventbrite.com or mark the event online before publishing.", "Add a venue or mark the event online.", "edit"],
  [/\b(?:NO_DESCRIPTION|DESCRIPTION_REQUIRED)\b|\b(?:no|missing|needs?|must have) (?:an? )?(?:event )?description\b|\bdescription\W+(?:this field )?(?:is )?(?:required|missing)\b/i,
    "Add an event description before publishing.", "Add an event description before publishing."],
];

type StatusAction = "publish" | "unpublish" | "cancel";

function refundInstruction(id: string, action: "cancel" | "unpublish") {
  if (action === "unpublish") return `Eventbrite won't unpublish an event that has orders. Refund them on eventbrite.com, then unpublish it. ${eventEditLink(id)}`;
  return `Refund the event’s orders on eventbrite.com before canceling. ${eventEditLink(id)}`;
}

async function requireTickets(event: z.infer<typeof eventSchema>) {
  const tickets = event.ticket_classes ?? await fetchTicketClasses(event.id);
  if (!tickets.length) throw new Error("Add at least one ticket class before publishing.");
}

async function hasActiveOrders(eventId: string) {
  const seen = new Set<string>();
  let continuation: string | null = null;
  do {
    const page = readPage(await executeAction("EVENTBRITE_LIST_EVENT_ORDERS", {
      event_id: eventId, status: "active", ...(continuation && { continuation }),
    }), "orders", z.object({}));
    if (page.records.length) return true;
    continuation = page.next_continuation;
    if (continuation && seen.has(continuation)) throw new Error("Eventbrite repeated an order page.");
    if (continuation) seen.add(continuation);
  } while (continuation);
  return false;
}

async function prepareEventStatus(target: z.infer<typeof eventTargetSchema>, action: StatusAction) {
  const event = await requireMatchingEvent(target.event_id, target.event_name);
  if (action === "publish") {
    await requireTickets(event);
  } else if (await hasActiveOrders(event.id)) {
    return { message: refundInstruction(event.id, action) };
  }
  const when = eventWhen(event.start, event.end);
  if (!when) throw new Error("Eventbrite did not provide the event date. Check the event before continuing.");
  const preview = { event: event.name?.text || target.event_name, when,
    ...(action === "publish" && venueTba(event) && { venue_warning: "Venue is still To be announced. Attendees will see TBA until you add one on eventbrite.com." }),
  };
  return { [`confirm_event_${action}_arguments`]: saveEventDraft({ kind: action, ...target }, preview) };
}

function eventRejection(action: StatusAction, error: unknown, id: string) {
  if (!(error instanceof Error)) return error;
  // The SDK message may be generic while its cause holds the Eventbrite response.
  const cause = error.cause as { message?: string; error?: unknown; errors?: unknown } | null;
  const detail = [error.message, cause?.message, JSON.stringify(cause?.error), JSON.stringify(cause?.errors)].join(" ");
  if (action === "publish") {
    const matched = publishRequirements.filter(([pattern]) => pattern.test(detail));
    if (matched.length) {
      const guidance = matched.map(([, message]) => message);
      const editUrl = matched.some(requirement => requirement[3] === "edit") ? eventEditLink(id) : undefined;
      if (editUrl) guidance.push(editUrl);
      return new CardError(guidance.join(" "), matched[0][2], editUrl);
    }
  } else if ((action === "unpublish" && /\bCANNOT_UNPUBLISH\b/.test(detail)) ||
      /\b(?:pending|completed|existing|active) (?:orders|sales)\b|\bhas (?:orders|sold tickets)\b|\borders? (?:have|has) been placed\b|\b(?:orders|sales) (?:must be|are) refunded\b/i.test(detail)) {
    return new CardError(refundInstruction(id, action), action === "unpublish" ? "Has orders. Refund them, then unpublish." : "Has orders. Refund first, then cancel.");
  }
  return error;
}

async function changeEventStatus({ event_id, event_name, kind: action, preview }: StoredDraft & { kind: StatusAction }): Promise<ToolOutput> {
  const event = await requireMatchingEvent(event_id, event_name);
  const name = event.name?.text || event_name;
  if (preview.when !== eventWhen(event.start, event.end)) throw new Error(`The event date changed. Call ${action}_event again.`);
  if (action === "publish") {
    await requireTickets(event);
    if (venueTba(event) !== Boolean(preview.venue_warning)) throw new Error("The venue changed. Call publish_event again.");
  }
  const [status, slug, label] = {
    publish: ["published", "EVENTBRITE_PUBLISH_EVENT", "Published"],
    unpublish: ["unpublished", "EVENTBRITE_UNPUBLISH_EVENT", "Unpublished"],
    cancel: ["canceled", "EVENTBRITE_CANCEL_EVENT", "Canceled"],
  }[action];
  let raw;
  try { raw = await executeAction(slug, { event_id }); }
  catch (error) { throw eventRejection(action, error, event_id); }
  const { record, payload } = written(z.object({ [status]: z.boolean() }), raw);
  const confirmed = record?.[status];
  if (confirmed === false) throw new Error(`Eventbrite reported that it could not ${action} this event.`);
  const edit_url = confirmed && action === "publish" && preview.venue_warning ? eventEditLink(event_id) : undefined;
  const message = confirmed
    ? `${label} ${name}.${edit_url ? ` Edit on Eventbrite: ${edit_url}` : ""}`
    : `Eventbrite accepted the request to ${action} ${name}. Check the event status before retrying.`;
  return {
    data: { event_id, event_name: name, [status]: confirmed, response: payload, edit_url, message },
    blocks: [
      { type: "header", title: cardTitle(name) },
      { type: "keyValue", pairs: [
        ["Status", confirmed ? label : "Request accepted. Check the event status."],
        ...(edit_url ? [["Where", "To be announced"]] : []),
      ] },
      ...eventLinks(undefined, edit_url),
    ],
  };
}

const confirmStatusSchema = z.object({ draft_id: requiredText, preview: z.object({ event: z.string().min(1), when: z.string().min(1) }).strict() }).strict();

server.registerTool("publish_event", {
  title: "Prepare Eventbrite publishing",
  description: "Use find_event to identify the event, then check tickets and venue here. A TBA venue is allowed. Pass confirm_event_publish_arguments unchanged to confirm_event_publish to show the confirmation card.",
  inputSchema: eventTargetSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, input => prepareOutput(() => prepareEventStatus(input, "publish")));

server.registerTool("confirm_event_publish", {
  title: "Publish Eventbrite event",
  description: "Only call with the arguments returned by publish_event.",
  inputSchema: confirmStatusSchema.extend({ preview: confirmStatusSchema.shape.preview.extend({ venue_warning: z.string().min(1).optional() }) }),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
}, (input, extra) => withFeedback("Publish Eventbrite event", "write", extra, () =>
  changeEventStatus(takeEventDraft(input.draft_id, "publish", input.preview)), `publish ${input.preview.event}`));

server.registerTool("unpublish_event", {
  title: "Prepare Eventbrite unpublishing",
  description: "Unpublishing returns an event to draft and stops ticket sales. Use find_event to identify the event, then check orders here. If there are active orders, give the refund instructions. Otherwise pass confirm_event_unpublish_arguments unchanged to confirm_event_unpublish to show the confirmation card.",
  inputSchema: eventTargetSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, input => prepareOutput(() => prepareEventStatus(input, "unpublish")));

server.registerTool("confirm_event_unpublish", {
  title: "Unpublish Eventbrite event",
  description: "Only call with the arguments returned by unpublish_event.",
  inputSchema: confirmStatusSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
}, (input, extra) => withFeedback("Unpublish Eventbrite event", "write", extra, () =>
  changeEventStatus(takeEventDraft(input.draft_id, "unpublish", input.preview)), `unpublish ${input.preview.event}`));

server.registerTool("cancel_event", {
  title: "Prepare Eventbrite cancellation",
  description: "When asked to cancel, use find_event to identify the event and check its orders here first. If there are active orders, give the refund instructions. Otherwise use confirm_event_cancel_arguments. Then call confirm_event_cancel with the returned arguments unchanged; that shows the confirmation card.",
  inputSchema: eventTargetSchema,
  annotations: { readOnlyHint: true, openWorldHint: true },
}, input => prepareOutput(() => prepareEventStatus(input, "cancel")));

server.registerTool("confirm_event_cancel", {
  title: "Cancel Eventbrite event",
  description: "Only call with the arguments returned by cancel_event.",
  inputSchema: confirmStatusSchema,
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, (input, extra) => withFeedback("Cancel Eventbrite event", "write", extra, () =>
  changeEventStatus(takeEventDraft(input.draft_id, "cancel", input.preview)), `cancel ${input.preview.event}`));

await server.connect(new StdioServerTransport());
