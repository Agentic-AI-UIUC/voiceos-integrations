export const reviewOnlyFields = new Set(["site_name", "destination_urls", "collection_name", "item_name", "page_name"]);

type Read = (slug: string, args: Record<string, unknown>) => Promise<any>;
const same = (given: unknown, actual: unknown, label: string) => {
  if (typeof given !== "string" || !given.trim()) throw new Error(`Provide the ${label} from a fresh Webflow read before requesting this write.`);
  if (given.trim() !== actual) throw new Error(`${label} no longer matches Webflow. Read the target again before retrying. No write was sent.`);
};
const siteName = (site: any) => site?.displayName || site?.name;
const collectionName = (collection: any) => collection?.displayName || collection?.name;
const itemName = (item: any) => item?.fieldData?.name || item?.name;
const pageName = (page: any) => page?.title || page?.name;
const unwrapped = (data: any, field: string) => data?.[field] || data;

export function destinationUrls(site: any, input: Record<string, unknown>) {
  const urls: string[] = [];
  if (input.publish_to_webflow_subdomain === true) {
    if (!site?.shortName) throw new Error("Webflow did not return the staging subdomain. No publish was sent.");
    urls.push(`https://${site.shortName}.webflow.io`);
  }
  const domains = Array.isArray(site?.customDomains) ? site.customDomains : [];
  for (const id of Array.isArray(input.custom_domains) ? input.custom_domains : []) {
    const domain = domains.find((d: any) => d.id === id);
    if (!domain) throw new Error("A custom domain is not attached to this site. No publish was sent.");
    const host = domain.url || domain.name || domain.domain;
    if (typeof host !== "string" || !host) throw new Error("Webflow did not return a custom domain URL. No publish was sent.");
    urls.push(`https://${host.replace(/^https?:\/\//, "").replace(/\/$/, "")}`);
  }
  if (!urls.length) throw new Error("Select staging or a custom domain before publishing.");
  return urls.join(", ");
}
export async function validateWriteLabels(name: string, input: Record<string, unknown>, read: Read) {
  if (name === "publish_site") {
    const site = unwrapped(await read("WEBFLOW_GET_SITE_INFO", { site_id: input.site_id }), "site");
    if (site?.id !== input.site_id) throw new Error("Webflow returned a different site. No publish was sent.");
    same(input.site_name, siteName(site), "site name");
    same(input.destination_urls, destinationUrls(site, input), "destination URLs");
  }
  if (["create_collection_item", "update_collection_item", "delete_collection_item"].includes(name)) {
    const collection = unwrapped(await read("WEBFLOW_GET_COLLECTION", { collection_id: input.collection_id }), "collection");
    if (collection?.id !== input.collection_id) throw new Error("Webflow returned a different collection. No write was sent.");
    same(input.collection_name, collectionName(collection), "collection name");
    if (name === "create_collection_item") same(input.item_name, (input.field_data as any)?.name, "new item name");
    else {
      const item = unwrapped(await read("WEBFLOW_GET_COLLECTION_ITEM", { collection_id: input.collection_id, item_id: input.item_id }), "item");
      if (item?.id !== input.item_id) throw new Error("Webflow returned a different item. No write was sent.");
      same(input.item_name, itemName(item), "item name");
    }
  }
  if (name === "update_page_content") {
    const page = unwrapped(await read("WEBFLOW_GET_PAGE", { page_id: input.page_id, ...(input.locale_id ? { locale_id: input.locale_id } : {}) }), "page");
    if (page?.id !== input.page_id) throw new Error("Webflow returned a different page. No write was sent.");
    same(input.page_name, pageName(page), "page name");
  }
}
