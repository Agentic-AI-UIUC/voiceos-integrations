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
import { clip, esc, renderCustom, type RenderedWidget } from "./widgetKit.ts";

const run = promisify(execFile);
const server = new McpServer({ name: "goodnotes", version: "0.2.0" });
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

type Entry = { name: string; pdf?: string; bookmark?: string; shortcut?: string };
type Catalog = Map<string, Entry>;

async function filesInLibrary(root: string, notes: Catalog) {
  const pending = [root];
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
      if (!entry.isFile()) continue;
      const ext = path.extname(file).toLowerCase();
      if (ext !== ".pdf" && ext !== ".url" && !(ext === ".webloc" && process.platform === "darwin")) continue;
      const relative = path.relative(root, file).split(path.sep).join("/");
      const name = relative.slice(0, -ext.length);
      const note = notes.get(name) || { name };
      if (ext === ".pdf") note.pdf = relative;
      else if (!note.bookmark || ext === ".url") note.bookmark = relative;
      notes.set(name, note);
    }
  }
  return incomplete || pending.length > 0;
}

export function addShortcuts(notes: Catalog, listing: string) {
  const openers = new Map<string, string>();
  for (const line of listing.split(/\r?\n/)) {
    const match = /^(.+) \(([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\)$/i.exec(line);
    if (!match) {
      if (line.trim()) throw new Error("Unexpected Shortcuts listing format.");
      continue;
    }
    const [, name, id] = match;
    if (openers.has(name)) throw new Error("Give each opener in your Goodnotes Shortcuts folder a unique name.");
    openers.set(name, id);
  }
  for (const [name, id] of openers) {
    notes.set(name, { ...(notes.get(name) || {name}), shortcut: id });
  }
}

async function catalog() {
  const notes: Catalog = new Map();
  const warnings: string[] = [];
  const folder = process.env.GOODNOTES_SHORTCUTS_FOLDER?.trim();
  const files = process.env.GOODNOTES_PDF_FOLDER?.trim();
  if (!files && !(folder && process.platform === "darwin")) throw new Error("Choose a local Goodnotes folder in settings, or configure a Shortcuts folder on Mac.");
  if (files) {
    try {
      if (await filesInLibrary(await libraryRoot(), notes)) warnings.push("Some files could not be listed. Try a smaller local folder.");
    } catch (e) {
      if (!folder || process.platform !== "darwin") throw e;
      warnings.push("The local Goodnotes files are unavailable. Check the folder in settings.");
    }
  }
  if (folder && process.platform === "darwin") {
    try {
      const {stdout} = await run("/usr/bin/shortcuts", ["list", "--folder-name", folder, "--show-identifiers"], {timeout: 5000});
      addShortcuts(notes, stdout);
    } catch {
      warnings.push("Check your Goodnotes Shortcuts folder and give each shortcut a unique name.");
    }
  }
  return {notes, warnings};
}

function noteId(note: Entry) {
  return note.pdf || note.bookmark || "shortcut:" + note.name;
}

export async function findNotes(query: string, limit: number) {
  const { notes, warnings } = await catalog();
  const words = (s: string) => s.normalize("NFC").toLowerCase().trim();
  const terms = words(query).split(/\s+/).filter(Boolean);
  const matched = [...notes.values()].filter(n => terms.every(w => words(n.name).includes(w) || words(noteId(n)).includes(w)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const items = matched.slice(0, limit).map(n => ({
    notebook: noteId(n), title: n.name, original: !!(n.shortcut || n.bookmark), readable: !!n.pdf
  }));
  return { notebooks: items.map(n => n.notebook), items, matched: matched.length, incomplete: warnings.length > 0, warnings };
}

async function resolveNote(id: string) {
  const {notes, warnings} = await catalog();
  for (const n of notes.values()) {
    if ([noteId(n), n.pdf, n.bookmark].includes(id)) return n;
  }
  throw new Error(warnings[0] || "This note is unavailable. Find it again or check the Goodnotes folder in settings.");
}

async function notebookPath(notebook: string, bookmark = false) {
  if (!(bookmark ? /\.(url|webloc)$/i : /\.pdf$/i).test(notebook) || notebook.split(/[/\\]/).some(part => !part || part.startsWith(".")) || /[:\x00-\x1f]/.test(notebook)) {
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

function withInput(program: string, args: string[], input: string | Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(program, args, { windowsHide: true, timeout: 10000 }, (error, stdout) => {
      if (error) reject(error); else resolve(stdout);
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}

export async function bookmarkUrl(relative: string) {
  const file = await notebookPath(relative, true);
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let bytes: Buffer;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 65536) throw new Error("Choose a small Goodnotes web bookmark.");
    bytes = await handle.readFile();
  } finally { await handle.close(); }
  let raw = "";
  if (/\.webloc$/i.test(file)) {
    raw = await withInput("/usr/bin/plutil", ["-extract", "URL", "raw", "-o", "-", "-"], bytes)
      .catch(() => { throw new Error("Save the Goodnotes link from your browser again."); });
  } else {
    const contents = bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "utf8");
    raw = /^URL=([^\r\n]+)$/im.exec(contents.replace(/\r\n/g, "\n"))?.[1] || "";
  }
  const link = URL.canParse(raw.trim()) ? new URL(raw.trim()) : null;
  if (!link || link.protocol !== "https:" || !["web.goodnotes.com", "share.goodnotes.com"].includes(link.hostname)
    || link.port || link.username || link.password || link.pathname === "/") {
    throw new Error("Save an HTTPS note link from web.goodnotes.com or share.goodnotes.com.");
  }
  return link.href;
}

async function launchOriginal(note: Entry) {
  if (note.shortcut) {
    await run("/usr/bin/shortcuts", ["run", note.shortcut], {timeout: 30000})
      .catch(() => { throw new Error("The Goodnotes shortcut could not finish. Try it in Shortcuts on this Mac."); });
    return "shortcut" as const;
  }
  if (!note.bookmark) return null;
  const url = await bookmarkUrl(note.bookmark);
  try {
    if (process.platform === "darwin") await run("/usr/bin/open", [url]);
    else if (process.platform === "win32") await run("powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:VOICEOS_NOTE_URL -ErrorAction Stop"],
      { env: {...process.env, VOICEOS_NOTE_URL: url}, windowsHide: true });
    else throw new Error();
  } catch { throw new Error("The Goodnotes link could not be opened on this computer."); }
  return "link" as const;
}

async function copyDictation(text: string) {
  try {
    if (process.platform === "darwin") await withInput("/usr/bin/pbcopy", [], Buffer.from(text, "utf8"));
    else if (process.platform === "win32") await withInput("powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", "[Console]::InputEncoding = [Text.UTF8Encoding]::new($false); Set-Clipboard -Value ([Console]::In.ReadToEnd()) -ErrorAction Stop"], text);
    else throw new Error();
  } catch { throw new Error("Clipboard access failed. The dictation is still available in your VoiceOS request."); }
}

// The student places the cursor and pastes. Never type into an unverified foreground window.
export async function stageDictation(note: Entry | undefined, text: string, open = launchOriginal, copy = copyDictation) {
  const route = note ? await open(note) : null;
  await copy(text);
  return { status: "ready_to_paste", route, notebook: note ? noteId(note) : null, title: note?.name || "Current note",
    next: !note ? "In your open Goodnotes note, place the cursor with the Text Tool and paste." : route ? "Select the Text Tool in the destination note, place the cursor, and paste."
      : "Open this note in Goodnotes, select the Text Tool, place the cursor, and paste." };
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
  return { file, status: "ready_for_import", next: "Open your note in Goodnotes and choose Add Page → Import. On iPad you can also share the PDF to Goodnotes and choose Current Document → End of Document." };
}

const cardCss = `
:root{--paper:#181c1b;--mint:#93dfc4;--faint:rgba(144,216,186,.12);--edge:rgba(176,213,193,.17)}
html[data-k-theme=light]{--paper:#fafcf9;--mint:#276855;--faint:#e5f2e9;--edge:#cfddd4}
body{background:var(--paper)}
.g{padding:18px 20px 17px;font:13px/1.48 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--ink-1)}
header,.top,.row,.meta{display:flex;align-items:center;gap:9px;min-width:0}
header{justify-content:space-between;margin-bottom:12px;color:var(--ink-2);font-weight:610;font-size:12px}
.brand{display:flex;align-items:center;gap:7px}.book{position:relative;width:17px;height:19px;border:1.6px solid var(--mint);border-radius:2px 4px 4px 2px;display:inline-block;background:var(--faint);flex:none}.book:before{content:"";position:absolute;left:3px;top:0;bottom:0;border-left:1px solid var(--mint)}.book:after{content:"";position:absolute;left:7px;right:2px;top:5px;border-top:1px solid var(--mint)}
.context{font-size:11px;font-weight:500;color:var(--ink-3)}h1{font-size:23px;line-height:1.2;letter-spacing:-.65px;font-weight:620;overflow-wrap:anywhere;margin:0 0 9px}
.row{justify-content:space-between;border-top:1px solid var(--edge);padding:9px 0}.row:last-child{padding-bottom:1px}.row strong{font-weight:580;display:block;overflow-wrap:anywhere}.sub,.hint{color:var(--ink-2);font-size:12px;overflow-wrap:anywhere}.sub{font-size:11px}.hint{margin-top:8px}.action{background:var(--faint);color:var(--mint);border:1px solid var(--edge);border-radius:8px;padding:5px 10px;cursor:pointer;font:inherit;font-size:11px}.action:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--mint);outline-offset:2px}.action:disabled{opacity:.55}.tag{font-size:11px;color:var(--mint);font-weight:550;flex:none}
.quote{border-left:2px solid var(--mint);padding:3px 0 3px 12px;margin:9px 0 0;color:var(--ink-1);font:16px/1.48 Georgia,serif;white-space:pre-wrap;overflow-wrap:anywhere;max-height:194px;overflow:auto}
.list{overflow:auto;max-height:226px}.field{display:block;margin:10px 0;color:var(--ink-2);font-size:12px;font-weight:550}.field input,.field textarea{box-sizing:border-box;display:block;width:100%;margin-top:4px;border:1px solid var(--edge);border-radius:8px;background:var(--fill-1);padding:8px 10px;font-family:inherit;font-size:13px;line-height:1.45;color:var(--ink-1)}.field textarea{height:78px;resize:none}.g p:empty{display:none}.k-cwrap.k-confirm .g{padding-bottom:0}
@media(max-width:320px){.g{padding:14px}.row{gap:5px}h1{font-size:20px}}
`;

function card(context: string, heading: string, body: string, height: number, confirm = false) {
  return renderCustom({
    label: `Goodnotes · ${context}`, height, mode: confirm ? "confirm" : "result",
    css: cardCss, accent: "#78c9a9",
    body: `<main class="g"><header><span class="brand"><span data-k-mk aria-hidden="true"><i class="book"></i></span>Goodnotes</span><span class="context">${esc(context)}</span></header><h1>${esc(heading)}</h1>${body}</main>`,
  });
}
function hint(text: string) { return `<p class="hint">${esc(text)}</p>`; }

function prettyId(id: string) { return id.replace(/^shortcut:/, "").replace(/\.(pdf|url|webloc)$/i, ""); }

export function reviewCard(kind: "open_notes" | "stage_dictation" | "prepare_note_page") {
  const open = kind === "open_notes";
  const pdf = kind === "prepare_note_page";
  const field = (key: string, name: string, multiline = false) => `<label class="field">${name}${multiline
    ? `<textarea data-k-key="${key}" spellcheck="true" maxlength="20000"></textarea>`
    : `<input data-k-key="${key}" maxlength="160">`}</label>`;
  const destination = `<p class="tag" id="destination"></p><script>
  addEventListener('message',function(e){if(e.source!==parent||e.data?.type!=='voiceos:init')return;
  const a=e.data.args||{};document.querySelector('#destination').textContent=String(a.notebook||'Current note').replace(/^shortcut:/,'').replace(/\\.(pdf|url|webloc)$/i,'');
  const target=document.querySelector('#route');if(target&&a.destination==='pdf')target.textContent='Open the PDF backup in your usual viewer.';
  if(target&&a.destination==='original')target.textContent='Open the original through your saved Goodnotes link or shortcut.';});
  </script>`;
  const body = pdf ? field("title", "Page title") + field("text", "Dictation", true)
    + hint("Save a PDF, then import it at the end of your lecture note.")
    : destination + (open ? `<p class="hint" id="route">Open the original when connected, or view its PDF backup.</p>`
      : field("text", "Dictation", true) + hint("Replaces your clipboard. Paste into Goodnotes to finish."));
  return card("Review", open ? "Open note" : pdf ? "Prepare a page" : "Add to your notes", body, open ? 190 : pdf ? 345 : 285, true);
}

const rowActions = `<script>
addEventListener('message',e=>{if(e.source!==parent||e.data?.type!=='voiceos:init')return;
 document.querySelectorAll('[data-open]').forEach(b=>b.hidden=!e.data.capabilities?.invokeTool)});
document.addEventListener('click',async e=>{const b=e.target.closest('[data-open]');if(!b||b.disabled)return;b.disabled=true;
 try{const r=await window.voiceos.invokeTool('open_notes',{notebook:b.dataset.open,destination:b.dataset.dest});
 document.querySelector('#feedback').textContent=r.status==='completed'?'Open request completed.':r.status==='cancelled'?'Opening cancelled.':'Open from VoiceOS to try again.'}
 finally{b.disabled=false}});
</script>`;

function libraryCard(data: Awaited<ReturnType<typeof findNotes>>, query: string) {
  const rows = data.items.map(n => {
    const leaf = path.posix.basename(n.title);
    const folder = path.posix.dirname(n.title);
    const format = n.original ? (n.readable ? "Goodnotes original · PDF backup" : "Goodnotes original") : "PDF backup";
    return `<div class="row"><div><strong>${esc(leaf)}</strong><span class="sub">${esc(folder === "." ? format : folder + " · " + format)}</span></div>
      <button hidden class="action" data-open="${esc(n.notebook)}" data-dest="${n.original ? "original" : "pdf"}" aria-label="Open ${esc(n.title)}">Open</button></div>`;
  }).join("");
  const heading = query.trim() ? `Results for “${clip(query, 50)}”` : "Your notes";
  let body = rows ? `<div class="list">${rows}</div>` : hint("Try a course name or check the folder in Goodnotes settings.");
  if (data.items.length < data.matched) body += hint(`Showing ${data.items.length} of ${data.matched} matches.`);
  body += data.warnings.map(hint).join("") + '<p id="feedback" class="hint" role="status"></p>' + rowActions;
  return card(`${data.matched} ${data.matched === 1 ? "note" : "notes"}`, heading, body, Math.min(396, 105 + 51 * Math.max(1, Math.min(4, data.items.length)) + 35 * data.warnings.length));
}

function result(data: object, rendered: RenderedWidget) {
  const block = {type: "widget", html: rendered.html, height: rendered.height};
  return { content: [{ type: "text" as const, text: JSON.stringify({ ...data, _voiceos_glance: {blocks: [block]} }) }] };
}
function guarded<A>(handler: (args: A) => Promise<ReturnType<typeof result>>) {
  return async (args: A) => {
    try { return await handler(args); }
    catch (e) {
      const message = (e as Error).message;
      return { ...result({error: message}, card("Needs attention", "Check this note", hint(message), 155)), isError: true };
    }
  };
}

const notebook = z.string().min(1).max(1024).describe("Exact notebook identifier from find_notes. Ask which note when more than one matches.");
const dictatedText = z.string().trim().min(1).max(20000);
server.registerTool("find_notes", {
  title: "Find notes", description: "Find Goodnotes originals and PDF backups by title or folder. Use short search terms like biology. Ask which note if ambiguous.",
  inputSchema: {query: z.string().max(200).default(""), limit: z.number().int().min(1).max(50).default(15)},
}, guarded(async ({query, limit}: {query: string; limit: number}) => {
  const data = await findNotes(query, limit);
  return result(data, libraryCard(data, query));
}));
server.registerTool("read_notes", {
  title: "Read a page", description: "Read a page from the locally exported PDF. Quote the page number and use nextOffset to continue.",
  inputSchema: {notebook, page: z.number().int().min(1).default(1), offset: z.number().int().min(0).default(0)},
}, guarded(async ({notebook, page, offset}: {notebook: string; page: number; offset: number}) => {
  const pdf = /\.pdf$/i.test(notebook) ? notebook : (await resolveNote(notebook)).pdf;
  if (!pdf) throw new Error("To read this note aloud, add its searchable PDF backup with the same name and folder.");
  const data = await readPage(pdf, page, offset);
  return result(data, card(`Page ${page} of ${data.pages}`, path.posix.basename(prettyId(pdf)),
    '<p class="tag">PDF backup</p>' + (data.text ? `<div class="quote" tabindex="0">${esc(data.text)}</div>` : hint(data.hint!)), 260));
}));
server.registerTool("open_notes", {
  title: "Open a note", description: "Open the selected original via its configured Goodnotes shortcut or bookmark. A PDF-only note opens in the default viewer.",
  inputSchema: {notebook, destination: z.enum(["auto","original","pdf"]).default("auto")},
}, guarded(async ({notebook, destination}: {notebook: string; destination: "auto"|"original"|"pdf"}) => {
  const note = await resolveNote(notebook);
  const route = destination === "pdf" ? null : await launchOriginal(note);
  if (!route) {
    if (destination === "original" || !note.pdf) throw new Error("This destination is unavailable. Check its Goodnotes shortcut, bookmark, or PDF in your library.");
    await openPdfFile(await notebookPath(note.pdf));
  }
  const status = route ? "requested_original" : "opened_export";
  const detail = route === "shortcut" ? "Ran your Goodnotes shortcut." : route === "link" ? "Opened your saved Goodnotes link." : "Opened the PDF backup in your usual viewer.";
  return result({notebook, status, route: route || "pdf", detail}, card("Open note", note.name, hint(detail), 135));
}));
server.registerTool("stage_dictation", {
  title: "Add dictated text", description: "For adding text to an existing Goodnotes note: find the destination, review dictation, open the original if configured, and copy the text. The student pastes it in Goodnotes.",
  inputSchema: {notebook: notebook.optional().describe("Use the exact result for a named note. Omit only when the student asks to use the note already open."), text: dictatedText},
}, guarded(async ({notebook, text}: {notebook?: string; text: string}) => {
  const data = await stageDictation(notebook ? await resolveNote(notebook) : undefined, text);
  return result(data, card("Dictation", "Ready to paste", `<p class="tag">${esc(data.title)}</p>` + hint(data.next), 165));
}));
server.registerTool("prepare_note_page", {
  title: "Prepare a PDF page", description: "For a whole importable page or cross-device handoff, review the title and text, then save a PDF for the student to import.",
  inputSchema: {title: z.string().trim().min(1).max(160), text: dictatedText},
}, guarded(async ({title, text}: {title: string; text: string}) => {
  const data = await preparePage(title, text);
  return result(data, card("PDF import", "Page ready to import", `<p class="tag">${esc(title)}</p>` + hint(data.next) + hint(path.basename(path.dirname(data.file)) + " / " + path.basename(data.file)), 220));
}));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await server.connect(new StdioServerTransport());
}
