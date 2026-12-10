/**
 * The manifest is what VoiceOS routes and confirms from, so it has to match
 * the server exactly. If this fails after a tool change, run
 * `bun scripts/build-manifest.ts`.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildManifest, listedTools, MANIFEST_PATH } from "../scripts/build-manifest.ts";
import { TRELLO_ACTIONS, VERSION } from "../server.ts";

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
const WRITES = ["create_card", "update_card", "add_comment", "create_list", "create_board", "disconnect_account"];

test("exactly the tools UIUC-21 approves: seven Trello tools plus the account tools", () => {
  expect(manifest.tools.map((t: any) => t.name).sort()).toEqual([
    "add_comment", "connect_account", "connection_status", "create_board", "create_card", "create_list",
    "disconnect_account", "get_card", "list_cards", "update_card",
  ]);
});

test("voiceos.integration.json is up to date with server.ts", async () => {
  expect(manifest).toEqual(JSON.parse(JSON.stringify(await buildManifest())));
});

test("versions agree, and the id never changes", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  expect(manifest.id).toBe("com.voiceos.generated.trello-composio");
  expect(manifest.version).toBe(VERSION);
  expect(pkg.version).toBe(VERSION);
});

test("Mac and Windows, and only the Composio domain", () => {
  expect(manifest.supportedPlatforms).toEqual(["darwin", "win32"]);
  expect(manifest.permissions).toEqual([{ kind: "network", domains: ["backend.composio.dev"] }]);
  expect(manifest.preferences.find((p: any) => p.name === "COMPOSIO_API_KEY")).toMatchObject({ type: "password", required: true });
});

test("every tool that changes something has a confirmation card; read tools don't", () => {
  const confirmed = manifest.tools.filter((t: any) => t.confirmation).map((t: any) => t.name);
  expect(confirmed.sort()).toEqual([...WRITES].sort());
});

test("each confirmation card has exactly one Cancel and one confirm, in the footer", () => {
  for (const t of manifest.tools.filter((x: any) => x.confirmation)) {
    const root = t.confirmation.root;
    expect(root.type).toBe("card");
    const items = root.footer.flatMap((f: any) => f.items ?? []);
    expect(items.filter((i: any) => i.role === "cancel").length).toBe(1);
    expect(items.filter((i: any) => i.role === "confirm").length).toBe(1);
  }
});

test("every {{arg}} a card shows or binds is one of its tool's arguments, and required args are shown", () => {
  for (const t of manifest.tools.filter((x: any) => x.confirmation)) {
    const text = JSON.stringify(t.confirmation);
    const used = [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
    const props = Object.keys(t.inputSchema.properties ?? {});
    for (const arg of used) expect(props).toContain(arg);
    // Ids are checked by the server, not read by people; every name the user approves is on the card.
    for (const arg of (t.inputSchema.required ?? []).filter((a: string) => !a.endsWith("_id"))) expect(used).toContain(arg);
  }
});

test("only bound fields are optional: an optional argument is never shown as plain text", () => {
  // A plain {{arg}} for a missing optional argument would show raw braces on the card.
  for (const t of manifest.tools.filter((x: any) => x.confirmation)) {
    const required = new Set(t.inputSchema.required ?? []);
    const shown = [...JSON.stringify(t.confirmation).matchAll(/"text":"[^"]*\{\{(\w+)\}\}/g)].map((m) => m[1]);
    for (const arg of shown) expect(required.has(arg)).toBe(true);
  }
});

test("every MCP tool description tells the agent when to use it", async () => {
  for (const t of await listedTools()) expect(t.description).toMatch(/Use (when|only when)/);
});

test("every action description in the manifest is 100 characters or less (UIUC-25, checked by CI)", () => {
  const long = manifest.tools.filter((t: any) => !t.description || t.description.length > 100).map((t: any) => `${t.name} (${t.description?.length})`);
  expect(long).toEqual([]);
});

test("server.ts calls only allowlisted Composio actions", () => {
  const source = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
  const used = new Set([...source.matchAll(/"(TRELLO_[A-Z_]+)"/g)].map((m) => m[1]));
  for (const slug of used) expect(TRELLO_ACTIONS as readonly string[]).toContain(slug);
});
