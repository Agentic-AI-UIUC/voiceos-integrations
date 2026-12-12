import { afterAll, beforeAll, expect, test } from "bun:test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { addShortcuts, bookmarkUrl, preparePage, reviewCard, stageDictation } from "./server.ts";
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
  expect(manifest.tools.filter(t => t.confirmation).map(t => t.name)).toEqual(["open_notes", "stage_dictation", "prepare_note_page"]);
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

test("pairs an original with its PDF by relative name and preserves link-only notes", async () => {
  await fs.writeFile(path.join(library, "Biology/Plant cells.url"), "[InternetShortcut]\r\nURL=https://web.goodnotes.com/s/fixtureOnly\r\n");
  await fs.writeFile(path.join(library, "Biology/Week 5.url"), "[InternetShortcut]\nURL=https://web.goodnotes.com/s/otherFixture\n");
  const found = (await call("find_notes", {query: "biology"})).data;
  expect(found.items.find((n: {notebook:string}) => n.notebook === source)).toMatchObject({original: true, readable: true});
  expect(found.items.find((n: {title:string}) => n.title.endsWith("Week 5"))).toMatchObject({original: true, readable: false});
  expect(found.notebooks).not.toContain("Biology/Plant cells.url");
  expect(JSON.stringify(found)).not.toContain("fixtureOnly");
  expect((await call("read_notes",{notebook:"Biology/Week 5.url"})).data.error).toContain("searchable PDF");
  expect((await call("read_notes",{notebook:"Biology/Plant cells.url"})).data.text).toContain("Chloroplasts");
});

test("invalid bookmarks cannot launch or replace the clipboard and originals never fall back silently", async () => {
  const key = "Invalid.url";
  for (const url of ["file:///private/tmp", "https://web.goodnotes.com.example.org/s/example", "https://user@web.goodnotes.com/s/example"]) {
    await fs.writeFile(path.join(library,key), "[InternetShortcut]\nURL="+url);
    for (const tool of ["open_notes", "stage_dictation"]) {
      const r = await call(tool, tool==="open_notes" ? {notebook:key} : {notebook:key, text:"sample"});
      expect(r.failed).toBe(true);
      expect(r.data.error).toContain("HTTPS note link");
    }
  }
  expect((await call("open_notes", {notebook:"Biology seminar.pdf",destination:"original"})).failed).toBe(true);
});

test("reads Windows Internet Shortcuts and Mac property-list bookmarks", async () => {
  const original = process.env.GOODNOTES_PDF_FOLDER;
  process.env.GOODNOTES_PDF_FOLDER = library;
  try {
    const url = "https://share.goodnotes.com/s/sample";
    await fs.writeFile(path.join(library,"Original.url"), Buffer.from("\uFEFF[InternetShortcut]\r\nURL="+url+"\r\n", "utf16le"));
    expect(await bookmarkUrl("Original.url")).toBe(url);
    if (process.platform === "darwin") {
      await fs.writeFile(path.join(library,"Original.webloc"), '<?xml version="1.0"?><plist version="1.0"><dict><key>URL</key><string>'+url+'</string></dict></plist>');
      expect(await bookmarkUrl("Original.webloc")).toBe(url);
    }
  } finally {
    if (original === undefined) delete process.env.GOODNOTES_PDF_FOLDER; else process.env.GOODNOTES_PDF_FOLDER = original;
  }
});

test("Shortcuts are paired by title and ambiguous listings are rejected atomically", () => {
  const id="e66ca468-b0c3-441c-a070-ec6621a77fed";
  const notes = new Map([[source.slice(0,-4), { name:source.slice(0,-4), pdf:source }]]);
  const line = `Biology/Plant cells (${id})`;
  expect(() => addShortcuts(notes, line+"\n"+line)).toThrow("unique");
  expect(notes.get(source.slice(0,-4))).not.toHaveProperty("shortcut");
  addShortcuts(notes,line+"\n");
  expect(notes.get(source.slice(0,-4))).toMatchObject({pdf:source, shortcut:id});
});

test("dictation copies the reviewed text once after opening and leaves the paste to the student", async () => {
  const events:string[] = [];
  const text = "β cells release insulin.\nReview Friday.";
  const note = {name:"Plant cells", pdf:source};
  const copy = async (value:string) => {events.push(value);};
  const done = await stageDictation(note, text, async () => {events.push("open"); return "shortcut";}, copy);
  expect(events).toEqual(["open",text]);
  expect(done).toMatchObject({status:"ready_to_paste", route:"shortcut", notebook:source});
  expect(done.next).toContain("paste");
  const manual = await stageDictation(note,text,async () => null,copy);
  expect(manual.next).toContain("Open this note in Goodnotes");
  events.length = 0;
  await expect(stageDictation(note,text,async () => {throw new Error("unavailable");},copy)).rejects.toThrow("unavailable");
  expect(events).toHaveLength(0);
});

test("review cards in the host manifest match the editable UI", () => {
  for (const t of manifest.tools) {
    if (!t.confirmation) continue;
    const card = reviewCard(t.name as Parameters<typeof reviewCard>[0]);
    expect(t.confirmation.root).toMatchObject({type:"widget", html:card.html, height:card.height});
    expect(card.height).toBeLessThanOrEqual(420);
  }
});

test("dictation for the current note requires no library and never launches another note", async () => {
  const data = await stageDictation(undefined, "Cell walls", async () => {throw new Error("Unexpected launch");},
    async text => { expect(text).toBe("Cell walls"); });
  expect(data).toMatchObject({notebook:null, title:"Current note", route:null, status:"ready_to_paste"});
});
