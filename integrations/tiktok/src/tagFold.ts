/**
 * Hashtags and mentions folded into the text, the way the confirmation cards' TKC.foldTags does it
 * (confirm-card/card-logic.js): normalized (#machinelearning, @maya.makes), each once in any case, none already in
 * the text, appended after a single space (or on the next line when the text ends in one).
 *
 * The native confirmation cards (upload_video, publish_video) run no script, so the card can't fold them before the
 * click as the widgets did: it shows the Hashtags and Mentions fields as chips, and the server folds what the user
 * approved. The regular expressions are copied from card-logic.js (ES5 has no \\p{L}); tests/card-commands.test.ts
 * checks that this and TKC.foldTags agree.
 */

// A hashtag keeps runs of anything but whitespace, ASCII punctuation (all but _), common Unicode punctuation and
// symbol blocks, and characters outside the BMP (emoji). Copied from card-logic.js.
const TAG_RUN = /[^\s\x00-\x2F\x3A-\x40\x5B-\x5E\x60\x7B-\xA9\xAB-\xB4\xB6-\xB9\xBB-\xBF\xD7\xF7՚-՟։־׀׃׳״،؍؛؞؟٪-٭۔।॥॰๏๚๛ -⁯₠-⃿℀-⅏←-⯿⸀-⹿　-〄〈-〠〰\uD800-\uDFFF︎️︐-︟︰-﹯！-／：-＠［-｀｛-･￰-￿]+/g;
// A TikTok handle: ASCII letters, digits, "." and "_"; dots at either end are dropped.
const HANDLE_RUN = /[A-Za-z0-9._]+/g;

type Mark = "#" | "@";
const missing = (v: unknown): v is undefined | null => v === undefined || v === null;
const txt = (v: unknown): string => (missing(v) ? "" : String(v).replace(/^\s+|\s+$/g, ""));
const squash = (s: string, re: RegExp): string => String(s).match(re)?.join("") ?? "";
const handle = (s: string): string => squash(s, HANDLE_RUN).replace(/^\.+|\.+$/g, "");

/** The run at the very start of s ("" when s starts with a break). */
function lead(s: string, re: RegExp): string {
  re.lastIndex = 0;
  const m = re.exec(s);
  re.lastIndex = 0;
  return m && m.index === 0 ? m[0] : "";
}

/** The tags of one kind already in the text, lower-cased ("#AI" and "#ai" are the same tag). */
function tagsIn(text: string, mark: Mark): Set<string> {
  const seen = new Set<string>();
  const parts = String(text).split(mark);
  for (let i = 1; i < parts.length; i++) {
    const body = mark === "#" ? lead(parts[i], TAG_RUN) : lead(parts[i], HANDLE_RUN).replace(/^\.+|\.+$/g, "");
    if (body) seen.add(body.toLowerCase());
  }
  return seen;
}

/**
 * hashtags or mentions as {mark, body} items. A list: one tag per item ("machine learning" is #machinelearning),
 * commas splitting an item too. One string: commas separate, or else spaces. An item that spells out several marked
 * words ("#ai #tech") is one per word. A word's own # or @ decides its kind; others take `mark`.
 */
function tagItems(v: unknown, mark: Mark): Array<{ mark: Mark; body: string }> {
  const plain = (x: unknown): x is string | number => typeof x === "string" || (typeof x === "number" && Number.isFinite(x));
  let pieces: string[] = [];
  if (Array.isArray(v)) {
    for (const item of v) if (plain(item)) pieces = pieces.concat(String(item).split(/[,，、;]+/));
  } else if (plain(v)) {
    const s = String(v);
    pieces = /[,，、;]/.test(s) ? s.split(/[,，、;]+/) : s.split(/\s+/);
  }
  const out: Array<{ mark: Mark; body: string }> = [];
  for (const piece of pieces) {
    const s = txt(piece);
    if (!s) continue;
    const words = /\s[#@＃＠]/.test(s) ? s.split(/\s+/) : [s];
    for (const w of words) {
      const m: Mark = /^[#＃]/.test(w) ? "#" : /^[@＠]/.test(w) ? "@" : mark;
      const body = m === "#" ? squash(w, TAG_RUN) : handle(w);
      if (body) out.push({ mark: m, body });
    }
  }
  return out;
}

/** The text with the hashtags, then the mentions, appended (TKC.foldTags). Nothing to add returns the text unchanged. */
export function foldTags(text: unknown, hashtags: unknown, mentions: unknown): string {
  const base = missing(text) ? "" : String(text);
  const have: Record<Mark, Set<string>> = { "#": tagsIn(base, "#"), "@": tagsIn(base, "@") };
  const out: Record<Mark, string[]> = { "#": [], "@": [] };
  for (const item of [...tagItems(hashtags, "#"), ...tagItems(mentions, "@")]) {
    const key = item.body.toLowerCase();
    if (have[item.mark].has(key)) continue;
    have[item.mark].add(key);
    out[item.mark].push(item.mark + item.body);
  }
  const add = [...out["#"], ...out["@"]];
  if (!add.length) return base;
  const head = base.replace(/[ \t\u00a0]+$/, "");
  return head + (head && !/\n$/.test(head) ? " " : "") + add.join(" ");
}
