/**
 * Pre-review checks: what a reviewer or QA would try, beyond the main suites.
 * Tests marked `// Fixed:` pin down a bug QA found and the fix for it.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ComposioError } from "../server.ts";
import {
  B_HOME, C_DOCS, C_GROCERIES, C_LOGIN, connect, id, L_ERRANDS, L_TODO, makeRequest, makeTrello, ME, NOW,
} from "./fake.ts";

const manifest = JSON.parse(readFileSync(new URL("../voiceos.integration.json", import.meta.url), "utf8"));
const timeout = () => new DOMException("The operation timed out.", "TimeoutError");

// ---------------------------------------------------------------- the user approves one thing, something else happens

// Fixed: member_id "me" skips the name re-check, so a card that says "Sam Rivera" removes the user instead.
test("unassign_card: a card showing Sam but member_id \"me\" is refused, and nobody is removed", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("unassign_card", { card_id: C_DOCS, card_name: "Write docs", member_id: "me", member_name: "Sam Rivera" });
  expect(r.isError).toBe(true);
  expect(t.writes()).toEqual([]);
  expect(t.cards.find((c) => c.id === C_DOCS)?.idMembers).toContain(ME.id);
});

// Fixed: same hole on assign_card.
test("assign_card: a card showing Sam but member_id \"me\" is refused", async () => {
  const t = makeTrello();
  t.cards.push({ ...t.cards[1], id: id("c", 50), name: "Plan launch party", idMembers: [], checklists: [] });
  const { call } = await connect(t.execute);
  const r = await call("assign_card", { card_id: id("c", 50), card_name: "Plan launch party", member_id: "me", member_name: "Sam Rivera" });
  expect(r.isError).toBe(true);
  expect(t.writes()).toEqual([]);
});

// Fixed: the move card shows only "To Done". Most boards have a Done list, so a list id from another
// board with the same name moves the card to a different board the user never saw.
test("move_card: the confirmation card names the target board", () => {
  const move = manifest.tools.find((x: any) => x.name === "move_card");
  expect(JSON.stringify(move.confirmation)).toMatch(/\{\{to_board_name\}\}|board/i);
});

// Fixed
test("move_card: a same-named list on another board isn't used unless that board was approved", async () => {
  const t = makeTrello();
  const homeDone = id("a", 9);
  t.lists.push({ id: homeDone, idBoard: B_HOME, name: "Done", pos: 2, closed: false });
  const { call } = await connect(t.execute);
  await call("move_card", { to_board_name: "Launch", card_id: C_LOGIN, card_name: "Fix login bug", to_list_id: homeDone, to_list_name: "Done" });
  expect(t.writes()).toEqual([]);
});

// Fixed: pick() accepts a fragment, so approving "view" ticks "Review". Writes should need the exact name.
test("check_item: the item name on the card must be the item's real name, not a fragment", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("check_item", { card_id: C_DOCS, card_name: "Write docs", item_name: "view", state: "complete" });
  expect(r.isError).toBe(true);
  expect(t.writes()).toEqual([]);
});

// ---------------------------------------------------------------- lookups that fail for ordinary names

// Fixed: any 8-letter word ("Homework", "Shopping", "Research", "Invoices") is taken for a short link.
test("get_card: a card whose name is one 8-letter word is found by name", async () => {
  const t = makeTrello();
  t.cards.push({ ...t.cards[2], id: id("c", 60), name: "Homework", url: "https://trello.com/c/HwRk5678/9-homework", shortUrl: "https://trello.com/c/HwRk5678" });
  const { call } = await connect(t.execute);
  const r = await call("get_card", { card: "Homework" });
  expect(r.isError).toBe(false);
  expect(r.card?.name).toBe("Homework");
});

// Fixed: "what's due today" (due_within_days 0) only returns overdue cards; a card due at 5 PM today is left out.
test("my_cards: due_within_days 0 includes a card due later today", async () => {
  const t = makeTrello();
  t.cards.push({ ...t.cards[2], id: id("c", 61), name: "Call the bank", due: "2026-11-17T23:00:00.000Z", idMembers: [ME.id] });
  const { call } = await connect(t.execute);
  const r = await call("my_cards", { due_within_days: 0 });
  expect(r.cards.map((c: any) => c.name)).toContain("Call the bank");
});

// Fixed: "Due in the next 1 day" on the card.
test("my_cards: the card's subtitle reads naturally for one day", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("my_cards", { due_within_days: 1 });
  expect(r.html.includes("Due in the next 1 day")).toBe(false); // boolean, so a failure doesn't print the whole card
});

// ---------------------------------------------------------------- honest results

// Fixed: Composio says ACTIVE, Trello rejects the token, and connect_account still says "Trello is connected."
test("connect_account: doesn't claim a connection when Trello rejects the token", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_ME", new ComposioError("invalid token", "tool", 401));
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a", status: "ACTIVE" }] }),
    "POST /connected_accounts/a/refresh": () => ({ redirect_url: "https://backend.composio.dev/link/x" }),
  });
  const { call } = await connect(t.execute, api.request);
  const r = await call("connect_account");
  expect(r.connected).not.toBe(true);
});

// Fixed: the new "Checklist" is created, the item write is refused, and the error doesn't say a checklist was left behind.
test("add_checklist_item: when the item fails after a new checklist was made, the error says so", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_ADD_CHECKLISTS_CHECK_ITEMS_BY_ID_CHECKLIST", new ComposioError("invalid value for name", "tool", 400));
  const { call } = await connect(t.execute);
  const r = await call("add_checklist_item", { card_id: C_LOGIN, card_name: "Fix login bug", item: "Add a test" });
  expect(r.isError).toBe(true);
  expect(t.writes()).toContain("TRELLO_ADD_CARDS_CHECKLISTS_BY_ID_CARD");
  expect(r.error).toMatch(/checklist/i);
});

test("every card write refused by Trello is flagged isError and never claims success", async () => {
  const cases: [string, string, Record<string, unknown>][] = [
    ["update_card", "TRELLO_UPDATE_CARDS_BY_ID_CARD", { card_id: C_DOCS, card_name: "Write docs", new_name: "X" }],
    ["move_card", "TRELLO_UPDATE_CARDS_BY_ID_CARD", { card_id: C_DOCS, card_name: "Write docs", to_board_name: "Home", to_list_id: L_ERRANDS, to_list_name: "Errands" }],
    ["archive_card", "TRELLO_UPDATE_CARDS_BY_ID_CARD", { card_id: C_DOCS, card_name: "Write docs" }],
    ["add_comment", "TRELLO_ADD_CARDS_ACTIONS_COMMENTS_BY_ID_CARD", { card_id: C_DOCS, card_name: "Write docs", text: "hi" }],
    ["check_item", "TRELLO_UPDATE_CHECKLIST_ITEM_BY_IDS", { card_id: C_DOCS, card_name: "Write docs", item_name: "Review", state: "complete" }],
    ["unassign_card", "TRELLO_REMOVE_MEMBER_FROM_CARD", { card_id: C_DOCS, card_name: "Write docs", member_id: ME.id, member_name: "Pat Lee" }],
  ];
  for (const [tool, slug, args] of cases) {
    const t = makeTrello();
    t.failures.set(slug, new ComposioError("invalid value", "tool", 400));
    const { call } = await connect(t.execute);
    const r = await call(tool, args);
    expect(r.isError).toBe(true);
    expect(r.html).toContain("Didn");
    for (const flag of ["created", "updated", "moved", "commented", "added", "changed"]) expect(r[flag]).not.toBe(true);
  }
});

test("archive_card: a timeout on the write is an unknown outcome, not a failure or a success", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_UPDATE_CARDS_BY_ID_CARD", timeout());
  const { call } = await connect(t.execute);
  const r = await call("archive_card", { card_id: C_GROCERIES, card_name: "Groceries" });
  expect(r).toMatchObject({ isError: true, outcome: "unknown" });
  expect(r.archived).toBeUndefined();
  expect(r.error).toContain("Check Trello before trying again");
});

// ---------------------------------------------------------------- error wording

// Fixed: no network gives the raw "fetch failed".
test("a dropped network says so in plain words, not \"fetch failed\"", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", new TypeError("fetch failed"));
  const { call } = await connect(t.execute);
  const r = await call("list_boards");
  expect(r.isError).toBe(true);
  expect(r.error).not.toBe("fetch failed");
  expect(r.error).toMatch(/reach|internet|network|connection/i);
});

// Fixed: "Use its id instead", but check_item has no id argument, and the user can't say an id.
test("check_item: two items with the same name get an answer the user can act on", async () => {
  const t = makeTrello();
  t.checklists.push({ id: id("d", 70), idCard: C_DOCS, name: "QA", checkItems: [{ id: id("f", 70), name: "Review", state: "incomplete", idChecklist: id("d", 70) }] });
  const { call } = await connect(t.execute);
  const r = await call("check_item", { card_id: C_DOCS, card_name: "Write docs", item_name: "Review", state: "complete" });
  expect(r.isError).toBe(true);
  expect(r.error).not.toMatch(/\bid\b/);
});

// Fixed: "There are no open checklists to choose from." Checklists aren't open or closed.
test("add_checklist_item: naming a checklist the card doesn't have creates it", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("add_checklist_item", { card_id: C_LOGIN, card_name: "Fix login bug", item: "Add a test", checklist_name: "QA" });
  expect(r.isError).toBe(false);
  expect(r.checklist).toMatchObject({ name: "QA", created: true });
});

test("the fake's clock is the one the tests assume (guards against a changed fixture)", () => {
  expect(NOW.toISOString()).toBe("2026-11-17T15:00:00.000Z");
  expect(L_TODO).toHaveLength(24);
});
