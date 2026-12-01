/**
 * The confirmation cards, checked against what VoiceOS actually does with them.
 *
 * The contract below was read out of the installed VoiceOS app
 * (/Applications/VoiceOS.app, Contents/Resources/app.asar):
 *
 * - out/renderer/assets/index-*.js and out/main/main.js define the same zod
 *   `uiBlockSchema` / `toolSchema` / `manifestSchema`. The main process runs
 *   `validateManifest()` at install: one invalid prop anywhere fails the whole
 *   integration. The objects are plain `z.object` (not strict), so unknown
 *   props are silently stripped. VIEW_SCHEMA below mirrors that schema; it is
 *   strict here on purpose, because a prop VoiceOS strips does nothing.
 * - Text templates: `resolveText` replaces /\{\{\s*([\w.]+)\s*\}\}/ with
 *   `toDisplayString(arg)`, and a missing/null argument becomes "" (never raw
 *   braces). Card `title` and action `label` are NOT templated.
 * - textField: `currentInputValue` shows the edit if there is one, otherwise
 *   the argument. `label` is drawn above the input (with " *" when
 *   `required`); without a label only the placeholder shows, and only while
 *   the field is empty.
 * - `required`: `unmetRequiredBinds` disables the confirm button while a
 *   required field's value trims to "". Nothing explains why.
 * - Edits: `buildUpdatedInput` sends only the keys the user touched, as
 *   strings (a cleared field is ""); the host merges them over the model's
 *   arguments (`resolveIntentConfirmation`: `{ ...args, ...edits }`).
 * - Actions: the first confirm item is drawn as the glass primary button and
 *   its `color` is ignored; `color` only tints the other buttons.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { MANIFEST_PATH } from "../scripts/build-manifest.ts";
import { B_HOME, C_DOCS, C_LOGIN, connect, id, L_DONE, makeTrello, ME, SAM } from "./fake.ts";

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
const tools: any[] = manifest.tools;
const confirmed = tools.filter((t) => t.confirmation);
const tool = (name: string) => tools.find((t) => t.name === name);

// ---------------------------------------------------------------- VoiceOS's schema (renderer + main process)

const color = z.enum(["default", "muted", "subtle", "accent", "success", "warning", "danger", "onAccent"]);
const space = z.enum(["none", "xs", "sm", "md", "lg", "xl"]);
const base = { id: z.string().optional(), visibleIf: z.string().optional() };
const block: z.ZodType<any> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({ ...base, type: z.literal("stack"), direction: z.enum(["vertical", "horizontal"]).optional(), gap: space.optional(), align: z.enum(["start", "center", "end", "stretch"]).optional(), children: z.array(block) }).strict(),
    z.object({ ...base, type: z.literal("card"), title: z.string().optional(), icon: z.string().optional(), children: z.array(block), footer: z.array(block).optional() }).strict(),
    z.object({ ...base, type: z.literal("text"), text: z.string(), variant: z.enum(["title", "subtitle", "body", "caption", "mono"]).optional(), color: color.optional(), maxLines: z.number().int().positive().optional() }).strict(),
    z.object({ ...base, type: z.literal("markdown"), text: z.string() }).strict(),
    z.object({ ...base, type: z.literal("keyValue"), rows: z.array(z.object({ label: z.string(), value: z.string(), color: color.optional() }).strict()) }).strict(),
    z.object({ ...base, type: z.literal("badge"), text: z.string(), color: color.optional() }).strict(),
    z.object({ ...base, type: z.literal("divider") }).strict(),
    z.object({ ...base, type: z.literal("textField"), bind: z.string(), label: z.string().optional(), required: z.boolean().optional(), placeholder: z.string().optional(), multiline: z.boolean().optional() }).strict(),
    z.object({ ...base, type: z.literal("select"), bind: z.string(), label: z.string().optional(), required: z.boolean().optional(), options: z.array(z.object({ label: z.string(), value: z.string() }).strict()) }).strict(),
    z.object({ ...base, type: z.literal("toggle"), bind: z.string(), label: z.string().optional(), required: z.boolean().optional() }).strict(),
    z.object({
      ...base,
      type: z.literal("actions"),
      items: z.array(z.object({ label: z.string(), role: z.enum(["confirm", "cancel", "copy", "openUrl", "custom"]).optional(), value: z.string().optional(), actionId: z.string().optional(), icon: z.string().optional(), color: color.optional() }).strict()),
    }).strict(),
  ]),
);
const VIEW_SCHEMA = z.object({ schemaVersion: z.number().int().positive(), root: block }).strict();
const TOOL_SCHEMA = z.object({
  name: z.string().min(1).regex(/^[a-z][a-z0-9_]*$/),
  title: z.string().optional(),
  description: z.string().min(1),
  inputSchema: z.record(z.unknown()),
  uiCallable: z.boolean().optional(),
  disabled: z.boolean().optional(),
  disabledReason: z.string().trim().min(1).max(200).optional(),
  visibility: z.enum(["user", "agent"]).optional(),
  hidePermissionToggle: z.boolean().optional(),
  execution: z.object({ mode: z.enum(["sync", "background"]), estimatedDurationMs: z.number().int().positive().optional() }).optional(),
  confirmation: VIEW_SCHEMA.optional(),
}).strict();
const MANIFEST_SCHEMA = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^[a-z0-9]+(\.[a-z0-9-]+)+$/),
  version: z.string().regex(/^\d+\.\d+\.\d+/),
  name: z.string().min(1),
  summary: z.string().min(1).max(140),
  description: z.string().optional(),
  icon: z.string().optional(),
  supportedPlatforms: z.array(z.enum(["darwin", "win32"])).min(1).max(2).optional(),
  publisher: z.object({ id: z.string().min(1), name: z.string().min(1), url: z.string().url().optional(), verified: z.boolean().optional() }),
  runtime: z.object({ kind: z.literal("local-mcp"), command: z.string().min(1), args: z.array(z.string()).optional() }),
  permissions: z.array(z.object({ kind: z.literal("network"), domains: z.array(z.string().min(1)) })).optional(),
  preferences: z.array(z.object({
    name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
    title: z.string().min(1),
    description: z.string().optional(),
    type: z.enum(["text", "password", "boolean", "select", "number"]),
    required: z.boolean().optional(),
    default: z.union([z.string(), z.number(), z.boolean()]).optional(),
    placeholder: z.string().optional(),
  }).strict()).optional(),
  tools: z.array(TOOL_SCHEMA).min(1),
}).strict();

// ---------------------------------------------------------------- VoiceOS's card logic, ported from the renderer

const BINDING = /\{\{\s*([\w.]+)\s*\}\}/g;
const display = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));
const resolveText = (text: string, args: Record<string, unknown>) => text.replace(BINDING, (_m, k) => display(args[k]));
const bindKey = (bind: string) => /^\{\{\s*([\w.]+)\s*\}\}$/.exec(bind.trim())?.[1] ?? (/^[\w.]+$/.test(bind.trim()) ? bind.trim() : null);
const valueOf = (bind: string, args: Record<string, unknown>, edits: Record<string, string>) => {
  const k = bindKey(bind);
  if (k && Object.hasOwn(edits, k)) return edits[k];
  return k ? display(args[k]) : "";
};
const nodes = (n: any): any[] => [n, ...[...(n.children ?? []), ...(n.footer ?? [])].flatMap(nodes)];
const cardOf = (name: string) => tool(name).confirmation.root;
/** What the user reads on the card: every text line and every field's current value, in order. */
const rendered = (name: string, args: Record<string, unknown>, edits: Record<string, string> = {}) => {
  const root = cardOf(name);
  const lines: string[] = [root.title];
  for (const n of nodes(root)) {
    if (n.type === "text") lines.push(resolveText(n.text, args));
    if (n.type === "textField" || n.type === "select") lines.push(valueOf(n.bind, args, edits) || `(${n.placeholder ?? ""})`);
  }
  return lines;
};
/** The confirm button is disabled while a required field is blank (unmetRequiredBinds). */
const canConfirm = (name: string, args: Record<string, unknown>, edits: Record<string, string> = {}) =>
  nodes(cardOf(name)).filter((n) => n.required).every((n) => valueOf(n.bind, args, edits).trim() !== "");
/** What runs after the user approves: their edits (strings, "" when cleared) over the model's arguments. */
const approved = (args: Record<string, unknown>, edits: Record<string, string>) => ({ ...args, ...edits });

// ---------------------------------------------------------------- the cards are valid VoiceOS

test("the manifest passes VoiceOS's install-time schema (one bad prop would fail the whole integration)", () => {
  const r = MANIFEST_SCHEMA.safeParse(manifest);
  expect(r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`)).toEqual([]);
});

test("every card node and prop is one VoiceOS knows; nothing is silently stripped", () => {
  for (const t of confirmed) {
    const r = VIEW_SCHEMA.safeParse(t.confirmation);
    expect(r.success ? [] : r.error.issues.map((i) => `${t.name}: ${i.path.join(".")}: ${i.message}`)).toEqual([]);
  }
});

test("no custom actions, canvas or widget blocks (crossFieldChecks rejects or reroutes them)", () => {
  for (const t of confirmed) {
    for (const n of nodes(t.confirmation.root)) {
      expect(["canvas", "widget", "button"]).not.toContain(n.type);
      for (const i of n.items ?? []) expect(i.role).not.toBe("custom");
    }
  }
});

test("card titles and button labels have no {{arg}}: VoiceOS doesn't template them", () => {
  for (const t of confirmed) {
    const root = t.confirmation.root;
    expect(root.title ?? "").not.toMatch(BINDING);
    for (const n of nodes(root)) for (const i of n.items ?? []) expect(i.label).not.toMatch(BINDING);
  }
});

test("every bind is a sole {{arg}} of a string argument, so the edited string is the right type", () => {
  for (const t of confirmed) {
    for (const n of nodes(t.confirmation.root).filter((x) => "bind" in x)) {
      const k = bindKey(n.bind);
      expect(k).not.toBeNull();
      expect(t.inputSchema.properties[k!]?.type).toBe("string");
    }
  }
});

test("no text line goes blank or dangles when only the required arguments are given (a missing arg renders as \"\")", () => {
  for (const t of confirmed) {
    const props = t.inputSchema.properties ?? {};
    const args = Object.fromEntries((t.inputSchema.required ?? []).map((k: string) => [k, props[k].enum?.[0] ?? `<${k}>`]));
    for (const n of nodes(t.confirmation.root).filter((x) => x.type === "text")) {
      const line = resolveText(n.text, args);
      expect(line.trim()).not.toBe("");
      expect(line).not.toMatch(/(^|\s)[·:]\s*$|^\s*[·:]/);
    }
  }
});

// ---------------------------------------------------------------- what the user sees

// Fixed: no textField has a `label`. VoiceOS shows the placeholder only while the field is
// empty, so a pre-filled field ("2026-11-24", "Launch tasks") has nothing saying what it is, and
// `required: true` draws its " *" only next to a label.
test("every input says what it is, even when pre-filled (a label, not only a placeholder)", () => {
  const unlabeled = confirmed.flatMap((t) => nodes(t.confirmation.root).filter((n) => "bind" in n && !n.label).map((n) => `${t.name}:${n.bind}`));
  expect(unlabeled).toEqual([]);
});

test("pre-filled, update_card's three fields each carry a label", () => {
  const fields = nodes(cardOf("update_card")).filter((n) => n.type === "textField");
  expect(fields.map((n) => n.label)).toEqual(["New name", "New description (replaces the current one)", "Due"]);
});

// Fixed: the confirm button ignores `color` (only non-primary buttons are tinted), so
// Archive / Disconnect look exactly like "Create card". The only way to flag danger is text.
test("destructive cards say so in colored text, since the confirm button's danger color isn't drawn", () => {
  for (const name of ["archive_card", "disconnect_account"]) {
    const warned = nodes(cardOf(name)).some((n) => (n.type === "text" || n.type === "badge") && (n.color === "danger" || n.color === "warning"));
    expect({ name, warned }).toEqual({ name, warned: true });
  }
});

// Fixed: check_item's only "tick or untick?" signal is the end of a one-line caption that
// starts with the card name, so a long card name truncates it away.
test("check_item's complete/incomplete can't be cut off by a long card name", () => {
  // The state is either its own select, or text that no other name comes before.
  const holder = nodes(cardOf("check_item")).find((n) => n.type === "text" && n.text.includes("{{state}}"));
  const before = holder ? holder.text.slice(0, holder.text.indexOf("{{state}}")) : "";
  const clipped = !!holder && holder.maxLines !== undefined && /\{\{\w+\}\}/.test(before);
  expect(clipped).toBe(false);
});

// Fixed: the user can't fix a wrong tick/untick; a select bound to {{state}} would let them.
test("check_item lets the user correct the state (it's an enum, so a select fits)", () => {
  expect(nodes(cardOf("check_item")).some((n) => n.type === "select" && bindKey(n.bind) === "state")).toBe(true);
});

// Fixed: every other card's button names its action; check_item's says "Confirm".
test("every confirm button names the action", () => {
  for (const t of confirmed) {
    const confirm = nodes(t.confirmation.root).flatMap((n) => n.items ?? []).find((i: any) => i.role === "confirm");
    expect({ tool: t.name, label: confirm.label }).not.toEqual({ tool: t.name, label: "Confirm" });
  }
});

test("check_item wording reads right both ways", () => {
  const args = { card_id: C_DOCS, card_name: "Write docs", item_name: "Review" };
  const select = nodes(cardOf("check_item")).find((n) => n.type === "select");
  expect(select.label).toBe("Mark as");
  expect(select.options).toEqual([{ label: "Done", value: "complete" }, { label: "Not done", value: "incomplete" }]);
  expect(rendered("check_item", { ...args, state: "incomplete" }).join(" | ")).toContain("Review");
});

// Fixed: move_card shows only "To Done". Lists named Done/To Do repeat across boards, and the
// server checks only the list's name, so a Done on the wrong board passes and the card leaves its board.
test("move_card shows which board the card goes to", async () => {
  const t = makeTrello();
  const HOME_DONE = id("a", 9);
  t.lists.push({ id: HOME_DONE, idBoard: B_HOME, name: "Done", pos: 2, closed: false });
  const args = { card_id: C_LOGIN, card_name: "Fix login bug", to_board_name: "Home", to_list_id: HOME_DONE, to_list_name: "Done" };
  const shown = rendered("move_card", args).join(" | ");
  const { call } = await connect(t.execute);
  const r = await call("move_card", args);
  expect(r.to).toBe("Home · Done"); // it really moved boards
  expect(shown).toContain("Home"); // ...but the card only said "To Done"
});

// ---------------------------------------------------------------- edits do what the placeholder promises

test("create_card: Confirm stays disabled while the name is blank", () => {
  const args = { list_id: "x", list_name: "To Do", board_name: "Launch", name: "Ship v1" };
  expect(canConfirm("create_card", args)).toBe(true);
  expect(canConfirm("create_card", args, { name: "   " })).toBe(false);
  expect(canConfirm("add_comment", { card_id: "x", card_name: "y", text: "hi" }, { text: "" })).toBe(false);
  expect(canConfirm("add_checklist_item", { card_id: "x", card_name: "y", item: "Test" }, { item: "" })).toBe(false);
});

test("create_card: clearing the optional description and due fields creates a card without them", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const args = { assign: "nobody", list_id: id("a", 1), list_name: "To Do", board_name: "Launch", name: "Ship v1", description: "Tag it", due: "2026-11-24" };
  const r = await call("create_card", approved(args, { description: "", due: "" }));
  expect(r.isError).toBe(false);
  expect(t.calls.at(-1)?.args).toEqual({ idList: id("a", 1), name: "Ship v1", pos: "bottom" });
});

test("create_card: a field the model left out and the user fills in is used", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const args = { assign: "nobody", list_id: id("a", 1), list_name: "To Do", board_name: "Launch", name: "Ship v1" };
  expect(rendered("create_card", args)).toContain("(Optional, like 2026-11-20 or 2026-11-20T15:00)");
  const r = await call("create_card", approved(args, { due: "2026-11-24" }));
  expect(r.card.due).toBe("2026-11-24T18:00:00.000Z");
});

test("update_card: \"blank keeps it\" holds for each field the user clears", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const before = { ...t.cards.find((c) => c.id === C_DOCS) };
  const args = { card_id: C_DOCS, card_name: "Write docs", new_name: "Write the docs", description: "Cover setup", due: "2026-11-24" };
  const r = await call("update_card", approved(args, { description: "", due: "" }));
  expect(r.isError).toBe(false);
  expect(r.changed).toEqual(["name"]);
  const after = t.cards.find((c) => c.id === C_DOCS);
  expect(after).toMatchObject({ name: "Write the docs", desc: before.desc, due: before.due });
});

test("update_card: typing \"none\" in the due field clears the due date, as the placeholder says", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("update_card", approved({ card_id: C_DOCS, card_name: "Write docs" }, { due: "none" }));
  expect(r.isError).toBe(false);
  expect(t.cards.find((c) => c.id === C_DOCS).due).toBeNull();
});

test("update_card: clearing the only changed field lets the user approve a no-op, which then fails", async () => {
  // Pins today's behavior: the card can't know, so the server's "Nothing to change" comes after approval.
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const args = { card_id: C_DOCS, card_name: "Write docs", due: "2026-11-24" };
  expect(canConfirm("update_card", args, { due: "" })).toBe(true);
  const r = await call("update_card", approved(args, { due: "" }));
  expect(r.isError).toBe(true);
  expect(r.error).toContain("Nothing to change");
  expect(t.writes()).toEqual([]);
});

test("update_card: a spoken-style date typed into the due field is refused before anything changes", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("update_card", approved({ card_id: C_DOCS, card_name: "Write docs", new_name: "Renamed" }, { due: "Friday" }));
  expect(r.isError).toBe(true);
  expect(r.error).toContain("YYYY-MM-DD");
  expect(t.writes()).toEqual([]); // the rename didn't half-happen either
});

test("add_checklist_item: a blank checklist field means the card's only checklist", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("add_checklist_item", approved({ card_id: C_DOCS, card_name: "Write docs", item: "Publish", checklist_name: "Steps" }, { checklist_name: "" }));
  expect(r.checklist.name).toBe("Steps");
});

// Fixed: the free-text checklist field invites a new name, but a name that isn't on the card
// fails after the user approved it (only a card with no checklist gets one, always "Checklist").
test("add_checklist_item: typing a new checklist name into the field works", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("add_checklist_item", approved({ card_id: C_DOCS, card_name: "Write docs", item: "Load test" }, { checklist_name: "QA" }));
  expect(r.isError).toBe(false);
});

// ---------------------------------------------------------------- the card never says something the server doesn't do

// Fixed: with member_id "me" the server skips the member_name check, so the card can show
// "Sam Rivera" while the user is the one assigned.
test("assign_card: the member the card names is the member who gets assigned", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_LOGIN).idMembers = [];
  const { call } = await connect(t.execute);
  const args = { card_id: C_LOGIN, card_name: "Fix login bug", member_id: "me", member_name: SAM.fullName };
  expect(rendered("assign_card", args)).toContain("Sam Rivera");
  const r = await call("assign_card", args);
  const members = t.cards.find((c) => c.id === C_LOGIN).idMembers;
 
  expect({ refused: r.isError, added: members }).not.toEqual({ refused: false, added: [ME.id] });
});

test("assign_card: \"me\" with the user's own name still works", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("assign_card", { card_id: C_DOCS, card_name: "Write docs", member_id: "me", member_name: ME.fullName });
  expect(r.isError).toBe(false);
});

test("move_card: the destination can't be edited, and needn't be: a typed list name without its id would be refused", async () => {
  expect(nodes(cardOf("move_card")).some((n) => "bind" in n)).toBe(false);
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("move_card", approved({ card_id: C_LOGIN, card_name: "Fix login bug", to_board_name: "Launch", to_list_id: L_DONE, to_list_name: "Done" }, { to_list_name: "Doing" }));
  expect(r.isError).toBe(true);
  expect(t.writes()).toEqual([]);
});

test("no argument the server re-checks against Trello is editable on the card", () => {
  const rechecked = ["card_name", "list_name", "board_name", "to_list_name", "member_name", "item_name"];
  for (const t of confirmed) {
    for (const n of nodes(t.confirmation.root).filter((x) => "bind" in x)) expect(rechecked).not.toContain(bindKey(n.bind));
  }
});
