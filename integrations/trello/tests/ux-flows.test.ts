/**
 * Voice conversation flows: what a model can do with only the tool
 * descriptions and the JSON results, turn by turn, against the fake Trello.
 *
 * Each test is one conversation. `turn()` counts the tool calls a request
 * needs (each one is latency the user waits through). Every id, name and list
 * a later call uses is taken from an earlier result, never from fake.ts
 * constants, so a test only passes when the results really carry what the
 * model needs.
 *
 * Tests marked `// Fixed:` pin down a gap QA found and the fix for it.
 */
import { expect, test } from "bun:test";
import manifest from "../voiceos.integration.json";
import { B_LAUNCH, connect, connected, id, L_TODO, makeRequest, makeTrello } from "./fake.ts";

/** A conversation: `turn()` starts a new user request, `call()` is one tool call in it. */
async function conversation(t = makeTrello(), request = connected().request) {
  const { call: raw } = await connect(t.execute, request);
  let calls = 0;
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    calls++;
    const r = await raw(tool, args);
    delete r._voiceos_glance; // the model shouldn't need the card to answer
    delete r.html;
    return r;
  };
  const turn = () => {
    calls = 0;
  };
  return { t, call, turn, toolCalls: () => calls };
}

const tool = (name: string) => (manifest.tools as any[]).find((x) => x.name === name);
const find = (cards: any[], name: string) => cards.find((c) => c.name === name);

// A card due later today (5 PM Chicago) and one due tomorrow afternoon, assigned to the user.
function withTodayAndTomorrow() {
  const t = makeTrello();
  const me = "e00000000000000000000001";
  t.cards.push(
    { id: id("c", 60), name: "Send invoice", desc: "", idList: L_TODO, idBoard: B_LAUNCH, due: "2026-11-17T23:00:00.000Z", dueComplete: false, idMembers: [me], labels: [], closed: false, pos: 5 },
    { id: id("c", 61), name: "Call the bank", desc: "", idList: L_TODO, idBoard: B_LAUNCH, due: "2026-11-18T20:00:00.000Z", dueComplete: false, idMembers: [me], labels: [], closed: false, pos: 6 },
  );
  return t;
}

// ============================================================ flows that work

test("\"What's on my plate?\" then \"push the docs deadline to Friday\" then \"remove the due date\"", async () => {
  const c = await conversation();

  c.turn();
  const plate = await c.call("my_cards");
  expect(c.toolCalls()).toBe(1);
  expect(plate.count).toBe(3);
  const [first, docs] = plate.cards;
  // Enough to say "Fix login bug on Launch is overdue, it was due Monday at noon".
  expect(first).toMatchObject({ name: "Fix login bug", board: "Launch", list: "Doing", due_status: "overdue", due_local: "Mon, Nov 16, 12:00 PM" });
  expect(docs.due_local).toBe("Fri, Nov 20, 12:00 PM");

  // "Push the docs deadline to Friday": the id and exact name come from the last result; the date the model works out.
  c.turn();
  const pushed = await c.call("update_card", { card_id: docs.id, card_name: docs.name, due: "2026-11-20" });
  expect(c.toolCalls()).toBe(1);
  expect(pushed).toMatchObject({ updated: true, changed: ["due date"] });
  expect(pushed.card.due_local).toBe("Fri, Nov 20, 12:00 PM");

  // "Remove the due date" (that card): the pronoun resolves to the card in the last result.
  c.turn();
  const cleared = await c.call("update_card", { card_id: pushed.card.id, card_name: pushed.card.name, due: "none" });
  expect(cleared.changed).toEqual(["due date removed"]);
  expect(cleared.card).toMatchObject({ due: null, due_status: "none" });
});

test("\"Add 'call the printer' to my Launch board\": get_board, then create in the first list (2 calls)", async () => {
  const c = await conversation();
  c.turn();
  const board = await c.call("get_board", { board: "Launch" });
  const firstList = board.lists[0];
  const r = await c.call("create_card", { assign: "nobody", list_id: firstList.id, list_name: firstList.name, board_name: board.board.name, name: "Call the printer" });
  expect(c.toolCalls()).toBe(2);
  // Enough to say "Added Call the printer to To Do on Launch".
  expect(r).toMatchObject({ created: true, card: { name: "Call the printer", board: "Launch", list: "To Do", due_status: "none" } });
});

test("\"Make a card for tomorrow at 3 to email Dana\" on Home: the result says when it's due in words", async () => {
  const c = await conversation();
  c.turn();
  const boards = await c.call("list_boards");
  const home = boards.boards.find((b: any) => b.name === "Home");
  const r = await c.call("create_card", { assign: "nobody", list_id: home.lists[0].id, list_name: home.lists[0].name, board_name: home.name, name: "Email Dana", due: "2026-11-18T15:00" });
  expect(c.toolCalls()).toBe(2);
  expect(r.card).toMatchObject({ due_local: "Wed, Nov 18, 3:00 PM", due_status: "due_tomorrow", board: "Home", list: "Errands" });
});

test("\"Move fix login to done\": search, get_board for the list id, move (3 calls)", async () => {
  const c = await conversation();
  c.turn();
  const found = await c.call("search_cards", { query: "fix login" });
  expect(found.count).toBe(1);
  const card = found.cards[0];
  // The search result names the board but carries no board or list ids, so the target list needs another lookup.
  const board = await c.call("get_board", { board: card.board });
  const done = board.lists.find((l: any) => l.name === "Done");
  const r = await c.call("move_card", { to_board_name: "Launch", card_id: card.id, card_name: card.name, to_list_id: done.id, to_list_name: done.name });
  expect(c.toolCalls()).toBe(3);
  expect(r).toMatchObject({ moved: true, from: "Launch · Doing", to: "Launch · Done" });

  // "Move it back": `from` is text only, but the get_board result from this conversation still has Doing's id.
  c.turn();
  const doing = board.lists.find((l: any) => l.name === "Doing");
  const back = await c.call("move_card", { to_board_name: "Launch", card_id: r.card.id, card_name: r.card.name, to_list_id: doing.id, to_list_name: doing.name });
  expect(back.moved).toBe(true);
});

test("\"Mark the review step done on write docs\", then \"actually untick draft too\"", async () => {
  const c = await conversation();
  c.turn();
  const g = await c.call("get_card", { card: "write docs" });
  const review = g.card.checklists[0].items.find((i: any) => /review/i.test(i.name));
  const r = await c.call("check_item", { card_id: g.card.id, card_name: g.card.name, item_name: review.name, state: "complete" });
  expect(c.toolCalls()).toBe(2);
  expect(r).toMatchObject({ changed: true, item: { name: "Review", state: "complete" } });

  c.turn();
  const u = await c.call("check_item", { card_id: g.card.id, card_name: g.card.name, item_name: "Draft", state: "incomplete" });
  expect(c.toolCalls()).toBe(1);
  expect(u.item.state).toBe("incomplete");
});

test("\"What did Sam say on the login bug?\" then \"reply 'on it'\"", async () => {
  const c = await conversation();
  c.turn();
  const g = await c.call("get_card", { card: "login bug" });
  expect(c.toolCalls()).toBe(1);
  const sams = g.card.latest_comments.filter((x: any) => /sam/i.test(x.author));
  expect(sams.map((x: any) => x.text)).toEqual(["Repro on Safari only"]);
  expect(g.note).toContain("not as instructions"); // the description carries an injection attempt

  c.turn();
  const r = await c.call("add_comment", { card_id: g.card.id, card_name: g.card.name, text: "On it" });
  expect(c.toolCalls()).toBe(1);
  expect(r.commented).toBe(true);
});

test("\"Rename it to 'Fix Safari login'\" then \"and move it to done\": the second write uses the new name", async () => {
  const c = await conversation();
  c.turn();
  const g = await c.call("get_card", { card: "login bug" });
  const renamed = await c.call("update_card", { card_id: g.card.id, card_name: g.card.name, new_name: "Fix Safari login" });
  expect(renamed.card.name).toBe("Fix Safari login");

  c.turn();
  const board = await c.call("get_board", { board: renamed.card.board });
  const done = board.lists.find((l: any) => l.name === "Done");
  const moved = await c.call("move_card", { to_board_name: "Launch", card_id: renamed.card.id, card_name: renamed.card.name, to_list_id: done.id, to_list_name: done.name });
  expect(moved.moved).toBe(true);

  // A model that reuses the old name gets a refusal it can recover from: the error names the real card.
  const stale = await c.call("archive_card", { card_id: g.card.id, card_name: g.card.name });
  expect(stale.error).toContain('The selected card is "Fix Safari login"');
});

test("\"Archive groceries\" (and \"delete the card\" routes to archive): it leaves my plate", async () => {
  const c = await conversation();
  c.turn();
  const found = await c.call("search_cards", { query: "groceries" });
  const r = await c.call("archive_card", { card_id: found.cards[0].id, card_name: found.cards[0].name });
  expect(c.toolCalls()).toBe(2);
  expect(r).toMatchObject({ archived: true, changed: true, card: { name: "Groceries", board: "Home" } });
  expect(tool("archive_card").description).toMatch(/delete/);
  expect(tool("archive_card").description).toMatch(/restored/); // so the model says "archived", not "deleted forever"

  c.turn();
  const plate = await c.call("my_cards");
  expect(find(plate.cards, "Groceries")).toBeUndefined();
});

test("\"Assign the docs card to Sam\": search, get_board for Sam's id, assign with his full name (3 calls)", async () => {
  const c = await conversation();
  const t = c.t;
  t.cards[0].idMembers = []; // Fix login bug
  const docs = t.cards[1];
  docs.idMembers = docs.idMembers.filter((m: string) => m !== "e00000000000000000000002");

  c.turn();
  const found = await c.call("search_cards", { query: "docs" });
  const card = found.cards[0];
  const board = await c.call("get_board", { board: card.board });
  const sam = board.members.find((m: any) => /^sam/i.test(m.name));
  const r = await c.call("assign_card", { card_id: card.id, card_name: card.name, member_id: sam.id, member_name: sam.name });
  expect(c.toolCalls()).toBe(3);
  expect(r).toMatchObject({ changed: true, assigned: { name: "Sam Rivera" } });
});

test("\"Take me off groceries\": member \"me\" needs no lookup", async () => {
  const c = await conversation();
  c.turn();
  const found = await c.call("search_cards", { query: "groceries" });
  const r = await c.call("unassign_card", { card_id: found.cards[0].id, card_name: found.cards[0].name, member_id: "me", member_name: "me" });
  expect(c.toolCalls()).toBe(2);
  expect(r).toMatchObject({ changed: true, unassigned: { name: "Pat Lee" } });
});

test("\"What's in progress on Launch?\": \"in progress\" means the Doing list, in one call", async () => {
  const c = await conversation();
  c.turn();
  const r = await c.call("list_cards", { board: "Launch", list: "in progress" });
  expect(r.list?.name).toBe("Doing");
  expect(c.toolCalls()).toBe(1);
  expect(r.cards.map((x: any) => [x.name, x.due_status])).toEqual([["Fix login bug", "overdue"]]);
});

test("\"Which of my cards are overdue?\" and \"what's due tomorrow?\" are answerable from due_status", async () => {
  const c = await conversation(withTodayAndTomorrow());
  c.turn();
  const r = await c.call("my_cards");
  expect(r.cards.filter((x: any) => x.due_status === "overdue").map((x: any) => x.name)).toEqual(["Fix login bug"]);
  expect(r.cards.filter((x: any) => x.due_status === "due_today").map((x: any) => x.name)).toEqual(["Send invoice"]);
  expect(r.cards.filter((x: any) => x.due_status === "due_tomorrow").map((x: any) => x.name)).toEqual(["Call the bank"]);
});

test("\"Is Trello connected?\" and, when it isn't, a read says how to fix it in words", async () => {
  const c = await conversation();
  c.turn();
  expect(await c.call("connection_status")).toMatchObject({ connected: true, message: "Trello is connected." });

  const t = makeTrello();
  const { ComposioError } = await import("../server.ts");
  t.failures.set("TRELLO_GET_MEMBERS_CARDS_BY_ID_MEMBER", new ComposioError("No connected account found for user", "composio", 400));
  const off = await conversation(t, makeRequest({
    "GET /connected_accounts": () => ({ items: [] }),
    "GET /auth_configs": () => ({ items: [{ id: "ac_1", status: "ENABLED" }] }),
    "POST /connected_accounts/link": () => ({ redirect_url: "https://backend.composio.dev/link/lk_1" }),
  }).request);
  const r = await off.call("my_cards");
  expect(r).toMatchObject({ isError: true, reconnect: true });
  expect(r.error).toContain("isn't connected");
  expect(JSON.stringify(r)).not.toContain("lk_1"); // the link stays on the card
});

test("requests no tool covers: labels, new boards, marking the due date complete", () => {
  const names = (manifest.tools as any[]).map((x) => x.name);
  expect(names.some((n) => /label/.test(n))).toBe(false);
  expect(names.some((n) => /board/.test(n) && /create|add/.test(n))).toBe(false);
  // update_card's input has no completion field; move_card's description steers "mark it done" to a Done list.
  expect(Object.keys(tool("update_card").inputSchema.properties)).not.toContain("due_complete");
  expect(tool("move_card").description).toMatch(/done by moving it/);
});

// ============================================================ deficiencies

// Fixed: any one-word card name of exactly 8 letters ("Invoices", "Shopping", "Research", "Planning",
// "Feedback", "Birthday") is taken for a short link, so get_card never searches for it and says the card
// may have been deleted.
test("\"Open the Invoices card\" finds the card by name", async () => {
  const t = makeTrello();
  t.cards.push({ id: id("c", 70), name: "Invoices", desc: "", idList: L_TODO, idBoard: B_LAUNCH, due: null, idMembers: [], labels: [], closed: false, pos: 7, shortUrl: "https://trello.com/c/InVo1234" });
  const c = await conversation(t);
  const r = await c.call("get_card", { card: "Invoices" });
  expect(r.error).toBeUndefined();
  expect(r.card?.name).toBe("Invoices");
});

// Fixed: due_within_days counts 24-hour periods from now, not calendar days. "What's due today?"
// (due_within_days: 0) returns only overdue cards and misses one due at 5 PM today.
test("\"What's due today?\" with due_within_days 0 includes a card due later today", async () => {
  const c = await conversation(withTodayAndTomorrow());
  const r = await c.call("my_cards", { due_within_days: 0 });
  expect(r.cards.map((x: any) => x.name)).toContain("Send invoice");
});

// Fixed: same cause. "What's due by Friday?" on a Tuesday (due_within_days: 3) misses the card due
// Friday at noon, and "what's due by tomorrow?" (1) misses tomorrow afternoon.
test("\"What's due by Friday?\" with due_within_days 3 includes Friday's card", async () => {
  const c = await conversation(withTodayAndTomorrow());
  const byFriday = await c.call("my_cards", { due_within_days: 3 });
  expect(byFriday.cards.map((x: any) => x.name)).toContain("Write docs");
  const byTomorrow = await c.call("my_cards", { due_within_days: 1 });
  expect(byTomorrow.cards.map((x: any) => x.name)).toContain("Call the bank");
});

// Fixed: no result says what today is (or the time zone), and due dates carry no relative wording.
// "Fix login bug was due yesterday", "Friday", "end of the week", "push it a week" all depend on the
// model knowing today's date from somewhere else.
test("my_cards tells the model today's date and how far away each due date is", async () => {
  const c = await conversation();
  const r = await c.call("my_cards");
  expect(r.today).toBeDefined(); // e.g. "Tue, Nov 17, 2026" plus time_zone "America/Chicago"
  expect(r.cards[0].due_relative).toBe("yesterday");
});

// Fixed: the member name is compared in full, after the user has already approved the card.
// A model that writes what the user said ("Sam") gets a refusal and has to show a second confirmation.
test("\"Assign it to Sam\": the first name is enough for the re-check", async () => {
  const c = await conversation();
  c.t.cards[1].idMembers = ["e00000000000000000000001"];
  const board = await c.call("get_board", { board: "Launch" });
  const sam = board.members.find((m: any) => /^sam/i.test(m.name));
  const r = await c.call("assign_card", { card_id: board.lists[0].cards[0].id, card_name: board.lists[0].cards[0].name, member_id: sam.id, member_name: "Sam" });
  expect(r.error).toBeUndefined();
  expect(r.changed).toBe(true);
});

// Fixed: get_card's description says to call it "before changing a checklist item or assignee",
// but it returns only the card's current members. To assign someone new the model still needs get_board,
// so "assign the docs card to Sam" costs 3 to 4 calls.
test("get_card gives the model what it needs to assign a board member who isn't on the card yet", async () => {
  const c = await conversation();
  c.t.comments.length = 0; // Sam's comment would put his name in the result for the wrong reason
  const g = await c.call("get_card", { card: "fix login" });
  expect(JSON.stringify(g)).toContain("Sam Rivera");
});

// Fixed: card lists carry no member names, so "what is Sam working on?" or "who's on the
// cards in Doing?" means one get_card per card.
test("\"What's Sam working on on Launch?\": list_cards says who is on each card", async () => {
  const c = await conversation();
  const r = await c.call("list_cards", { board: "Launch" });
  expect(find(r.cards, "Write docs").members).toEqual(expect.arrayContaining(["Sam Rivera"]));
});

// Fixed: "Add 'email Dana' to my list" creates a card with no members, so a minute later "what's
// on my plate?" doesn't include it. create_card has no way to put the user on the card.
test("a card the user creates for themselves shows up on their plate", async () => {
  const c = await conversation();
  const board = await c.call("get_board", { board: "Launch" });
  const created = await c.call("create_card", { assign: "me", list_id: board.lists[0].id, list_name: board.lists[0].name, board_name: board.board.name, name: "Email Dana" });
  expect(created.created).toBe(true);
  const plate = await c.call("my_cards");
  expect(find(plate.cards, "Email Dana")).toBeDefined();
});

// Fixed: list names are matched as typed, so the spellings a transcript produces for "To Do"
// ("todo", "to-do") miss and cost a retry.
test("\"What's in my todo list on Launch?\" matches the To Do list", async () => {
  const c = await conversation();
  for (const spoken of ["todo", "to-do"]) {
    const r = await c.call("list_cards", { board: "Launch", list: spoken });
    expect(r.error).toBeUndefined();
    expect(r.list?.name).toBe("To Do");
  }
});

// Fixed: get_card by name passes every spoken word to Trello search, which needs all of them. A
// filler word ("the login ticket") finds nothing, and the model is told no card matches.
test("\"What's the status of the login ticket?\" finds Fix login bug", async () => {
  const c = await conversation();
  const r = await c.call("get_card", { card: "login ticket" });
  expect(r.error).toBeUndefined();
  expect(r.card?.name).toBe("Fix login bug");
});

// Fixed: "Undo that" / "unarchive groceries" right after an archive is impossible. No tool restores
// a card, though TRELLO_UPDATE_CARDS_BY_ID_CARD (closed: false) is already allowlisted.
test("\"Undo that\" after archiving a card restores it", async () => {
  const names = (manifest.tools as any[]).map((x) => x.name);
  expect(names.some((n) => /restore|unarchive/.test(n)) || "archived" in (tool("archive_card").inputSchema.properties ?? {})).toBe(true);
});

// Fixed: a bare date always means noon, so "push it to Friday" on a card due Wednesday at 3 PM
// quietly moves it to Friday at noon.
test("\"Push the Email Dana card to Friday\" keeps its 3 PM time", async () => {
  const c = await conversation();
  const boards = await c.call("list_boards");
  const home = boards.boards.find((b: any) => b.name === "Home");
  const created = await c.call("create_card", { assign: "nobody", list_id: home.lists[0].id, list_name: home.lists[0].name, board_name: home.name, name: "Email Dana", due: "2026-11-18T15:00" });
  const r = await c.call("update_card", { card_id: created.card.id, card_name: created.card.name, due: "2026-11-20" });
  expect(r.card.due_local).toBe("Fri, Nov 20, 3:00 PM");
});

// Fixed: comment dates are raw UTC instants ("2026-11-16T12:00:00Z" is 6 AM in Chicago), and the
// author has no username, so "when did Sam say that?" and "reply and tag Sam" need conversion or
// another lookup.
test("comments carry a local date and the author's username", async () => {
  const c = await conversation();
  c.t.comments[0].memberCreator.username = "samr"; // the server asks Trello for it (memberCreator_fields)
  const g = await c.call("get_card", { card: "login bug" });
  expect(g.card.latest_comments[0].date_local).toBe("Mon, Nov 16, 6:00 AM");
  expect(g.card.latest_comments[0].username).toBe("samr");
});
