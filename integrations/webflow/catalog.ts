import { z } from "zod";

const id = z.string().min(1);
const label = z.string().min(1);
const object = z.record(z.unknown());
const changeSummary = z.string().min(1).describe("One readable line per changed field in the form Field: value. No JSON or unchanged fields.");
const pagination = { limit: z.number().int().min(1).max(100).optional(), offset: z.number().int().min(0).optional() };

export const VERSION = "20260826_00";
export const tools = [
  { name: "list_sites", title: "List sites", slug: "WEBFLOW_LIST_WEBFLOW_SITES", description: "Use when the user asks which Webflow sites they can access. Returns names and domain details for review.", schema: {}, write: false, list: "sites" },
  { name: "publish_site", title: "Publish site", slug: "WEBFLOW_PUBLISH_SITE", description: "Use when the user asks to publish a site. First list sites to get its name and destination URLs.", schema: { site_id: id, site_name: label, destination_urls: label, custom_domains: z.array(id).optional(), publish_to_webflow_subdomain: z.boolean().optional() }, write: true },
  { name: "list_collections", title: "List collections", slug: "WEBFLOW_LIST_COLLECTIONS", description: "Use when the user asks to browse CMS collections in a Webflow site.", schema: { site_id: id }, write: false, list: "collections" },
  { name: "get_collection", title: "Get collection", slug: "WEBFLOW_GET_COLLECTION", description: "Use when the user asks for a collection or an item name before editing or deleting it.", schema: { collection_id: id, item_id: id.optional() }, write: false },
  { name: "create_collection_item", title: "Create collection item", slug: "WEBFLOW_CREATE_COLLECTION_ITEM", description: "Create a CMS item. Read its collection name first. Do not add a slug unless the user asks.", schema: { collection_id: id, collection_name: label, item_name: label, field_data: object, is_draft: z.boolean().optional(), change_summary: changeSummary }, write: true },
  { name: "update_collection_item", title: "Update collection item", slug: "WEBFLOW_UPDATE_COLLECTION_ITEM_V2", description: "Use when the user asks to edit a CMS item. Get the item and collection names first.", schema: { collection_id: id, collection_name: label, item_id: id, item_name: label, field_data: object, is_draft: z.boolean().optional(), change_summary: changeSummary }, write: true },
  { name: "delete_collection_item", title: "Delete collection item", slug: "WEBFLOW_DELETE_COLLECTION_ITEM", description: "Use when the user asks to delete a CMS item. Get its item and collection names first.", schema: { collection_id: id, collection_name: label, item_id: id, item_name: label }, write: true },
  { name: "list_pages", title: "List pages", slug: "WEBFLOW_LIST_PAGES", description: "Use when the user asks which pages a Webflow site has or needs a page name for review.", schema: { site_id: id, ...pagination }, write: false, list: "pages" },
  { name: "get_page_content", title: "Get page content", slug: "WEBFLOW_GET_PAGE_DOM", description: "Use when the user asks to read the content or DOM of a Webflow page.", schema: { page_id: id, locale_id: id.optional(), ...pagination }, write: false },
  { name: "update_page_content", title: "Update page content", slug: "WEBFLOW_UPDATE_PAGE_METADATA", description: "Use when the user asks to update page metadata or SEO. List pages to get its current name first.", schema: { page_id: id, page_name: label, locale_id: id.optional(), title: id.optional(), slug: id.optional(), seo: z.object({ title: z.string().optional(), description: z.string().optional() }).optional(), open_graph: z.object({ title: z.string().optional(), description: z.string().optional(), title_copied: z.boolean().optional(), description_copied: z.boolean().optional() }).optional(), change_summary: changeSummary }, write: true }
] as const;

export const approved = new Set(tools.map(t => t.slug));
export const accountTools = [
  { name: "connect_account", title: "Connect Webflow", description: "Use when the user asks to link Webflow. Return the Composio OAuth2 authorization link.", write: true, schema: { auth_config_id: id.optional() } },
  { name: "connection_status", title: "Webflow connection status", description: "Use when the user asks whether Webflow is connected or OAuth is pending.", write: false, schema: {} },
  { name: "disconnect_account", title: "Disconnect Webflow", description: "Use when the user asks to unlink Webflow. Does not delete site content.", write: true, schema: {} }
] as const;
