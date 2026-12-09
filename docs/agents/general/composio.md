# Composio notes

:::note[Sample]
If we used this for VoiceOS, this page would collect Composio behavior found across every Composio-backed integration. In this sample, the notes come from Eventbrite.
:::

## What survives a reinstall

Composio holds the provider’s OAuth2 token. The integration keeps its Composio user ID and connection ID in a file such as `~/.voiceos/eventbrite-composio-user.json`. Keeping that file outside the installed folder lets a refreshed or reinstalled server reuse the connection.

The Composio project API key is separate from the provider token. VoiceOS saves the key in `config.json` as an encrypted value beginning with `enc`. The running integration server’s environment holds the plaintext copy.

## When a write succeeds but a field stays unchanged

Composio action schemas use `additionalProperties: false`. In the Eventbrite integration, actions silently dropped fields they did not recognize, including `donation` and `hidden`. Read the record back from Eventbrite to check that each requested field changed.

For fields the action cannot send, use `composio.tools.proxyExecute`. It reuses the connected account’s OAuth authorization. Restrict each call to the exact provider path the tool needs. Eventbrite’s proxy base URL omits the API version, so start the path with `/v3/`.
