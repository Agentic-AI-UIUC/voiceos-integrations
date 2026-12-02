/**
 * Fixes from the second review: each test pins a bug the logic review found
 * or a behavior a mutation run showed no test protected.
 */
import { expect, spyOn, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ComposioError,
  createComposio,
  createServer,
  DEFAULT_BUDGET_MS,
  disconnect,
  OutOfTimeError,
  parseDue,
  pick,
  TIMEOUT_MS,
  withBudget,
} from "../server.ts";
import { B_HOME, B_LAUNCH, C_DOCS, C_GROCERIES, C_LOGIN, C_OLD, CI_DRAFT, CL_STEPS, connect, id, L_DOING, L_TODO, makeRequest, makeTrello, ME, NOW, SAM, TZ } from "./fake.ts";

const timeout = () => new DOMException("The operation timed out.", "TimeoutError");
const bunRefused = () => Object.assign(new Error("Unable to connect. Is the computer able to access the url?"), { code: "ConnectionRefused" });

// ---------------------------------------------------------------- archived cards

test("an archived card can be found by name and restored in a later conversation", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const found = await call("get_card", { card: "Old idea" });
  expect(found.isError).toBe(false);
  expect(found.card ?? found).toMatchObject({ id: C_OLD, archived: true });
  const r = await call("restore_card", { card_id: C_OLD, card_name: "Old idea" });
  expect(r.isError).toBe(false);
  expect(t.cards.find((c) => c.id === C_OLD)!.closed).toBe(false);
  expect(t.calls.at(-1)?.args).toMatchObject({ idCard: C_OLD, closed: "false" });
});

test("open cards still win over archived ones with the same words", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_OLD)!.name = "Write docs";
  const { call } = await connect(t.execute);
  const r = await call("get_card", { card: "Write docs" });
  expect(r.ambiguous).toBeUndefined();
  expect(JSON.stringify(r)).toContain(C_DOCS);
});

test("restore_card re-checks the card's name before restoring", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("restore_card", { card_id: C_OLD, card_name: "New idea" });
  expect(r.isError).toBe(true);
  expect(t.writes()).toEqual([]);
  expect(t.cards.find((c) => c.id === C_OLD)!.closed).toBe(true);
});

// ---------------------------------------------------------------- what writes actually send

test("check_item marks an item not done when asked (it doesn't always tick)", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("check_item", { card_id: C_DOCS, card_name: "Write docs", item_name: "Draft", state: "incomplete" });
  expect(r.isError).toBe(false);
  expect(t.checklists[0].checkItems.find((i: any) => i.id === CI_DRAFT).state).toBe("incomplete");
});

test("writes need the whole board and list name when no id is passed", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  for (const [board_name, list_name] of [["Laun", "To Do"], ["Launch", "To"], ["Launch", "Doi"]]) {
    const r = await call("create_card", { assign: "nobody", board_name, list_name, name: "N" });
    expect(r.isError).toBe(true);
  }
  expect(t.writes()).toEqual([]);
});

test("a list id passes with the same names that work without one (synonyms, a trailing \"list\")", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("move_card", { card_id: C_DOCS, card_name: "Write docs", to_board_name: "Launch", to_list_id: L_DOING, to_list_name: "In Progress" });
  expect(r.isError).toBe(false);
  expect(t.cards.find((c) => c.id === C_DOCS)!.idList).toBe(L_DOING);
});

test("the card's name must match in full: a fragment doesn't approve a change", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("archive_card", { card_id: C_LOGIN, card_name: "Fix" });
  expect(r.isError).toBe(true);
  expect(t.writes()).toEqual([]);
});

test("names made only of emoji are compared as typed, not as empty", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_DOCS)!.name = "🔥";
  const { call } = await connect(t.execute);
  expect((await call("archive_card", { card_id: C_DOCS, card_name: "✅" })).isError).toBe(true);
  expect(t.writes()).toEqual([]);
  expect((await call("archive_card", { card_id: C_DOCS, card_name: "🔥" })).isError).toBe(false);
});

// ---------------------------------------------------------------- members

test("\"me\" with the user's own member id is accepted (get_card lists the user among board_members)", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_LOGIN)!.idMembers = [];
  const { call } = await connect(t.execute);
  const r = await call("assign_card", { card_id: C_LOGIN, card_name: "Fix login bug", member_id: ME.id, member_name: "me" });
  expect(r.isError).toBe(false);
  expect(t.cards.find((c) => c.id === C_LOGIN)!.idMembers).toEqual([ME.id]);
});

test("\"me\" with someone else's id is refused", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("assign_card", { card_id: C_LOGIN, card_name: "Fix login bug", member_id: SAM.id, member_name: "me" });
  expect(r.isError).toBe(true);
  expect(t.writes()).toEqual([]);
});

test("member_id \"me\" only passes for the user's own name or \"me\", not a name that merely contains it", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_LOGIN)!.idMembers = [];
  const { call } = await connect(t.execute);
  for (const member_name of ["James", "Mei", "Pa"]) {
    expect((await call("assign_card", { card_id: C_LOGIN, card_name: "Fix login bug", member_id: "me", member_name })).isError).toBe(true);
  }
  expect(t.writes()).toEqual([]);
});

test("a partial first name doesn't count as the member", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("unassign_card", { card_id: C_DOCS, card_name: "Write docs", member_id: SAM.id, member_name: "Sa" });
  expect(r.isError).toBe(true);
  expect(t.writes()).toEqual([]);
});

test("search_cards and my_cards name the members even when the answer leaves card members out", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const search = await call("search_cards", { query: "docs" });
  expect(search.cards[0].members.sort()).toEqual(["Pat Lee", "Sam Rivera"]);
  const mine = await call("my_cards");
  expect(mine.cards.find((c: any) => c.id === C_DOCS).members.sort()).toEqual(["Pat Lee", "Sam Rivera"]);
});

// ---------------------------------------------------------------- checklists

test("\"the checklist\" means the card's only checklist, not a new one called \"checklist\"", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const before = t.checklists.length;
  const r = await call("add_checklist_item", { card_id: C_DOCS, card_name: "Write docs", item: "Publish", checklist_name: "checklist" });
  expect(r.isError).toBe(false);
  expect(t.checklists.length).toBe(before);
  expect(t.checklists[0].checkItems.map((i: any) => i.name)).toContain("Publish");
});

// ---------------------------------------------------------------- write outcomes

const writeFailure = async (err: unknown) => {
  const t = makeTrello();
  t.failures.set("TRELLO_UPDATE_CARDS_BY_ID_CARD", err);
  const { call } = await connect(t.execute);
  return call("archive_card", { card_id: C_DOCS, card_name: "Write docs" });
};

test("a Trello 500 or 503 on a write, or a timeout in Trello's text, means the outcome is unknown", async () => {
  for (const err of [
    new ComposioError("Internal Server Error", "tool", 500),
    new ComposioError("Service Unavailable", "tool", 503),
    new ComposioError("Request timed out", "tool"),
    new ComposioError("Composio HTTP 408: Tool execution timed out", "composio", 408),
    timeout(),
  ]) {
    const r = await writeFailure(err);
    expect(r.isError).toBe(true);
    expect(r.outcome).toBe("unknown");
  }
});

test("a plain refusal, a Composio 4xx, running out of time, or a refused connection is a definite failure", async () => {
  for (const err of [
    new ComposioError("invalid value for idList", "tool", 400),
    new ComposioError("Composio HTTP 400: bad arguments", "composio", 400),
    new OutOfTimeError(),
    bunRefused(),
  ]) {
    const r = await writeFailure(err);
    expect(r.isError).toBe(true);
    expect(r.outcome).toBeUndefined();
  }
});

test("Bun's own network errors read as \"couldn't reach Composio\"", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", bunRefused());
  const { call } = await connect(t.execute);
  const r = await call("list_boards");
  expect(r.isError).toBe(true);
  expect(r.error).toContain("Couldn't reach Composio");
});

test("Trello's status is read from \"404 Client Error\" style messages too", async () => {
  const fetch = (async () => new Response(JSON.stringify({ successful: false, data: {}, error: "404 Client Error: Not Found for url: https://api.trello.com/1/cards/x" }))) as any;
  const c = createComposio({ apiKey: "ak_123456", userId: "u", fetch });
  const err = await c.execute("TRELLO_GET_CARDS_BY_ID_CARD", {}).catch((e) => e);
  expect(err).toMatchObject({ source: "tool", status: 404 });
});

test("update_card says so when Trello still shows a description it was asked to clear", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_LOGIN)!.desc = "Old text";
  const execute: typeof t.execute = async (slug, args) => {
    if (slug === "TRELLO_UPDATE_CARDS_BY_ID_CARD") return { ...t.cards.find((c) => c.id === C_LOGIN) }; // the empty value was dropped
    return t.execute(slug, args);
  };
  const { call } = await connect(execute);
  const r = await call("update_card", { card_id: C_LOGIN, card_name: "Fix login bug", description: "none" });
  expect(r.not_cleared).toEqual(["description"]);
  expect(r.html).toContain("still shows");
});

// ---------------------------------------------------------------- dates

test("due_within_days ends at local midnight and skips completed cards", async () => {
  const t = makeTrello();
  const add = (id: string, due: string, dueComplete = false) =>
    t.cards.push({ ...t.cards.find((c) => c.id === C_DOCS), id, name: id, due, dueComplete, idMembers: [ME.id] });
  add("late-tonight", "2026-11-18T05:00:00.000Z"); // Tue 11 PM in Chicago: still today
  add("early-tomorrow", "2026-11-18T14:00:00.000Z"); // Wed 8 AM: tomorrow
  add("done-today", "2026-11-17T20:00:00.000Z", true);
  const { call } = await connect(t.execute);
  const names = async (n: number) => (await call("my_cards", { due_within_days: n })).cards.map((c: any) => c.name);
  expect(await names(0)).toContain("late-tonight");
  expect(await names(0)).not.toContain("early-tomorrow");
  expect(await names(0)).not.toContain("done-today");
  expect(await names(1)).toContain("early-tomorrow");
});

test("parseDue on a DST-change day, later in the day", () => {
  expect(parseDue("2026-11-01T12:00", "America/Chicago")).toBe("2026-11-01T18:00:00.000Z");
  expect(parseDue("2026-11-01", "America/Chicago")).toBe("2026-11-01T18:00:00.000Z");
  expect(parseDue("2026-03-08T12:00", "America/Chicago")).toBe("2026-03-08T17:00:00.000Z");
});

test("parseDue in zones more than 12 hours from UTC: first time in the repeated hour, forward across the gap", () => {
  expect(parseDue("2026-04-05T02:30", "Pacific/Auckland")).toBe("2026-04-04T13:30:00.000Z"); // still NZDT
  expect(parseDue("2026-09-27T02:30", "Pacific/Auckland")).toBe("2026-09-26T14:30:00.000Z"); // 3:30 NZDT
  expect(parseDue("2026-04-05T02:00", "Pacific/Chatham")).toBe("2026-04-04T12:15:00.000Z"); // +13:45
});

test("parseDue accepts milliseconds without a zone", () => {
  expect(parseDue("2026-11-20T15:00:00.000", "America/Chicago")).toBe("2026-11-20T21:00:00.000Z");
});

test("a bare date keeps the card's time down to the minute", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_DOCS)!.due = "2026-11-20T21:30:00.000Z"; // Fri 3:30 PM in Chicago
  const { call } = await connect(t.execute);
  await call("update_card", { card_id: C_DOCS, card_name: "Write docs", due: "2026-11-27" });
  expect(t.calls.at(-1)?.args.due).toBe("2026-11-27T21:30:00.000Z");
});

// ---------------------------------------------------------------- time budget

test("the budget and per-request limits stay under VoiceOS's ~20 s per tool call", () => {
  expect(DEFAULT_BUDGET_MS).toBeLessThanOrEqual(18_000);
  expect(TIMEOUT_MS).toBeLessThanOrEqual(DEFAULT_BUDGET_MS / 2);
});

test("a request late in the budget gets only what's left, not its full limit", async () => {
  const hanging = ((_: string, init: RequestInit) =>
    new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as any;
  const c = createComposio({ apiKey: "ak_123456", userId: "u", fetch: hanging, timeoutMs: 5_000 });
  const start = Date.now();
  await withBudget(500, () => c.request("GET", "/x")).catch(() => undefined);
  expect(Date.now() - start).toBeLessThan(900);
});

// ---------------------------------------------------------------- names and account

test("pick ignores \"the\"/\"my\" in front and \"board\"/\"list\" after", () => {
  const boards = [{ id: B_LAUNCH, name: "Launch" }, { id: "h", name: "Home" }];
  expect(pick(boards, "the Launch board", "board").id).toBe(B_LAUNCH);
  expect(pick(boards, "my home board", "board").id).toBe("h");
  expect(pick([{ id: L_TODO, name: "To Do" }], "To Do list", "list", { exact: true }).id).toBe(L_TODO);
});

test("disconnect still deletes an account Composio won't revoke (409 for an unfinished sign-in)", async () => {
  const { request, calls } = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a1", status: "INITIATED" }] }),
    "POST /connected_accounts/a1/revoke": () => {
      throw new ComposioError("Composio HTTP 409: not active", "composio", 409);
    },
    "DELETE /connected_accounts/a1": () => ({}),
  });
  expect(await disconnect(request, "u")).toEqual({ removed: 1, revokedAtTrello: false });
  expect(calls.at(-1)).toBe("DELETE /connected_accounts/a1");
});

// ---------------------------------------------------------------- the rest of the mutation survivors

test("restore_card on a card that isn't archived changes nothing", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("restore_card", { card_id: C_DOCS, card_name: "Write docs" });
  expect(r).toMatchObject({ restored: false, changed: false });
  expect(t.writes()).toEqual([]);
});

test("check_item's checklist_name picks between two checklists with an item of the same name", async () => {
  const t = makeTrello();
  const other = id("d", 50);
  t.checklists.push({ id: other, idCard: C_DOCS, name: "QA", checkItems: [{ id: id("f", 50), name: "Review", state: "incomplete", idChecklist: other }] });
  const { call } = await connect(t.execute);
  const r = await call("check_item", { card_id: C_DOCS, card_name: "Write docs", item_name: "Review", state: "complete", checklist_name: "QA" });
  expect(r.isError).toBe(false);
  expect(t.calls.at(-1)?.args).toMatchObject({ idChecklistCurrent: other });
  expect(t.checklists.find((c) => c.id === CL_STEPS).checkItems[1].state).toBe("incomplete");
});

test("my_cards leaves out cards on archived boards", async () => {
  const t = makeTrello();
  t.boards.find((b) => b.id === B_HOME)!.closed = true;
  const { call } = await connect(t.execute);
  const r = await call("my_cards");
  expect(r.cards.map((c: any) => c.id)).not.toContain(C_GROCERIES);
});

test("spoken list synonyms: \"wip\" is Doing, \"finished\" is Done", async () => {
  const lists = [{ id: "1", name: "To Do" }, { id: "2", name: "Doing" }, { id: "3", name: "Done" }];
  expect(pick(lists, "wip", "list", { exact: true }).id).toBe("2");
  expect(pick(lists, "finished", "list", { exact: true }).id).toBe("3");
});

test("connect_account: listed as connected but Trello rejects the token gives a new sign-in link", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_ME", new ComposioError("invalid token", "tool", 401));
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a1", status: "ACTIVE" }] }),
    "POST /connected_accounts/a1/refresh": () => ({ redirect_url: "https://connect.composio.dev/link/x" }),
  });
  const { call } = await connect(t.execute, api.request);
  const r = await call("connect_account");
  expect(r).toMatchObject({ connected: false, isError: false });
  expect(r.message).toContain("no longer accepts");
});

test("connect_account: any other failure is reported, not papered over with a sign-in link", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_ME", new ComposioError("Service Unavailable", "tool", 503));
  const api = makeRequest({ "GET /connected_accounts": () => ({ items: [{ id: "a1", status: "ACTIVE" }] }) });
  const { call } = await connect(t.execute, api.request);
  const r = await call("connect_account");
  expect(r.isError).toBe(true);
  expect(api.calls.some((c) => c.includes("refresh") || c.includes("link"))).toBe(false);
});

test("disconnect forgets the cached Trello member, so the next account is looked up fresh", async () => {
  const t = makeTrello();
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a1", status: "ACTIVE" }] }),
    "POST /connected_accounts/a1/revoke": () => ({}),
    "DELETE /connected_accounts/a1": () => ({}),
  });
  const { call } = await connect(t.execute, api.request);
  await call("my_cards");
  await call("disconnect_account");
  const before = t.calls.filter((c) => c.slug === "TRELLO_GET_MEMBERS_ME").length;
  await call("my_cards");
  expect(t.calls.filter((c) => c.slug === "TRELLO_GET_MEMBERS_ME").length).toBe(before + 1);
});

test("a failed sign-in link is logged without the API key", async () => {
  const KEY = "ak_live_secret_987654";
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", new ComposioError("No connected account found for this user", "composio", 400));
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [] }),
    "GET /auth_configs": () => {
      throw new ComposioError(`Composio HTTP 500: bad key ${KEY}`, "composio", 500);
    },
  });
  const logged: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
  try {
    const server = createServer({ execute: t.execute, request: api.request, userId: "u", apiKey: KEY, tz: TZ, now: () => NOW });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const res: any = await client.callTool({ name: "list_boards", arguments: {} });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).not.toContain(KEY);
  } finally {
    spy.mockRestore();
  }
  expect(logged.some((l) => l.includes("connect link failed"))).toBe(true);
  expect(logged.join("\n")).not.toContain(KEY);
});

// ---------------------------------------------------------------- found in the live run

test("a card search hasn't indexed yet is still found by name, from the recently used boards", async () => {
  const t = makeTrello();
  const execute: typeof t.execute = async (slug, args) =>
    slug === "TRELLO_GET_SEARCH" ? { cards: [], boards: [] } : t.execute(slug, args); // Trello's index lags behind
  const { call } = await connect(execute);
  const created = await call("create_card", { assign: "me", board_name: "Launch", list_name: "To Do", name: "VoiceOS test" });
  const r = await call("get_card", { card: "the voiceos test card" });
  expect(r.isError).toBe(false);
  expect(JSON.stringify(r)).toContain(created.card.id);
  expect(r.card ?? r).toMatchObject({ name: "VoiceOS test" });
});

test("get_board leaves out the unnamed color labels every new board has", async () => {
  const t = makeTrello();
  const execute: typeof t.execute = async (slug, args) => {
    const out = await t.execute(slug, args);
    return slug === "TRELLO_GET_BOARDS_BY_ID_BOARD" ? { ...out, labels: [{ id: "l1", name: "", color: "green" }, { id: "l2", name: "Bug", color: "red" }] } : out;
  };
  const { call } = await connect(execute);
  const r = await call("get_board", { board: "Launch" });
  expect(r.labels).toEqual([{ id: "l2", name: "Bug", color: "red" }]);
});

test("a short form of the first name counts (\"Tim\" for Timothy), but not two letters", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  expect((await call("unassign_card", { card_id: C_DOCS, card_name: "Write docs", member_id: SAM.id, member_name: "Sa" })).isError).toBe(true);
  expect((await call("unassign_card", { card_id: C_DOCS, card_name: "Write docs", member_id: SAM.id, member_name: "Sam" })).isError).toBe(false);
  t.cards.find((c) => c.id === C_LOGIN)!.idMembers = [];
  expect((await call("assign_card", { card_id: C_LOGIN, card_name: "Fix login bug", member_id: SAM.id, member_name: "Sammy" })).isError).toBe(true);
});

test("a name that shares one word with a card isn't offered as a match; an archived card with the name is", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_OLD)!.name = "Quarterly plan draft";
  t.cards.find((c) => c.id === C_LOGIN)!.name = "Plan the offsite";
  const { call } = await connect(t.execute);
  const r = await call("get_card", { card: "quarterly plan draft" });
  expect(r.ambiguous).toBeUndefined();
  expect(r.card ?? r).toMatchObject({ id: C_OLD, archived: true });
});

test("a card archived a moment ago is found by name even though Trello's search index still has it as open", async () => {
  const t = makeTrello();
  const execute: typeof t.execute = async (slug, args: any) => {
    if (slug !== "TRELLO_GET_SEARCH") return t.execute(slug, args);
    if (/\bis:archived\b/.test(args.query)) return { cards: [] }; // the index hasn't seen the archive yet
    const out = await t.execute(slug, { ...args, query: String(args.query).replace(/\bis:open\b/, "") });
    return out; // cards carry their real closed flag
  };
  const { call } = await connect(execute);
  await call("archive_card", { card_id: C_DOCS, card_name: "Write docs" });
  const r = await call("get_card", { card: "Write docs" });
  expect(r.isError).toBe(false);
  expect(r.card ?? r).toMatchObject({ id: C_DOCS, archived: true });
});

test("a misheard list name gets a \"did you mean\", but only when one name is clearly closest", () => {
  const lists = [{ id: "1", name: "To Do" }, { id: "2", name: "Doing" }, { id: "3", name: "Done" }];
  expect(() => pick(lists, "Dun", "list", { exact: true })).toThrow('Did you mean "Done"?');
  expect(() => pick(lists, "Icebox", "list", { exact: true })).not.toThrow("Did you mean");
  expect(() => pick([{ id: "a", name: "Launch" }, { id: "b", name: "Lunch" }], "Lanch", "board", { exact: true })).not.toThrow("Did you mean");
});
