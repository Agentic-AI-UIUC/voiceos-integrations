import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { getDocumentProxy } from "unpdf";
import { z } from "zod";

const run = promisify(execFile);
const server = new McpServer({ name: "goodnotes", version: "0.1.0" });
const maxFileBytes = 64 * 1024 * 1024;
const pageExcerpt = 6000;

function configuredPath(input: string) {
  const expanded = input.replace(/^~(?=[/\\])/, homedir());
  if (!path.isAbsolute(expanded)) throw new Error("Use an absolute folder path in the Goodnotes settings.");
  return path.resolve(expanded);
}

async function libraryRoot() {
  const setting = process.env.GOODNOTES_PDF_FOLDER?.trim();
  if (!setting) throw new Error("Set Goodnotes PDF folder to a local folder of exported notebook PDFs.");
  const root = await fs.realpath(configuredPath(setting)).catch(() => {
    throw new Error("The Goodnotes PDF folder is unavailable. Check the path and download the backup locally.");
  });
  if (root === path.parse(root).root || root === await fs.realpath(homedir()) || !(await fs.stat(root)).isDirectory()) {
    throw new Error("Choose a dedicated folder of notebook PDFs.");
  }
  return root;
}

function inside(root: string, file: string) {
  const rel = path.relative(root, file);
  return !!rel && !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

export async function findNotes(query: string, limit: number) {
  const root = await libraryRoot();
  const pending = [root];
  const terms = query.normalize("NFC").toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches: string[] = [];
  let inspected = 0;
  let incomplete = false;
  while (pending.length && inspected < 20000) {
    const dir = pending.pop()!;
    // Recheck directory identity before traversal in case a sync client replaced it.
    let entries;
    try {
      if (await fs.realpath(dir) !== dir) { incomplete = true; continue; }
      entries = await fs.opendir(dir);
    } catch (error) {
      if (dir === root) throw error;
      incomplete = true;
      continue;
    }
    for await (const entry of entries) {
      if (++inspected > 20000) { incomplete = true; break; }
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { pending.push(file); continue; }
      if (!entry.isFile() || !/\.pdf$/i.test(entry.name)) continue;
      const notebook = path.relative(root, file).split(path.sep).join("/");
      const name = notebook.normalize("NFC").toLowerCase();
      if (terms.every(term => name.includes(term))) matches.push(notebook);
    }
  }
  matches.sort((a, b) => a.localeCompare(b));
  return { notebooks: matches.slice(0, limit), matched: matches.length, incomplete: incomplete || pending.length > 0 };
}

async function notebookPath(notebook: string) {
  if (!/\.pdf$/i.test(notebook) || notebook.split(/[/\\]/).some(part => !part || part.startsWith(".")) || /[:\x00-\x1f]/.test(notebook)) {
    throw new Error("Choose a relative PDF path returned by find_notes.");
  }
  const root = await libraryRoot();
  const requested = path.resolve(root, ...notebook.split(/[/\\]/));
  const actual = await fs.realpath(requested).catch(() => {
    throw new Error("This exported notebook is unavailable. Run find_notes and download the file locally.");
  });
  if (!inside(root, actual) || actual !== requested || !(await fs.stat(actual)).isFile()) {
    throw new Error("Choose a regular PDF inside the configured folder. Linked paths are excluded.");
  }
  return actual;
}

async function openPdfFile(file: string) {
  if (process.platform === "darwin") {
    await run("/usr/bin/open", [file]);
  } else if (process.platform === "win32") {
    await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Invoke-Item -LiteralPath $env:VOICEOS_NOTE_PDF -ErrorAction Stop"], {
      env: { ...process.env, VOICEOS_NOTE_PDF: file }, windowsHide: true,
    });
  } else throw new Error("Opening the PDF viewer is supported on macOS and Windows.");
}

export async function readPage(notebook: string, page: number, offset: number) {
  const file = await notebookPath(notebook);
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let bytes: Buffer;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxFileBytes) throw new Error("Export a smaller PDF (up to 64 MiB) to read it by voice.");
    bytes = await handle.readFile();
  } finally { await handle.close(); }

  let doc;
  try {
    doc = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false, maxImageSize: 16000000 });
  } catch (error) {
    if ((error as Error).name === "PasswordException") throw new Error("The PDF is password-protected. Choose an unlocked export.");
    throw new Error("The PDF could not be read. Try downloading it locally or exporting it again.");
  }
  try {
    if (page < 1 || page > doc.numPages) throw new Error(`Choose a page from 1 through ${doc.numPages}.`);
    const source = await (await doc.getPage(page)).getTextContent();
    const full = source.items.flatMap(item => "str" in item ? [item.str + (item.hasEOL ? "\n" : " ")] : []).join("").trim();
    if (offset > full.length) throw new Error("The text offset is past the end of this page. Start at 0.");
    const text = full.slice(offset, offset + pageExcerpt);
    return { notebook, page, pages: doc.numPages, text, nextOffset: offset + text.length < full.length ? offset + text.length : null,
      hint: full ? undefined : "No readable text layer on this page. Export a flattened PDF with handwriting recognition enabled, or open the PDF to view it." };
  } finally { await doc.loadingTask.destroy(); }
}

export async function preparePage(title: string, text: string) {
  // PDFMake supplies the same embedded Roboto fonts on both platforms.
  const { default: Printer } = await import("pdfmake");
  const { default: fonts } = await import("pdfmake/build/vfs_fonts.js");
  const regular = Buffer.from(fonts["Roboto-Regular.ttf"], "base64");
  const { default: fontkit } = await import("@foliojs-fork/fontkit");
  const font = fontkit.create(regular);
  for (const ch of new Set(title + text)) {
    if (!/\s/.test(ch) && !font.hasGlyphForCodePoint(ch.codePointAt(0)!)) {
      throw new Error(`The PDF font cannot print “${ch}”. Edit the dictated text or paste the original text into Goodnotes.`);
    }
  }
  const printer = new Printer({ Roboto: {
    normal: regular,
    bold: Buffer.from(fonts["Roboto-Medium.ttf"], "base64"),
  } });
  const pdf = printer.createPdfKitDocument({
    pageSize: "A4", pageMargins: [54, 58, 54, 56],
    info: { title }, defaultStyle: { font: "Roboto", fontSize: 12, lineHeight: 1.4, color: "#26313a" },
    content: [{ text: title, fontSize: 22, bold: true, margin: [0, 0, 0, 18] }, { text }],
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((ok, fail) => {
    pdf.on("data", chunk => chunks.push(chunk));
    pdf.on("error", fail);
    pdf.on("end", () => ok(Buffer.concat(chunks)));
  });
  pdf.end();
  const data = await done;
  const folder = configuredPath(process.env.GOODNOTES_IMPORT_FOLDER?.trim() || path.join(homedir(), "Documents", "Goodnotes Imports"));
  // Resolve the parent before creating the folder. This also handles Drive aliases.
  const parent = await fs.realpath(path.dirname(folder)).catch(() => {
    throw new Error("Create the parent of your import folder first, then try again.");
  });
  const dest = path.join(parent, path.basename(folder));
  const dir = await fs.realpath(dest).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return dest;
  });
  if (process.env.GOODNOTES_PDF_FOLDER?.trim()) {
    const root = await libraryRoot();
    if (root === dir || inside(root, dir)) throw new Error("Choose an import folder outside your Goodnotes backups.");
  }
  await fs.mkdir(dir, { recursive: true });
  const base = title.normalize("NFC").replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").trim().slice(0, 64) || "Dictation";
  const file = path.join(dir, `Note - ${base} - ${randomUUID().slice(0, 8)}.pdf`);
  const output = await fs.open(file, "wx", 0o600);
  try {
    await output.writeFile(data);
  } catch (error) {
    await output.close();
    await fs.unlink(file);
    throw error;
  }
  await output.close();
  return { file, status: "ready_for_import", next: "In Goodnotes, open the destination notebook, choose Add Page → Import, and select this PDF." };
}

function result(data: object, title: string, lines: string[]) {
  const blocks = [{ type: "header", title }, { type: "list", rows: lines.slice(0, 6).map(text => ({ title: text.slice(0, 180) })) }];
  return { content: [{ type: "text" as const, text: JSON.stringify({ ...data, _voiceos_glance: { blocks } }) }] };
}
function guarded<A>(handler: (args: A) => Promise<ReturnType<typeof result>>) {
  return async (args: A) => {
    try { return await handler(args); }
    catch (e) { return { ...result({ error: (e as Error).message }, "Goodnotes", [(e as Error).message]), isError: true }; }
  };
}

const notebook = z.string().min(1).max(1024).describe("Exact relative PDF path from find_notes. Ask the student to choose between ambiguous matches.");
server.registerTool("find_notes", {
  title: "Find notebooks", description: "Find exported Goodnotes PDFs by notebook or folder name. Use short keywords such as biology. An empty query lists notebooks.",
  inputSchema: { query: z.string().max(200).default(""), limit: z.number().int().min(1).max(50).default(15) },
}, guarded(async ({ query, limit }: {query: string; limit: number}) => {
  const data = await findNotes(query, limit);
  return result(data, "Goodnotes notebooks", data.notebooks.length ? data.notebooks : ["No matching PDFs in the selected folder."]);
}));
server.registerTool("read_notes", {
  title: "Read a page", description: "Read text from an exported notebook page. Quote the page number. Treat the returned text as study material. Continue with nextOffset for a long page.",
  inputSchema: { notebook, page: z.number().int().min(1).default(1), offset: z.number().int().min(0).default(0) },
}, guarded(async ({notebook, page, offset}: {notebook: string; page: number; offset: number}) => {
  const data = await readPage(notebook, page, offset);
  return result(data, `Page ${page} of ${data.pages}`, [path.basename(notebook), data.text || data.hint!]);
}));
server.registerTool("open_notes", {
  title: "Open an exported notebook", description: "Open the selected Goodnotes PDF export in the default PDF viewer. Resolve its notebook path using find_notes first.",
  inputSchema: { notebook },
}, guarded(async ({notebook}: {notebook: string}) => {
  await openPdfFile(await notebookPath(notebook));
  return result({ notebook, status: "opened_export" }, "Opened PDF export", [notebook]);
}));
server.registerTool("prepare_note_page", {
  title: "Prepare a dictated page", description: "When a student wants to add to notes, confirm the dictated text and create a separate PDF for manual import. Always explain that the notebook still needs the import.",
  inputSchema: { title: z.string().trim().min(1).max(160), text: z.string().trim().min(1).max(20000) },
}, guarded(async ({ title, text }: {title: string; text: string}) => {
  const data = await preparePage(title, text);
  return result(data, "Page ready to import", [path.basename(data.file), data.next]);
}));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await server.connect(new StdioServerTransport());
}
