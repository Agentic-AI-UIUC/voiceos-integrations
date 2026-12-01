import { afterAll, beforeAll, expect, test } from "bun:test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { preparePage } from "./server.ts";
import manifest from "./voiceos.integration.json";

const cwd = path.dirname(fileURLToPath(import.meta.url));
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "goodnotes-fixture-"));
const library = path.join(temp, "Notebooks");
const imports = path.join(temp, "Fresh pages");
const client = new Client({name: "student-qa", version: "1.0"});
const source = "Biology/Plant cells.pdf";
let longText: string;

beforeAll(async () => {
  await fs.mkdir(path.join(library, "Biology"), { recursive: true });
  const oldOutput = process.env.GOODNOTES_IMPORT_FOLDER;
  const oldLibrary = process.env.GOODNOTES_PDF_FOLDER;
  try {
    process.env.GOODNOTES_IMPORT_FOLDER = imports;
    delete process.env.GOODNOTES_PDF_FOLDER;
    longText = Array.from({length: 110}, (_, i) => `Observation ${i+1}. Chloroplasts absorb light; mitochondria release energy.`).join("\n");
    const built = await preparePage("Plant cells", longText);
    await fs.copyFile(built.file, path.join(library, source));
    await fs.copyFile(built.file, path.join(library, "Biology seminar.pdf"));
  } finally {
    if (oldOutput === undefined) delete process.env.GOODNOTES_IMPORT_FOLDER; else process.env.GOODNOTES_IMPORT_FOLDER = oldOutput;
    if (oldLibrary === undefined) delete process.env.GOODNOTES_PDF_FOLDER; else process.env.GOODNOTES_PDF_FOLDER = oldLibrary;
  }
  await fs.writeFile(path.join(library, "Bad.pdf"), "This is not a PDF.");
  const transport = new StdioClientTransport({command: process.execPath, args: ["server.ts"], cwd,
    env: { GOODNOTES_PDF_FOLDER: library, GOODNOTES_IMPORT_FOLDER: imports }, stderr: "ignore" });
  await client.connect(transport);
});
afterAll(async () => { await client.close(); await fs.rm(temp, {recursive: true, force: true}); });

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({name, arguments: args});
  const content = r.content as {type: string; text: string}[];
  return {failed: !!r.isError, data: JSON.parse(content[0].text)};
}

test("stdio MCP discovery matches the host manifest and both writes and opening require review", async () => {
  expect((await client.listTools()).tools.map(t => t.name).sort()).toEqual(manifest.tools.map(t => t.name).sort());
  expect(manifest.tools.every(t => t.description.length <= 100)).toBe(true);
  expect(manifest.tools.filter(t => t.confirmation).map(t => t.name)).toEqual(["open_notes", "prepare_note_page"]);
});
test("spoken keywords match nested folders and preserve ambiguous results", async () => {
  const {data} = await call("find_notes", {query: "BIOLOGY"});
  expect(data.notebooks).toContain(source);
  expect(data.matched).toBe(2);
  expect((await call("find_notes", {query: "biology", limit: 1})).data.notebooks).toHaveLength(1);
  expect((await call("find_notes", {query: "chemistry"})).data.matched).toBe(0);
});
test("reads the requested page and preserves the page number", async () => {
  const {data} = await call("read_notes", {notebook: source});
  expect(data.text).toContain("Chloroplasts");
  expect(data.pages).toBeGreaterThan(1);
  const next = await call("read_notes", {notebook: source, page: 2});
  expect(next.data.page).toBe(2);
  expect(next.data.text).not.toEqual(data.text);
  expect((await call("read_notes",{notebook:source,page:data.pages+1})).failed).toBe(true);
});
test("unavailable and invalid PDFs return MCP errors", async () => {
  for (const notebook of ["missing.pdf", "../outside.pdf", ".private/notes.pdf", "Bad.pdf"]) {
    expect((await call("read_notes", {notebook})).failed).toBe(true);
  }
});
test.skipIf(process.platform === "win32")("links outside the notebook collection cannot be discovered, opened or read", async () => {
  await fs.symlink(imports, path.join(library, "Other"));
  const external = (await fs.readdir(imports))[0];
  expect((await call("find_notes", {query:"Other"})).data.matched).toBe(0);
  for (const tool of ["open_notes","read_notes"]) expect((await call(tool, {notebook:"Other/"+external})).failed).toBe(true);
});
test("dictation saves separate importable PDFs and preserves the notebook export", async () => {
  const original = await fs.readFile(path.join(library,source));
  const args = {title:"Today’s lecture", text:"β cells release insulin.\nReview this before Friday."};
  const {data} = await call("prepare_note_page", args);
  expect(data.status).toBe("ready_for_import");
  expect(path.dirname(data.file)).toBe(await fs.realpath(imports));
  expect((await call("prepare_note_page", args)).data.file).not.toBe(data.file);
  await fs.copyFile(data.file,path.join(library,"New lecture.pdf"));
  const page = await call("read_notes",{notebook:"New lecture.pdf"});
  expect(page.data.text).toContain("β cells release insulin.");
  expect(await fs.readFile(path.join(library,source))).toEqual(original);
});

test("a page without text reports the export setting needed for handwriting", async () => {
  const {default: Printer} = await import("pdfmake");
  const pdf = new Printer({}).createPdfKitDocument({ content: [{canvas:[{type:"line",x1:5,y1:5,x2:200,y2:45,lineWidth:2}]}] });
  const chunks: Buffer[] = [];
  const done = new Promise<void>((resolve,reject) => {pdf.on("data", b => chunks.push(b));pdf.on("end",resolve);pdf.on("error",reject);});
  pdf.end();
  await done;
  await fs.writeFile(path.join(library,"Sketch.pdf"),Buffer.concat(chunks));
  const {data} = await call("read_notes",{notebook:"Sketch.pdf"});
  expect(data.text).toBe("");
  expect(data.hint).toContain("handwriting recognition");
});

test("unprintable dictation is reported before any PDF is saved", async () => {
  const before = await fs.readdir(imports);
  const {failed, data} = await call("prepare_note_page",{title:"Lecture",text:"🦕"});
  expect(failed).toBe(true);
  expect(data.error).toContain("font");
  expect(await fs.readdir(imports)).toEqual(before);
});
