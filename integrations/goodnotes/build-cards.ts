// Refresh the embedded review cards after editing their layout in server.ts.
import { readFile, writeFile } from "node:fs/promises";
import { reviewCard } from "./server.ts";

const manifestUrl = new URL("./voiceos.integration.json", import.meta.url);
const manifest = JSON.parse(await readFile(manifestUrl, "utf8"));
const labels = { open_notes: "Open note", stage_dictation: "Copy text", prepare_note_page: "Save PDF" } as const;
for (const tool of manifest.tools) {
  if (!(tool.name in labels)) continue;
  const key = tool.name as keyof typeof labels;
  const {height, html} = reviewCard(key);
  tool.confirmation = { schemaVersion: 1, root: {type: "widget", html, height, confirmLabel: labels[key]} };
}
await writeFile(manifestUrl, JSON.stringify(manifest, null, 2) + "\n");
