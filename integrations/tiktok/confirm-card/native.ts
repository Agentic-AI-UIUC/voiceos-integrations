/**
 * The video writes' confirmation cards, as native VoiceOS cards (`type: "card"`) instead of widgets (QA, PR 47:
 * "Send to TikTok drafts" and "Post to TikTok" had no Cancel, because VoiceOS draws a widget confirmation with only
 * its own floating Confirm). A native card gets a footer with a real Cancel; when it's pressed VoiceOS answers the
 * confirmation with approved=false and the tool never runs. Same pattern as Asana #54 and Cal.com.
 *
 * What a native card can't do, and what replaces it:
 *  - It runs no script, so it can't mint a confirmation receipt: src/receipts.ts NATIVE_CARD_TOOLS skips the receipt
 *    for these two, and src/tools/writes.ts still checks every label the card shows against the file token.
 *  - It can't fold hashtags and mentions into the caption before the click: it shows them as chips, and the server
 *    folds what the user approved (src/tagFold.ts).
 *  - Its select takes static options only (a binding inside options isn't resolved), so privacy lists TikTok's four
 *    levels; the server refuses one TikTok didn't offer this account (directRules), with the ones it did.
 *  - Its select has no placeholder: with no option for the bound value, it shows its first option. Privacy starts
 *    empty (TikTok wants no audience preselected) and is required, which keeps Post off without a word, so the
 *    empty value gets a first option of its own that asks for the choice, and a note says Post waits for it (QA, PR
 *    47, 12-11).
 *  - It can't play the moving preview: an image's src has to be a URL when the manifest is read, so the card shows
 *    the file's name, length and size instead.
 * Block vocabulary and fields: VoiceOS 0.1.45's card schema (card, stack, text, keyValue, textField, chips, select,
 * toggle, actions; `visibleIf` hides a block while its binding is empty, "false" or "0").
 */
import type { WriteTool } from "../src/types.ts";

type Block = Record<string, unknown>;
export interface NativeConfirmationView {
  schemaVersion: 1;
  root: { type: "card"; title: string; children: Block[]; footer: Block[] };
}

const row = (label: string, bind: string): Block => ({ type: "keyValue", visibleIf: `{{${bind}}}`, rows: [{ label, value: `{{${bind}}}` }] });
const note = (text: string, visibleIf?: string): Block => ({ type: "text", text, variant: "caption", color: "muted", ...(visibleIf ? { visibleIf } : {}) });
const footer = (confirm: string): Block[] => [
  { type: "actions", items: [{ label: "Cancel", role: "cancel" }, { label: confirm, role: "confirm", color: "accent" }] },
];
const tags: Block[] = [
  { type: "chips", bind: "{{hashtags}}", label: "Hashtags", placeholder: "Add a hashtag" },
  { type: "chips", bind: "{{mentions}}", label: "Mentions", placeholder: "Add an account" },
];

/** TikTok's privacy levels, in its own words (src/errors.ts PRIVACY_LABELS). */
export const PRIVACY_OPTIONS = [
  { label: "Only me", value: "SELF_ONLY" },
  { label: "Friends", value: "MUTUAL_FOLLOW_FRIENDS" },
  { label: "Followers", value: "FOLLOWER_OF_CREATOR" },
  { label: "Everyone", value: "PUBLIC_TO_EVERYONE" },
] as const;

const DRAFTS: NativeConfirmationView = {
  schemaVersion: 1,
  root: {
    type: "card",
    title: "Send to TikTok drafts",
    children: [
      row("Video", "file_name"),
      row("Length", "duration_label"),
      row("Size", "size_label"),
      { type: "textField", bind: "{{caption}}", label: "Caption to copy", multiline: true, placeholder: "Drafts take no caption. Write one to paste in TikTok." },
      ...tags,
      { type: "toggle", bind: "{{copy_caption}}", label: "Copy the caption when it's sent" },
      note("It goes to your TikTok inbox. Tap the notification to finish it in the app."),
    ],
    footer: footer("Send to drafts"),
  },
};

const POST: NativeConfirmationView = {
  schemaVersion: 1,
  root: {
    type: "card",
    title: "Post to TikTok",
    children: [
      row("Video", "file_name"),
      row("Account", "creator_nickname"),
      row("Cover frame", "cover_ms"),
      { type: "textField", bind: "{{caption}}", label: "Caption", multiline: true, placeholder: "Add a caption" },
      ...tags,
      {
        type: "select",
        bind: "{{privacy_level}}",
        label: "Who can see it",
        required: true,
        options: [{ label: "Choose who can see it", value: "" }, ...PRIVACY_OPTIONS.map((o) => ({ ...o }))],
      },
      note("Post turns on once you choose who can see it. Until TikTok approves this app, posts are Only me and need a private account."),
      { type: "toggle", bind: "{{allow_comment}}", label: "Allow comments" },
      { type: "toggle", bind: "{{allow_duet}}", label: "Allow Duet" },
      { type: "toggle", bind: "{{allow_stitch}}", label: "Allow Stitch" },
      { type: "toggle", bind: "{{is_aigc}}", label: "AI-generated content" },
      { type: "toggle", bind: "{{commercial_disclosure}}", label: "Promotes a brand, product or service" },
      {
        type: "stack",
        direction: "vertical",
        gap: "xs",
        visibleIf: "{{commercial_disclosure}}",
        children: [
          { type: "toggle", bind: "{{brand_organic}}", label: "Your brand" },
          { type: "toggle", bind: "{{brand_content}}", label: "Branded content" },
        ],
      },
      note("By posting, you agree to TikTok's Music Usage Confirmation."),
      note("Branded content also falls under TikTok's Branded Content Policy.", "{{brand_content}}"),
    ],
    footer: footer("Post"),
  },
};

const VIEWS: Partial<Record<WriteTool, NativeConfirmationView>> = { upload_video: DRAFTS, publish_video: POST };

/** The native confirmation card for a video write. A fresh copy each time: the manifest build may annotate it. */
export function nativeConfirmation(tool: WriteTool): NativeConfirmationView {
  const view = VIEWS[tool];
  if (!view) throw new Error(`No native confirmation card for ${String(tool)}`);
  return JSON.parse(JSON.stringify(view)) as NativeConfirmationView;
}
