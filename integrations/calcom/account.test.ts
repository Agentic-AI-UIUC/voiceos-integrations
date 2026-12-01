import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ComposioClient, installUserId } from "./server.ts";
import manifest from "./voiceos.integration.json";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("install identities persist across launches and differ between homes", () => {
  const root = mkdtempSync(join(tmpdir(), "cal-install-"));
  try {
    const first = installUserId(join(root, "one"));
    expect(installUserId(join(root, "one"))).toBe(first);
    expect(installUserId(join(root, "two"))).not.toBe(first);
    writeFileSync(join(root, "one/.voiceos/calcom-user-id"), "invalid");
    expect(() => installUserId(join(root, "one"))).toThrow("invalid");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const client = new ComposioClient("fixture-key", "install-a");
const other = { id: "other", user_id: "install-b", status: "ACTIVE" };
const own = { id: "own", user_id: "install-a", status: "ACTIVE", toolkit: { slug: "cal" } };
type Request = { url: URL; method: string; body?: any };
function mockComposio(respond: (request: Request) => unknown) {
  const calls: Request[] = [];
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe("https://backend.composio.dev");
    expect(init.redirect).toBe("error");
    if (url.pathname.endsWith("/connected_accounts")) {
      expect(url.searchParams.get("user_ids")).toBe("install-a");
      expect(url.searchParams.get("toolkit_slugs")).toBe("cal");
    }
    const request = { url, method: init.method!, body: init.body && JSON.parse(String(init.body)) };
    calls.push(request);
    return Response.json(respond(request));
  }) as typeof fetch;
  return calls;
}

test("status and execution reject connections from other installs or toolkits", async () => {
  mockComposio(() => ({items: [other, {...own, toolkit: {slug: "asana"}}]}));
  expect((await client.accountAction("connection_status")).connected).toBe(false);
  await expect(client.getAccount()).rejects.toThrow("connect Cal.com");
});

test("execution refuses ambiguous accounts", async () => {
  mockComposio(() => ({items: [own, {...own, id: "second"}]}));
  await expect(client.getAccount()).rejects.toThrow("Multiple");
});

test("connect creates managed OAuth and binds the hosted sign-in link to this install", async () => {
  const calls = mockComposio(({url, method, body}) => {
    if (url.pathname.endsWith("/connected_accounts")) return {items: [other]};
    if (url.pathname.endsWith("/auth_configs") && method === "GET") return {items: [{id: "key", status: "ENABLED", auth_scheme: "API_KEY"}]};
    if (url.pathname.endsWith("/auth_configs")) {
      expect(body.toolkit.slug).toBe("cal");
      return { auth_config: { id: "new" } };
    }
    expect(body).toEqual({auth_config_id: "new", user_id: "install-a"});
    return {redirect_url: "https://connect.composio.dev/link/fixture"};
  });
  expect((await client.accountAction("connect_account")).url).toContain("https://connect.composio.dev/");
  expect(calls).toHaveLength(4);
});

test("disconnect handles all pages and removes only this install's Cal connections", async () => {
  const calls = mockComposio(({url, method}) => {
    if (method === "DELETE") return {};
    return url.searchParams.has("cursor") ? {items: [own]} : {items: [other], next_cursor: "next"};
  });
  expect((await client.accountAction("disconnect_account")).connected).toBe(false);
  expect(calls.filter(c => c.method === "DELETE").map(c => c.url.pathname)).toEqual(["/api/v3.1/connected_accounts/own"]);
});

test("destructive confirmations have native cancel and confirm actions", () => {
  for (const name of ["disconnect_account", "cancel_booking"]) {
    const root = manifest.tools.find(t => t.name === name)!.confirmation!.root;
    expect(root.type).toBe("card");
    expect(root.footer![0].items.map(i => i.role)).toEqual(["cancel", "confirm"]);
    expect(JSON.stringify(root)).not.toContain("bookingId");
  }
});
