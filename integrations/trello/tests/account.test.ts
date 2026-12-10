import { expect, test } from "bun:test";
import { ComposioError, connectUrl, disconnect, linkStatus } from "../server.ts";
import { C_LOGIN, connect, makeRequest, makeTrello } from "./fake.ts";

const accountsPath = "GET /connected_accounts?toolkit_slugs=trello&user_ids=voiceos-test&limit=100&order_by=created_at&order_direction=desc";
const link = "https://backend.composio.dev/link/lk_123";

test("linkStatus asks only for this user's Trello accounts; ACTIVE wins, else the newest status", async () => {
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a", status: "EXPIRED", created_at: "2026-10-01" }, { id: "b", status: "INITIATED", created_at: "2026-11-01" }] }),
  });
  expect(await linkStatus(api.request, "voiceos-test")).toBe("INITIATED");
  expect(api.calls).toEqual([accountsPath]);
  const active = makeRequest({ "GET /connected_accounts": () => ({ items: [{ id: "a", status: "EXPIRED" }, { id: "b", status: "ACTIVE" }] }) });
  expect(await linkStatus(active.request, "u")).toBe("ACTIVE");
  expect(await linkStatus(makeRequest({ "GET /connected_accounts": () => ({ items: [] }) }).request, "u")).toBe("NONE");
});

test("connectUrl: a first connect creates the Composio-managed Trello auth config when there is none", async () => {
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [] }),
    "GET /auth_configs": () => ({ items: [] }),
    "POST /auth_configs": (body) => {
      expect(body).toEqual({ toolkit: { slug: "trello" }, auth_config: { type: "use_composio_managed_auth", name: "Trello (VoiceOS)" } });
      return { auth_config: { id: "ac_new" } };
    },
    "POST /connected_accounts/link": (body) => {
      expect(body).toEqual({ auth_config_id: "ac_new", user_id: "voiceos-test" });
      return { redirect_url: link };
    },
  });
  expect(await connectUrl(api.request, "voiceos-test")).toBe(link);
});

test("connectUrl: an existing account is re-authorized in place when Composio allows it", async () => {
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "ca_old", status: "EXPIRED" }] }),
    "POST /connected_accounts/ca_old/refresh": () => ({ redirect_url: link }),
  });
  expect(await connectUrl(api.request, "voiceos-test")).toBe(link);
  expect(api.calls).toEqual([accountsPath, "POST /connected_accounts/ca_old/refresh"]);
});

test("connectUrl: when refresh isn't supported (OAuth1), it falls back to a new link through the enabled auth config", async () => {
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "ca_old", status: "EXPIRED" }] }),
    "POST /connected_accounts/ca_old/refresh": () => {
      throw new ComposioError("Composio HTTP 400: refresh not supported", "composio", 400);
    },
    "GET /auth_configs": () => ({ items: [{ id: "ac_off", status: "DISABLED" }, { id: "ac_on", status: "ENABLED" }] }),
    "POST /connected_accounts/link": (body) => ({ redirect_url: body.auth_config_id === "ac_on" ? link : "wrong" }),
  });
  expect(await connectUrl(api.request, "voiceos-test")).toBe(link);
});

test("connectUrl: a Composio server error on refresh is not hidden", async () => {
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "ca_old" }] }),
    "POST /connected_accounts/ca_old/refresh": () => {
      throw new ComposioError("Composio HTTP 503: down", "composio", 503);
    },
  });
  await expect(connectUrl(api.request, "u")).rejects.toThrow("503");
});

test("disconnect: revokes, then deletes every connection; a provider that can't revoke still gets deleted", async () => {
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a1" }, { id: "a2" }] }),
    "POST /connected_accounts/a1/revoke": () => ({}),
    "POST /connected_accounts/a2/revoke": () => {
      throw new ComposioError("Composio HTTP 400: revoke not supported", "composio", 400);
    },
    "DELETE /connected_accounts/": () => ({}),
  });
  expect(await disconnect(api.request, "voiceos-test")).toEqual({ removed: 2, revokedAtTrello: false });
  expect(api.calls).toEqual([
    accountsPath,
    "POST /connected_accounts/a1/revoke",
    "DELETE /connected_accounts/a1",
    "POST /connected_accounts/a2/revoke",
    "DELETE /connected_accounts/a2",
  ]);
});

test("disconnect: a server error on revoke stops before deleting", async () => {
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a1" }] }),
    "POST /connected_accounts/a1/revoke": () => {
      throw new ComposioError("Composio HTTP 500: oops", "composio", 500);
    },
    "DELETE /connected_accounts/": () => ({}),
  });
  await expect(disconnect(api.request, "u")).rejects.toThrow();
  expect(api.calls).not.toContain("DELETE /connected_accounts/a1");
});

// ---------------------------------------------------------------- the account tools, end to end

test("connect_account: when not connected, the sign-in link is on the card, not in what the model reads", async () => {
  const t = makeTrello();
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [] }),
    "GET /auth_configs": () => ({ items: [{ id: "ac_on", status: "ENABLED" }] }),
    "POST /connected_accounts/link": () => ({ redirect_url: link }),
  });
  const { call } = await connect(t.execute, api.request);
  const r = await call("connect_account");
  expect(r.connected).toBe(false);
  const { _voiceos_glance, html, ...forModel } = r;
  expect(JSON.stringify(forModel)).not.toContain(link);
  expect(html).toContain(link);
  expect(html).toContain("Connect Trello");
});

test("connect_account: when connected, it names the account and starts no sign-in", async () => {
  const t = makeTrello();
  const api = makeRequest({ "GET /connected_accounts": () => ({ items: [{ id: "ca_1", status: "ACTIVE" }] }) });
  const { call } = await connect(t.execute, api.request);
  const r = await call("connect_account");
  expect(r).toMatchObject({ connected: true, message: "Trello is connected as Pat Lee." });
  expect(api.calls.some((c) => c.includes("/link") || c.includes("/refresh"))).toBe(false);
});

test("connection_status never starts a sign-in", async () => {
  const t = makeTrello();
  const api = makeRequest({ "GET /connected_accounts": () => ({ items: [{ id: "a", status: "EXPIRED" }] }) });
  const { call } = await connect(t.execute, api.request);
  const r = await call("connection_status");
  expect(r).toMatchObject({ connected: false, status: "EXPIRED" });
  expect(r.message).toContain("expired");
  expect(api.calls).toEqual([accountsPath]);
});

test("disconnect_account: reports what it removed", async () => {
  const t = makeTrello();
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a1", status: "ACTIVE" }] }),
    "POST /connected_accounts/a1/revoke": () => ({}),
    "DELETE /connected_accounts/a1": () => ({}),
  });
  const { call } = await connect(t.execute, api.request);
  expect(await call("disconnect_account")).toMatchObject({ disconnected: true, connections_removed: 1, message: "Trello is disconnected. Nothing in Trello was changed." });
});

test("a tool run with no Trello connection says to connect, with the link on its error card only", async () => {
  const t = makeTrello();
  t.failures.set(
    "TRELLO_GET_CARDS_BY_ID_CARD",
    new ComposioError("Composio HTTP 404: No connected account found for user ID voiceos-test for toolkit trello", "composio", 404, "ActionExecute_ConnectedAccountNotFound"),
  );
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [] }),
    "GET /auth_configs": () => ({ items: [{ id: "ac_on", status: "ENABLED" }] }),
    "POST /connected_accounts/link": () => ({ redirect_url: link }),
  });
  const { call } = await connect(t.execute, api.request);
  const r = await call("get_card", { card: C_LOGIN });
  expect(r).toMatchObject({ isError: true, reconnect: true });
  expect(r.error).toContain("Trello isn't connected yet");
  expect(r.connect_url).toBeUndefined();
  expect(r.html).toContain(link);
});

test("Trello rejecting the stored token (invalid token) is a reconnect, not a generic failure", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", new ComposioError("invalid token", "tool", 401));
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a", status: "EXPIRED" }] }),
    "POST /connected_accounts/a/refresh": () => ({ redirect_url: link }),
  });
  const { call } = await connect(t.execute, api.request);
  const r = await call("list_cards", { board: "Launch" });
  expect(r.reconnect).toBe(true);
  expect(r.error).toContain("expired");
});
