import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type State = { user?: string; account?: string; pending?: { id: string; url: string }; authConfig?: string; disconnectedAccountId?: string };
export const statePath = join(homedir(), ".voiceos", "webflow-composio", "connection.json");
export const accountRequestOptions = () => ({ signal: AbortSignal.timeout(60000), maxRetries: 0 });
export async function loadState(file = statePath): Promise<State> {
  try { return JSON.parse(await readFile(file, "utf8")) || {}; }
  catch (error: any) { if (error?.code === "ENOENT") return {}; throw new Error("Saved Webflow connection is unreadable. Reconnect Webflow."); }
}
export async function saveState(state: State, file = statePath) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(state), { mode: 0o600 });
}
export function selectedAccount(state: State) {
  const manual = process.env.WEBFLOW_CONNECTED_ACCOUNT_ID?.trim();
  return manual && manual !== state.disconnectedAccountId ? manual : state.account;
}
function assertWebflow(account: any, id: string, user?: string) {
  if (account?.id !== id || account?.toolkit?.slug !== "webflow" || (user && account?.user_id !== user)) throw new Error("Webflow account ownership could not be verified. Reconnect Webflow.");
  if (account?.auth_config?.auth_scheme !== "OAUTH2" && account?.authScheme !== "OAUTH2") throw new Error("The Webflow connection must use OAuth2.");
}
export async function connect(authConfigInput: string | undefined, c: any, file = statePath) {
  const state = await loadState(file);
  const authConfig = authConfigInput?.trim() || process.env.COMPOSIO_AUTH_CONFIG_ID?.trim() || state.authConfig;
  if (!authConfig) throw new Error("Save your Webflow OAuth auth config ID in VoiceOS Setup, or provide it when connecting.");
  const config = await c.authConfigs.get(authConfig, accountRequestOptions());
  if (config?.toolkit?.slug !== "webflow" || config?.authScheme !== "OAUTH2") throw new Error("Auth config is not Webflow OAuth2.");
  if (!state.user) state.user = `voiceos-webflow-${randomUUID()}`;
  if (state.pending?.url) return state.pending.url;
  const link = await c.connectedAccounts.link(state.user, authConfig, {}, accountRequestOptions());
  if (!link?.id || !link?.redirectUrl || new URL(link.redirectUrl).protocol !== "https:") throw new Error("Composio did not return a secure authorization link.");
  state.pending = { id: link.id, url: link.redirectUrl };
  state.authConfig = authConfig;
  await saveState(state, file);
  return link.redirectUrl as string;
}
export async function check(c: any, file = statePath) {
  const state = await loadState(file);
  if (state.pending) {
    const raw = await c.client.connectedAccounts.retrieve(state.pending.id, accountRequestOptions());
    if (raw?.status === "ACTIVE") {
      assertWebflow(raw, state.pending.id, state.user);
      state.account = raw.id;
      delete state.pending;
      delete state.disconnectedAccountId;
      await saveState(state, file);
      return { status: "connected", message: "Webflow is connected and ready to use." };
    }
    return { status: "pending", message: "Finish Webflow authorization in your browser, then check status again.", authorization_url: state.pending.url };
  }
  const id = selectedAccount(state);
  if (!id) return { status: "disconnected", message: "Webflow is not connected. Ask to connect Webflow." };
  const raw = await c.client.connectedAccounts.retrieve(id, accountRequestOptions());
  assertWebflow(raw, id, state.account ? state.user : undefined);
  if (raw.status !== "ACTIVE" || raw.isDisabled) return { status: "expired", message: "Webflow authorization expired or was revoked. Reconnect Webflow." };
  return { status: "connected", message: "Webflow is connected and ready to use." };
}
export async function disconnect(c: any, file = statePath) {
  const state = await loadState(file);
  const id = selectedAccount(state);
  if (id) {
    const raw = await c.client.connectedAccounts.retrieve(id, accountRequestOptions());
    assertWebflow(raw, id, state.account ? state.user : undefined);
    const result = await c.connectedAccounts.delete(id, accountRequestOptions());
    if (result?.success === false) throw new Error("Composio did not disconnect Webflow.");
    state.disconnectedAccountId = id;
  }
  delete state.account;
  delete state.pending;
  await saveState(state, file);
  return { status: "disconnected", message: "Webflow was disconnected in Composio. Your site content was not deleted." };
}
