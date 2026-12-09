import { z } from "zod";

const id = z.string().min(1);
const object = z.record(z.unknown());
const pagination = { limit: z.number().int().min(1).max(100).optional(), offset: z.number().int().min(0).optional() };

export const VERSION = "20260826_00";
export const AUTH_CONFIG = "ac_zV4rC7Q0tOMo";
export const tools = [
  { name: "list_sites", title: "List sites", slug: "WEBFLOW_LIST_WEBFLOW_SITES", description: "Use when the user asks which Webflow sites they can access.", schema: {}, write: false, list: "sites" },
  { name: "publish_site", title: "Publish site", slug: "WEBFLOW_PUBLISH_SITE", description: "Use when the user asks to publish a specific Webflow site after reviewing the target and destination.", schema: { site_id: id, custom_domains: z.array(id).optional(), publish_to_webflow_subdomain: z.boolean().optional() }, write: true },
  { name: "list_collections", title: "List collections", slug: "WEBFLOW_LIST_COLLECTIONS", description: "Use when the user asks to browse CMS collections in a Webflow site.", schema: { site_id: id }, write: false, list: "collections" },
  { name: "get_collection", title: "Get collection", slug: "WEBFLOW_GET_COLLECTION", description: "Use when the user asks for one CMS collection's fields or details.", schema: { collection_id: id }, write: false },
  { name: "create_collection_item", title: "Create collection item", slug: "WEBFLOW_CREATE_COLLECTION_ITEM", description: "Use when the user asks to create an item in a specific CMS collection.", schema: { collection_id: id, field_data: object, is_draft: z.boolean().optional() }, write: true },
  { name: "update_collection_item", title: "Update collection item", slug: "WEBFLOW_UPDATE_COLLECTION_ITEM_V2", description: "Use when the user asks to edit a specific CMS item. Review its exact ID and changed fields.", schema: { collection_id: id, item_id: id, field_data: object, is_draft: z.boolean().optional() }, write: true },
  { name: "delete_collection_item", title: "Delete collection item", slug: "WEBFLOW_DELETE_COLLECTION_ITEM", description: "Use when the user explicitly asks to delete a specific CMS item.", schema: { collection_id: id, item_id: id }, write: true },
  { name: "list_pages", title: "List pages", slug: "WEBFLOW_LIST_PAGES", description: "Use when the user asks which pages a Webflow site has.", schema: { site_id: id, ...pagination }, write: false, list: "pages" },
  { name: "get_page_content", title: "Get page content", slug: "WEBFLOW_GET_PAGE_DOM", description: "Use when the user asks to read the content or DOM of a Webflow page.", schema: { page_id: id, locale_id: id.optional(), ...pagination }, write: false },
  { name: "update_page_content", title: "Update page content", slug: "WEBFLOW_UPDATE_PAGE_METADATA", description: "Use when the user asks to update a Webflow page title, slug, SEO title or description, or Open Graph metadata. For a page SEO description request, call this tool with seo.description. This is the approved page update action.", schema: { page_id: id, locale_id: id.optional(), title: id.optional(), slug: id.optional(), seo: z.object({ title: z.string().optional(), description: z.string().optional() }).optional(), open_graph: z.object({ title: z.string().optional(), description: z.string().optional(), title_copied: z.boolean().optional(), description_copied: z.boolean().optional() }).optional() }, write: true }
] as const;

export const approved = new Set(tools.map(t => t.slug));
