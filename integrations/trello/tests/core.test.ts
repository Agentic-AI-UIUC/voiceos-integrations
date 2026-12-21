import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  arrayIn,
  ComposioError,
  createComposio,
  dueStatus,
  formatWhen,
  isConnectionError,
  objectIn,
  parseDue,
  parseEnv,
  pick,
  resolveUserId,
} from "../server.ts";

// ---------------------------------------------------------------- Composio client

function fakeFetch(status: number, body: unknown) {
  const seen: { url?: string; init?: RequestInit } = {};
  const fn = (async (url: string, init: RequestInit) => {
    seen.url = url;
    seen.init = init;
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fn, seen };
}

const client = (status: number, body: unknown, apiKey = "ak_secret_123") => {
  const f = fakeFetch(status, body);
  return { ...createComposio({ apiKey, userId: "u1", fetch: f.fn }), seen: f.seen };
};
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a rejection"); }, (e) => e);

test("execute posts the user and arguments to the action's v3.1 endpoint and returns its data", async () => {
  const c = client(200, { successful: true, data: { id: "x" }, error: null });
  expect(await c.execute("TRELLO_GET_MEMBERS_ME", { fields: "id" })).toEqual({ id: "x" });
  expect(c.seen.url).toBe("https://backend.composio.dev/api/v3.1/tools/execute/TRELLO_GET_MEMBERS_ME");
  expect(JSON.parse(String(c.seen.init?.body))).toEqual({ user_id: "u1", arguments: { fields: "id" } });
  expect((c.seen.init?.headers as any)["x-api-key"]).toBe("ak_secret_123");
});

test("Trello's own refusal (successful: false) is a tool error carrying Trello's status", async () => {
  const c = client(200, { successful: false, data: { status_code: 404 }, error: "The requested resource was not found." });
  const err = await failure(c.execute("TRELLO_GET_CARDS_BY_ID_CARD", {}));
  expect(err).toBeInstanceOf(ComposioError);
  expect(err).toMatchObject({ source: "tool", status: 404 });
});

test("the status is read from the error text when Composio doesn't pass it separately", async () => {
  const c = client(200, { successful: false, data: {}, error: "Request failed with status code 401: invalid token" });
  expect(await failure(c.execute("TRELLO_GET_MEMBERS_ME", {}))).toMatchObject({ status: 401 });
});

test("a missing API key fails before any network call", async () => {
  const f = fakeFetch(200, {});
  const c = createComposio({ userId: "u1", fetch: f.fn });
  expect((await failure(c.request("GET", "/auth_configs"))).message).toContain("Missing Composio API key");
  expect(f.seen.url).toBeUndefined();
});

test("the API key never appears in an error message", async () => {
  const c = client(401, { error: { message: "Invalid API key ak_secret_123", slug: "APIKey_Invalid" } });
  const err = await failure(c.request("GET", "/auth_configs"));
  expect(err.message).not.toContain("ak_secret_123");
  expect(err.message).toContain("[redacted]");
});

test("which failures mean reconnecting is the fix", () => {
  expect(isConnectionError(new ComposioError("x", "composio", 404, "ActionExecute_ConnectedAccountNotFound"))).toBe(true);
  expect(isConnectionError(new ComposioError("No connected account found for user", "composio", 400))).toBe(true);
  expect(isConnectionError(new ComposioError("invalid token", "tool", 401))).toBe(true);
  expect(isConnectionError(new ComposioError("expired token", "tool"))).toBe(true);
  // Not a connection problem: a board the user can't access, a bad Composio key, an ordinary Trello error.
  expect(isConnectionError(new ComposioError("unauthorized permission requested", "tool", 401))).toBe(false);
  expect(isConnectionError(new ComposioError("Invalid API key", "composio", 401, "APIKey_Invalid"))).toBe(false);
  expect(isConnectionError(new ComposioError("invalid value for idList", "tool", 400))).toBe(false);
  expect(isConnectionError(new Error("network"))).toBe(false);
});

// ---------------------------------------------------------------- response shapes

test("arrayIn and objectIn accept every wrapper Composio uses", () => {
  expect(arrayIn([1], "cards")).toEqual([1]);
  expect(arrayIn({ cards: [1] }, "cards")).toEqual([1]);
  expect(arrayIn({ details: [1] }, "cards")).toEqual([1]);
  expect(arrayIn({ details: { cards: [1] } }, "cards")).toEqual([1]);
  expect(arrayIn({ response_data: [1] }, "cards")).toEqual([1]);
  expect(arrayIn(null, "cards")).toEqual([]);
  expect(objectIn({ id: "a" })).toEqual({ id: "a" });
  expect(objectIn({ details: { id: "a" } })).toEqual({ id: "a" });
  expect(objectIn({ response_data: { id: "a" } })).toEqual({ id: "a" });
});

test("pick: id, short link, exact name, then a unique fragment; otherwise it names the choices", () => {
  const items = [
    { id: "1", name: "To Do" },
    { id: "2", name: "Doing" },
    { id: "3", name: "Done", url: "https://trello.com/b/AbCdEf12/done" },
  ];
  expect(pick(items, "2", "list").name).toBe("Doing");
  expect(pick(items, "AbCdEf12", "list").name).toBe("Done");
  expect(pick(items, "  to  do ", "list").name).toBe("To Do");
  expect(pick(items, "oin", "list").name).toBe("Doing");
  expect(() => pick(items, "Do", "list")).toThrow('"Do" matches several lists: "To Do", "Doing", "Done"');
  expect(() => pick(items, "Icebox", "list")).toThrow("The lists are:");
  expect(() => pick([...items, { id: "4", name: "Done" }], "done", "list")).toThrow('There are 2 lists named "done"');
});

// ---------------------------------------------------------------- dates

const TZ = "America/Chicago";

test("parseDue: dates are local noon, times are local, \"none\" clears, blank leaves it alone", () => {
  expect(parseDue("2026-11-24", TZ)).toBe("2026-11-24T18:00:00.000Z"); // CST, UTC-6
  expect(parseDue("2026-07-04", TZ)).toBe("2026-07-04T17:00:00.000Z"); // CDT, UTC-5
  expect(parseDue("2026-11-24T08:15", TZ)).toBe("2026-11-24T14:15:00.000Z");
  expect(parseDue("2026-11-24 23:00", TZ)).toBe("2026-11-25T05:00:00.000Z");
  expect(parseDue("2026-11-24T08:15:00Z", TZ)).toBe("2026-11-24T08:15:00.000Z");
  expect(parseDue("none", TZ)).toBeNull();
  expect(parseDue("", TZ)).toBeUndefined();
  expect(parseDue(undefined, TZ)).toBeUndefined();
});

test("parseDue: across the DST change (Nov 1 2026), the wall-clock time is kept", () => {
  expect(parseDue("2026-10-31T09:00", TZ)).toBe("2026-10-31T14:00:00.000Z");
  expect(parseDue("2026-11-02T09:00", TZ)).toBe("2026-11-02T15:00:00.000Z");
});

test("parseDue: anything else is refused with how to say it", () => {
  for (const bad of ["tomorrow", "2026-02-30", "2026-11-24T25:00", "11/24/2026"]) {
    expect(() => parseDue(bad, TZ)).toThrow();
  }
});

test("formatWhen and dueStatus read in the user's time zone", () => {
  const now = new Date("2026-11-17T15:00:00Z"); // Tue 9 AM in Chicago
  expect(formatWhen("2026-11-18T03:00:00Z", TZ, now)).toBe("Tue, Nov 17, 9:00 PM CST");
  expect(formatWhen("2027-01-05T18:00:00Z", TZ, now)).toBe("Tue, Jan 5, 2027, 12:00 PM CST");
  // The zone is named, and follows daylight saving time; a zone without a short name shows its offset.
  expect(formatWhen("2027-05-14T14:30:00Z", TZ, now)).toBe("Fri, May 14, 2027, 9:30 AM CDT");
  expect(formatWhen("2026-11-18T03:00:00Z", "Asia/Kolkata", now)).toBe("Wed, Nov 18, 8:30 AM GMT+5:30");
  expect(dueStatus({ due: "2026-11-18T03:00:00Z" }, TZ, now).status).toBe("due_today"); // still Tuesday in Chicago
  expect(dueStatus({ due: "2026-11-18T18:00:00Z" }, TZ, now).status).toBe("due_tomorrow");
  expect(dueStatus({ due: "2026-11-17T14:00:00Z" }, TZ, now).status).toBe("overdue");
  expect(dueStatus({ due: "2026-11-17T14:00:00Z", dueComplete: true }, TZ, now).status).toBe("complete");
  expect(dueStatus({ due: null }, TZ, now).status).toBe("none");
});

// ---------------------------------------------------------------- .env and the Composio user

const dir = mkdtempSync(join(tmpdir(), "trello-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("parseEnv reads KEY=value lines, strips quotes, skips comments", () => {
  expect(parseEnv("# c\nA=1\nB=\"two\"\n  C = 'three'  \n\njunk")).toEqual({ A: "1", B: "two", C: "three" });
});

test("resolveUserId: a configured id wins; otherwise one is minted once and reused", () => {
  const file = join(dir, "sub", "trello-composio-user.json");
  expect(resolveUserId(" custom ", file)).toBe("custom");
  const first = resolveUserId(undefined, file);
  expect(first).toMatch(/^voiceos-[0-9a-f-]{36}$/);
  expect(resolveUserId("", file)).toBe(first);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ userId: first });
});

test("resolveUserId: a damaged file is an error, not a silent new connection", () => {
  const file = join(dir, "damaged.json");
  writeFileSync(file, "{oops");
  expect(() => resolveUserId(undefined, file)).toThrow("is damaged");
});
