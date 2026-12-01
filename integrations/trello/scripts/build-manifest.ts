/**
 * Writes voiceos.integration.json: the integration's identity, plus every tool
 * exactly as server.ts registers it (name, title, description, input schema)
 * and the confirmation cards below for the tools that change something.
 *
 *   bun scripts/build-manifest.ts
 *
 * Local tooling, not shipped. Run it after changing a tool or a card, then
 * Reload the integration in VoiceOS (it caches the manifest at install).
 * tests/manifest.test.ts fails when the manifest and server.ts drift apart.
 *
 * Confirmations are declarative "card"s, not HTML widgets: VoiceOS gives a
 * card's footer a real Cancel button, while a widget confirmation only gets a
 * floating Confirm. `{{arg}}` shows an argument; a textField's `bind` lets the
 * user edit it, and the edited value is what runs.
 */
import { writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, VERSION } from "../server.ts";

export const MANIFEST_PATH = new URL("../voiceos.integration.json", import.meta.url);

// VoiceOS draws the confirm button as its own glass button and ignores `color`
// on it, so a destructive card says so in red text instead (warning()).
const actions = (confirm: string) => [
  { type: "actions", items: [{ label: "Cancel", role: "cancel" }, { label: confirm, role: "confirm" }] },
];
const title = (text: string) => ({ type: "text", text, variant: "title", maxLines: 2 });
const subtitle = (text: string) => ({ type: "text", text, variant: "subtitle", maxLines: 2 });
const caption = (text: string) => ({ type: "text", text, variant: "caption" });
const muted = (text: string) => ({ type: "text", text, color: "muted" });
const warning = (text: string) => ({ type: "text", text, color: "danger" });
/** A labeled input: VoiceOS hides the placeholder once the field has a value, so the label says what it is. */
const field = (bind: string, label: string, placeholder: string, extra: object = {}) => ({ type: "textField", bind: `{{${bind}}}`, label, placeholder, ...extra });
const column = (...children: object[]) => ({ type: "stack", direction: "vertical", gap: "md", children });
/** Two lines that belong together (a label line over its value). */
const pair = (...children: object[]) => ({ type: "stack", direction: "vertical", gap: "xs", children });
const card = (cardTitle: string, children: object[], confirm: string) => ({
  type: "card",
  title: cardTitle,
  children: [column(...children)],
  footer: actions(confirm),
});

export const CONFIRMATIONS: Record<string, object> = {
  create_card: card(
    "New card",
    [
      pair(caption("In"), subtitle("{{list_name}} · {{board_name}}")),
      field("name", "Name", "Card name", { required: true }),
      field("description", "Description", "Optional", { multiline: true }),
      field("due", "Due", "Optional, like 2026-11-20 or 2026-11-20T15:00"),
      {
        type: "select",
        bind: "{{assign}}",
        label: "Assign to",
        options: [{ label: "Me", value: "me" }, { label: "No one", value: "nobody" }],
      },
    ],
    "Create card",
  ),
  update_card: card(
    "Update card",
    [
      title("{{card_name}}"),
      muted("Blank fields stay as they are."),
      field("new_name", "New name", "Keep the current name"),
      field("description", "New description (replaces the current one)", "Keep the current description, or type none to clear it", { multiline: true }),
      field("due", "Due", "Keep the current date, or type none to clear it"),
    ],
    "Save changes",
  ),
  move_card: card("Move card", [title("{{card_name}}"), pair(caption("To"), subtitle("{{to_list_name}} · {{to_board_name}}"))], "Move card"),
  archive_card: card(
    "Archive card",
    [title("{{card_name}}"), warning("It will disappear from the board."), muted("You can restore it later by asking to restore the card.")],
    "Archive",
  ),
  restore_card: card("Restore card", [title("{{card_name}}"), muted("It goes back to its list.")], "Restore"),
  add_comment: card(
    "Add comment",
    [pair(caption("On"), subtitle("{{card_name}}")), field("text", "Comment", "Write a comment", { multiline: true, required: true })],
    "Add comment",
  ),
  add_checklist_item: card(
    "Add checklist item",
    [
      pair(caption("On"), subtitle("{{card_name}}")),
      field("item", "Item", "Checklist item", { required: true }),
      field("checklist_name", "Checklist", "Blank: the card's checklist, or a new one"),
    ],
    "Add item",
  ),
  check_item: card(
    "Checklist item",
    [
      title("{{item_name}}"),
      pair(caption("On"), subtitle("{{card_name}}")),
      { type: "select", bind: "{{state}}", label: "Mark as", options: [{ label: "Done", value: "complete" }, { label: "Not done", value: "incomplete" }] },
    ],
    "Update item",
  ),
  assign_card: card("Assign card", [title("{{member_name}}"), pair(caption("Add to"), subtitle("{{card_name}}"))], "Assign"),
  unassign_card: card(
    "Unassign card",
    [title("{{member_name}}"), pair(caption("Remove from"), subtitle("{{card_name}}")), warning("They'll be taken off the card.")],
    "Unassign",
  ),
  disconnect_account: card(
    "Disconnect Trello",
    [
      warning("VoiceOS will stop working with your Trello boards and cards."),
      muted("Nothing in Trello is changed. You can connect again any time."),
    ],
    "Disconnect",
  ),
};

export const BASE = {
  schemaVersion: 1,
  id: "com.voiceos.generated.trello-composio",
  version: VERSION,
  name: "Trello",
  summary: "Browse your Trello boards and cards, and create, move, update, assign, comment on and archive cards by voice.",
  description:
    "VoiceOS integration for Trello, connected through Composio: connect or disconnect Trello by voice. See your boards, lists and the cards assigned to you (overdue first), search cards, and open a card's description, checklists and comments. Create cards, rename them or change their description and due date, move them between lists, archive and restore them, comment, add and tick checklist items, and assign or unassign members. Every change shows a confirmation card first.",
  supportedPlatforms: ["darwin", "win32"],
  publisher: { id: "pub_user", name: "Made in VoiceOS" },
  runtime: { kind: "local-mcp", command: "/bin/zsh", args: ["run.sh"] },
  permissions: [{ kind: "network", domains: ["backend.composio.dev"] }],
  preferences: [
    {
      name: "COMPOSIO_API_KEY",
      title: "Composio API key",
      description: "API key from API Keys in your Composio dashboard at platform.composio.dev (Platform workspace, not For You).",
      type: "password",
      required: true,
    },
  ],
  icon: "icon.png",
};

/** The tools exactly as the server lists them over MCP. */
export async function listedTools(): Promise<any[]> {
  const never = async () => {
    throw new Error("not called while listing tools");
  };
  const server = createServer({ execute: never, request: never, userId: "voiceos-build" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "build-manifest", version: "1.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}

/** A manifest tool entry: the listed tool, minus JSON Schema's `$schema`, plus its confirmation card. */
export function manifestTool(tool: any) {
  const { $schema, ...inputSchema } = tool.inputSchema ?? {};
  const confirmation = CONFIRMATIONS[tool.name];
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema,
    ...(confirmation ? { confirmation: { schemaVersion: 1, root: confirmation } } : {}),
  };
}

export async function buildManifest() {
  const tools = await listedTools();
  const unknown = Object.keys(CONFIRMATIONS).filter((n) => !tools.some((t) => t.name === n));
  if (unknown.length) throw new Error(`Confirmation cards for tools the server doesn't register: ${unknown.join(", ")}`);
  return { ...BASE, tools: tools.map(manifestTool) };
}

if (import.meta.main) {
  const manifest = await buildManifest();
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`Wrote ${manifest.tools.length} tools (${Object.keys(CONFIRMATIONS).length} with confirmation cards) to voiceos.integration.json`);
}
