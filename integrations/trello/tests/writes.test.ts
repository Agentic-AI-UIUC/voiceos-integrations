import { expect, test } from "bun:test";
import { ComposioError } from "../server.ts";
import { B_HOME, C_DOCS, C_GROCERIES, C_LOGIN, connect, L_DONE, L_ERRANDS, L_TODO, makeTrello, ME, SAM } from "./fake.ts";

const timeout = () => new DOMException("The operation timed out.", "TimeoutError");

// ---------------------------------------------------------------- create_card

test("create_card: creates the card in the approved list, due at noon local time for a bare date", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("create_card", { assign: "nobody",
    list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1", description: "Tag the release", due: "2026-11-24",
  });
  expect(r.isError).toBe(false);
  expect(r.card).toMatchObject({ name: "Ship v1", board: "Launch", list: "To Do", due: "2026-11-24T18:00:00.000Z" });
  expect(t.calls.at(-1)?.args).toEqual({ idList: L_TODO, name: "Ship v1", desc: "Tag the release", due: "2026-11-24T18:00:00.000Z", pos: "bottom" });
  expect(r.html).toContain("Card created");
});

test("create_card: refuses when the list id isn't the list the card showed, and creates nothing", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("create_card", { assign: "nobody", list_id: L_DONE, list_name: "To Do", board_name: "Launch", name: "Ship v1" });
  expect(r.isError).toBe(true);
  expect(r.error).toContain('"Done" on "Launch", not "To Do"');
  expect(t.writes()).toEqual([]);
});

test("create_card: a due date it can't read is refused before anything is created", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("create_card", { assign: "nobody", list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "X", due: "next Friday" });
  expect(r.isError).toBe(true);
  expect(r.error).toContain("YYYY-MM-DD");
  expect(t.writes()).toEqual([]);
});

test("create_card: a timeout on the write says the outcome is unknown, not failed", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_ADD_CARDS", timeout());
  const { call } = await connect(t.execute);
  const r = await call("create_card", { assign: "nobody", list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1" });
  expect(r.isError).toBe(true);
  expect(r.outcome).toBe("unknown");
  expect(r.error).toContain("may or may not have gone through");
  expect(r.html).toContain("Unconfirmed");
});

test("create_card: a timeout before the write is an ordinary failure", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", timeout());
  const { call } = await connect(t.execute);
  const r = await call("create_card", { assign: "nobody", list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1" });
  expect(r.outcome).toBeUndefined();
  expect(r.error).toContain("took too long");
  expect(t.writes()).toEqual([]);
});

test("a Trello refusal on a write is a failure, not an unknown outcome", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_ADD_CARDS", new ComposioError("unauthorized permission requested", "tool", 401));
  const { call } = await connect(t.execute);
  const r = await call("create_card", { assign: "nobody", list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1" });
  expect(r.outcome).toBeUndefined();
  expect(r.reconnect).toBe(false);
  expect(r.error).toContain("doesn't have permission");
});

// ---------------------------------------------------------------- the name check every card write shares

for (const [tool, extra] of [
  ["update_card", { new_name: "Renamed" }],
  ["move_card", { to_board_name: "Launch", to_list_id: L_DONE, to_list_name: "Done" }],
  ["archive_card", {}],
  ["add_comment", { text: "hi" }],
  ["add_checklist_item", { item: "Test" }],
  ["check_item", { item_name: "Review", state: "complete" }],
  ["assign_card", { member_id: "me", member_name: "Pat Lee" }],
  ["unassign_card", { member_id: ME.id, member_name: "Pat Lee" }],
] as const) {
  test(`${tool}: refuses when the card id isn't the card the confirmation showed`, async () => {
    const t = makeTrello();
    const { call } = await connect(t.execute);
    const r = await call(tool, { card_id: C_LOGIN, card_name: "Write docs", ...extra });
    expect(r.isError).toBe(true);
    expect(r.error).toContain('The selected card is "Fix login bug", not "Write docs"');
    expect(t.writes()).toEqual([]);
  });
}

// ---------------------------------------------------------------- update / move / archive

test("update_card: only the given fields change; \"none\" clears the due date", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("update_card", { card_id: C_DOCS, card_name: "write docs", new_name: "Write the docs", due: "none" });
  expect(r.changed).toEqual(["name", "due date removed"]);
  expect(t.calls.at(-1)?.args).toEqual({ idCard: C_DOCS, name: "Write the docs", due: "null" });
  expect(t.cards.find((c) => c.id === C_DOCS)).toMatchObject({ name: "Write the docs", due: null, desc: "" });
});

test("update_card: blank fields (as a cleared confirmation field sends them) change nothing", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("update_card", { card_id: C_DOCS, card_name: "Write docs", new_name: "", description: "", due: "" });
  expect(r.isError).toBe(true);
  expect(r.error).toContain("Nothing to change");
  expect(t.writes()).toEqual([]);
});

test("update_card: a time is read as local time", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  await call("update_card", { card_id: C_DOCS, card_name: "Write docs", due: "2026-11-24T17:30" });
  expect(t.calls.at(-1)?.args.due).toBe("2026-11-24T23:30:00.000Z");
});

test("move_card: moves within a board, and across boards with the new board id", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("move_card", { to_board_name: "Launch", card_id: C_LOGIN, card_name: "Fix login bug", to_list_id: L_DONE, to_list_name: "Done" });
  expect(r).toMatchObject({ moved: true, from: "Launch · Doing", to: "Launch · Done" });
  expect(t.calls.at(-1)?.args).toEqual({ idCard: C_LOGIN, idList: L_DONE });

  await call("move_card", { to_board_name: "Home", card_id: C_DOCS, card_name: "Write docs", to_list_id: L_ERRANDS, to_list_name: "Errands" });
  expect(t.calls.at(-1)?.args).toEqual({ idCard: C_DOCS, idList: L_ERRANDS, idBoard: B_HOME });
});

test("move_card: refuses a list id that isn't the list on the card, and skips a no-op move", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const wrong = await call("move_card", { to_board_name: "Launch", card_id: C_LOGIN, card_name: "Fix login bug", to_list_id: L_TODO, to_list_name: "Done" });
  expect(wrong.error).toContain('"To Do" on "Launch", not "Done" on "Launch"');
  const same = await call("move_card", { to_board_name: "Launch", card_id: C_DOCS, card_name: "Write docs", to_list_id: L_TODO, to_list_name: "To Do" });
  expect(same.moved).toBe(false);
  expect(t.writes()).toEqual([]);
});

test("archive_card: archives once; an archived card is left alone", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("archive_card", { card_id: C_GROCERIES, card_name: "Groceries" });
  expect(r).toMatchObject({ archived: true, changed: true });
  expect(t.cards.find((c) => c.id === C_GROCERIES)?.closed).toBe(true);
  const again = await call("archive_card", { card_id: C_GROCERIES, card_name: "Groceries" });
  expect(again.changed).toBe(false);
  expect(t.writes()).toEqual(["TRELLO_UPDATE_CARDS_BY_ID_CARD"]);
});

// ---------------------------------------------------------------- comments and checklists

test("add_comment: posts the comment text as given", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("add_comment", { card_id: C_LOGIN, card_name: "Fix login bug", text: "  Fixed in #42 " });
  expect(r.commented).toBe(true);
  expect(t.calls.at(-1)?.args).toEqual({ idCard: C_LOGIN, text: "Fixed in #42" });
});

test("add_checklist_item: uses the card's only checklist, or makes one when there is none", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("add_checklist_item", { card_id: C_DOCS, card_name: "Write docs", item: "Publish" });
  expect(r.checklist).toMatchObject({ name: "Steps", items: 3 });

  const fresh = await call("add_checklist_item", { card_id: C_LOGIN, card_name: "Fix login bug", item: "Add a test" });
  expect(fresh.checklist).toMatchObject({ name: "Checklist", items: 1 });
  expect(t.writes()).toEqual([
    "TRELLO_ADD_CHECKLISTS_CHECK_ITEMS_BY_ID_CHECKLIST",
    "TRELLO_ADD_CARDS_CHECKLISTS_BY_ID_CARD",
    "TRELLO_ADD_CHECKLISTS_CHECK_ITEMS_BY_ID_CHECKLIST",
  ]);
});

test("add_checklist_item: with several checklists and none named, it asks which", async () => {
  const t = makeTrello();
  t.checklists.push({ id: "d00000000000000000000077", idCard: C_DOCS, name: "QA", checkItems: [] });
  const { call } = await connect(t.execute);
  const r = await call("add_checklist_item", { card_id: C_DOCS, card_name: "Write docs", item: "Publish" });
  expect(r.error).toContain('2 checklists: "Steps", "QA"');
  const named = await call("add_checklist_item", { card_id: C_DOCS, card_name: "Write docs", item: "Publish", checklist_name: "qa" });
  expect(named.checklist.name).toBe("QA");
});

test("check_item: ticks an item by name, and does nothing when it's already in that state", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("check_item", { card_id: C_DOCS, card_name: "Write docs", item_name: "review", state: "complete" });
  expect(r).toMatchObject({ changed: true, item: { name: "Review", state: "complete" } });
  const again = await call("check_item", { card_id: C_DOCS, card_name: "Write docs", item_name: "Draft", state: "complete" });
  expect(again.changed).toBe(false);
  expect(t.writes()).toEqual(["TRELLO_UPDATE_CHECKLIST_ITEM_BY_IDS"]);
});

// ---------------------------------------------------------------- members

test("assign_card: \"me\" assigns the user; a board member is checked by id and name", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const already = await call("assign_card", { card_id: C_LOGIN, card_name: "Fix login bug", member_id: "me", member_name: "Pat Lee" });
  expect(already.changed).toBe(false);

  const r = await call("assign_card", { card_id: C_LOGIN, card_name: "Fix login bug", member_id: SAM.id, member_name: "sam rivera" });
  expect(r.changed).toBe(true);
  expect(t.calls.at(-1)?.args).toEqual({ idCard: C_LOGIN, value: SAM.id });

  const wrong = await call("assign_card", { card_id: C_DOCS, card_name: "Write docs", member_id: SAM.id, member_name: "Pat Lee" });
  expect(wrong.error).toContain("not Pat Lee");
  expect(t.writes()).toEqual(["TRELLO_ADD_MEMBER_TO_CARD"]);
});

test("assign_card: someone who isn't on the card's board is refused", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("assign_card", { card_id: C_GROCERIES, card_name: "Groceries", member_id: SAM.id, member_name: "Sam Rivera" });
  expect(r.error).toContain("isn't a member of the board");
  expect(t.writes()).toEqual([]);
});

test("unassign_card: removes a member, and says so when they weren't on the card", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("unassign_card", { card_id: C_DOCS, card_name: "Write docs", member_id: SAM.id, member_name: "samr" });
  expect(r.changed).toBe(true);
  expect(t.cards.find((c) => c.id === C_DOCS)?.idMembers).toEqual([ME.id]);
  const again = await call("unassign_card", { card_id: C_DOCS, card_name: "Write docs", member_id: SAM.id, member_name: "Sam Rivera" });
  expect(again.changed).toBe(false);
});
