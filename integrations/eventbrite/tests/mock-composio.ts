// Preloaded in the isolated child server. Unexpected network requests fail closed.
import { appendFileSync, readFileSync } from "node:fs";

export type Scenario = {
  now?: number;
  accountStatus?: string;
  accountDisabled?: boolean;
  accountToolkit?: string;
  accountHttpStatus?: number;
  deleteHttpStatus?: number;
  errorMessage?: string;
  redirectUrl?: string;
  actionHttpStatus?: number;
  actionHttpStatusBySlug?: Record<string, number>;
  actionHttpError?: Record<string, unknown>;
  actionError?: string;
  actionData?: Record<string, unknown>;
  actionDataBySlug?: Record<string, Record<string, unknown>>;
  organizationPages?: Record<string, Record<string, unknown>>;
  attendeePages?: Record<string, Record<string, unknown>>;
  orderPages?: Record<string, Record<string, unknown>>;
  eventPages?: Record<string, Record<string, unknown>>;
  ticketClassPages?: Record<string, Record<string, unknown>>;
  proxyStatus?: number;
  proxyData?: Record<string, unknown>;
  proxyHttpStatus?: number;
};

export type Event = {
  kind: "request" | "browser" | "unexpected";
  path?: string;
  method?: string;
  body?: Record<string, unknown>;
  url?: string;
};

const scenarioPath = process.env.EVENTBRITE_TEST_SCENARIO!;
const eventsPath = process.env.EVENTBRITE_TEST_EVENTS!;
if (!scenarioPath || !eventsPath) throw new Error("Missing Eventbrite test paths.");
const realNow = Date.now;
const readScenario = (): Scenario => JSON.parse(readFileSync(scenarioPath, "utf8"));
Date.now = () => readScenario().now ?? realNow();

function record(event: Event) {
  appendFileSync(eventsPath, JSON.stringify(event) + "\n");
}

export function execFile(command: string, args: string[], _options: unknown, done: (error: Error | null) => void) {
  if (command !== "/usr/bin/open") throw new Error("Unexpected browser command");
  record({ kind: "browser", url: args[0] });
  done(null);
}

// Keep this independent of the production allowlist.
const actions = new Set([
  "EVENTBRITE_LIST_ORGANIZATION_EVENTS", "EVENTBRITE_GET_EVENT",
  "EVENTBRITE_LIST_EVENT_ATTENDEES", "EVENTBRITE_LIST_EVENT_ORDERS",
  "EVENTBRITE_LIST_TICKET_CLASSES",
  "EVENTBRITE_CREATE_EVENT", "EVENTBRITE_UPDATE_EVENT",
  "EVENTBRITE_PUBLISH_EVENT", "EVENTBRITE_UNPUBLISH_EVENT", "EVENTBRITE_CANCEL_EVENT", "EVENTBRITE_LIST_USER_ORGANIZATIONS",
]);

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const { method } = request;
  const path = url.pathname;
  const rawBody = await request.text();
  const body = rawBody ? JSON.parse(rawBody) : undefined;
  const config = readScenario();
  const respond = (data: unknown, status = 200) => Response.json(data, { status });
  const fail = (status: number, body?: Record<string, unknown>) =>
    respond(body ?? { message: config.errorMessage ?? "Test request failed" }, status);
  record({ kind: "request", path, method, body });
  if (url.origin === "https://backend.composio.dev") {
    const account = path.match(/^\/api\/v3\.1\/connected_accounts\/(ca_saved|ca_pending)$/);
    if (account && method === "GET") {
      return config.accountHttpStatus ? fail(config.accountHttpStatus) : respond({
        id: account[1],
        auth_config: { id: "ac_test", auth_scheme: "OAUTH2", is_composio_managed: true, is_disabled: false },
        toolkit: { slug: config.accountToolkit ?? "eventbrite" },
        status: config.accountStatus ?? "ACTIVE",
        status_reason: null, is_disabled: config.accountDisabled ?? false,
        created_at: "2026-11-26T00:00:00Z", updated_at: "2026-11-26T00:00:00Z",
      });
    }
    if (account && method === "DELETE") {
      return config.deleteHttpStatus ? fail(config.deleteHttpStatus) : respond({ success: true });
    }
    if (path === "/api/v3.1/tool_router/session" && method === "POST") {
      return respond({ session_id: "session_test", config: {}, mcp: { type: "http", url: "https://backend.composio.dev/test-mcp" } });
    }
    if (path === "/api/v3.1/tool_router/session/session_test/link" && method === "POST") {
      return respond({ connected_account_id: "ca_pending", redirect_url: config.redirectUrl ?? "https://example.invalid/eventbrite-consent" });
    }
    if (path === "/api/v3.1/tools/execute/proxy" && method === "POST") {
      return config.proxyHttpStatus ? fail(config.proxyHttpStatus) : respond({ status: config.proxyStatus ?? 200, data: config.proxyData ?? {} });
    }
    const slug = path.split("/").at(-1)!;
    if (actions.has(slug) && path === `/api/v3.1/tools/${slug}` && method === "GET") {
      return respond({
        slug, name: slug, description: "Offline Eventbrite action", version: "20261101_00",
        toolkit: { slug: "eventbrite", name: "Eventbrite" },
        input_parameters: { type: "object", properties: {} }, output_parameters: { type: "object", properties: {} },
        tags: [],
      });
    }
    if (actions.has(slug) && path === `/api/v3.1/tools/execute/${slug}` && method === "POST") {
      const organizationPage = slug === "EVENTBRITE_LIST_USER_ORGANIZATIONS"
        ? config.organizationPages?.[body?.arguments?.continuation]
        : undefined;
      const attendeePage = slug === "EVENTBRITE_LIST_EVENT_ATTENDEES" ? config.attendeePages?.[body?.arguments?.continuation] : undefined;
      const orderPage = slug === "EVENTBRITE_LIST_EVENT_ORDERS" ? config.orderPages?.[body?.arguments?.continuation] : undefined;
      const eventPage = slug === "EVENTBRITE_LIST_ORGANIZATION_EVENTS"
        ? config.eventPages?.[body?.arguments?.continuation]
        : undefined;
      const ticketClassPage = slug === "EVENTBRITE_LIST_TICKET_CLASSES"
        ? config.ticketClassPages?.[body?.arguments?.continuation]
        : undefined;
      const httpStatus = config.actionHttpStatusBySlug?.[slug] ?? config.actionHttpStatus;
      return httpStatus ? fail(httpStatus, config.actionHttpError)
        : respond({
          successful: !config.actionError,
          error: config.actionError ?? null,
          data: attendeePage ?? orderPage ?? organizationPage ?? eventPage ?? ticketClassPage ?? config.actionDataBySlug?.[slug] ?? config.actionData ?? { id: "123" },
        });
    }
  }
  record({ kind: "unexpected", path, method });
  throw new Error(`Unexpected network request blocked: ${method} ${url.origin}${path}`);
}) as typeof fetch;
