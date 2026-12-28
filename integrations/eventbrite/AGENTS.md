# Working on the Eventbrite VoiceOS integration

[SPEC.md](SPEC.md) defines the supported behavior. VoiceOS uses `voiceos.integration.json` for tool discovery, confirmations, and permissions. It runs `server.ts` over MCP stdio through the platform launcher.

## VoiceOS contract

- Register each manifest tool in `server.ts` with matching names and inputs. Descriptions tell the voice agent when to use a tool. Resolve named events with `find_event` and verify the confirmed event name before writing.
- Every write has a native `confirmation` card with exactly one confirm and one cancel action in its footer. Every `{{arg}}` binding must exist in the input schema. The server uses the approved edits. Card text fields can submit blank strings and numbers as strings. Keep `editedText()` as a factory so MCP emits inline field schemas. Keep update-event visibility and online settings voice-only so untouched card controls cannot apply changes.
- Create and update schedule changes go through `create_event` or `update_event`. Cards display the server-formatted local range as read-only. Change times by voice and prepare a new card. The server validates the preview against a 15-minute, single-use draft and writes the stored values.
- Return model-readable data plus `_voiceos_glance.blocks`. Use at most three blocks, six list rows, and 60 characters per title. Use native `header`, `list`, `stats`, and `keyValue` blocks for event results. Keep attendee and order cards aggregate-only. Only a named attendee lookup may return matching names and check-in flags to the model. Never include emails or order details.
- Writes use `withFeedback` for progress. Only account connection and disconnection send result notifications. Reads have neither a confirmation card nor a write toast. An accepted write with an unexpected response shape uses `written()` so it cannot prompt an unsafe retry. Never retry a write automatically.
- Keep the 11 `executeAction` slugs aligned with the spec. Ticket writes use the Composio proxy and open their cards directly. Composio owns OAuth and refresh. The only network permission is `backend.composio.dev`. Long-running tools use background execution, and secrets come from the required password preference `COMPOSIO_API_KEY`. Write diagnostics to stderr and redact credentials.

## Refresh an installed copy on macOS

VoiceOS runs the installed copy at `~/Library/Application Support/VoiceOS/custom-mcps/composio-eventbrite/`. It also reads cached tool definitions from `~/Library/Application Support/VoiceOS/config.json`.

1. From `integrations/eventbrite/`, run `bun install`, `bun test`, and `bun build server.ts --target=bun --packages=external >/dev/null`. If Bun is missing from the shell, use `/Applications/VoiceOS.app/Contents/Resources/bun-runtime/bun`.
2. Quit VoiceOS with `osascript -e 'tell application "VoiceOS" to quit'`. Wait until `pgrep -fl '^/Applications/VoiceOS.app/Contents/MacOS/VoiceOS$'` returns no match.
3. Back up and refresh the installed files and cached manifest. From `integrations/eventbrite/`, run:

   ```sh
   python3 - <<'PY'
   import json
   import shutil
   import subprocess
   import tempfile
   from pathlib import Path

   source = Path.cwd()
   root = Path.home() / "Library/Application Support/VoiceOS"
   config_path = root / "config.json"
   target = root / "custom-mcps/composio-eventbrite"
   assert subprocess.run([
       "pgrep", "-f", "^/Applications/VoiceOS.app/Contents/MacOS/VoiceOS$"
   ], capture_output=True).returncode == 1, "Quit VoiceOS before refreshing"
   config = json.loads(config_path.read_text())
   manifest = json.loads((source / "voiceos.integration.json").read_text())
   assert manifest["id"] == "com.voiceos.generated.composio-eventbrite"
   entry, = [item for item in config["installedIntegrations"] if item["manifest"]["id"] == manifest["id"]]
   server, = [item for item in config["customMcpServers"] if item["id"] == entry["serverId"]]
   assert Path(entry["dirPath"]) == Path(server["cwd"]) == target
   files = ("server.ts", "voiceos.integration.json")
   assert all((source / name).is_file() and (target / name).is_file() for name in files)

   backup = Path(tempfile.mkdtemp(prefix="eventbrite-refresh-backup-", dir=root))
   shutil.copyfile(config_path, backup / "config.json")
   (backup / "config.json").chmod(0o600)
   for name in files:
       shutil.copy2(target / name, backup / name)
   print("Backup:", backup)
   for name in files:
       shutil.copy2(source / name, target / name)

   entry["manifest"] = manifest
   server["confirmTools"] = [tool["name"] for tool in manifest["tools"] if tool.get("confirmation")]
   with tempfile.NamedTemporaryFile(mode="w", dir=root, prefix=".eventbrite-config-", delete=False) as temporary:
       json.dump(config, temporary, indent=2)
       temporary.write("\n")
   Path(temporary.name).replace(config_path)
   PY
   ```

   Keep backups local because the config contains credentials. Preserve local `.env` files and `~/.voiceos/eventbrite-composio-user.json`. If dependencies changed, also back up and copy `package.json` and `bun.lock`, then run `bun install` in the installed folder before reopening. To roll back, quit VoiceOS and restore the backed-up files and config.

4. Reopen with `env -u ELECTRON_RUN_AS_NODE open -a /Applications/VoiceOS.app`. Check that MCP `tools/list` against the installed server exposes the same tool names as the manifest, including read-only `publish_event` and `unpublish_event` and their confirmation tools. Tool discovery requires no Composio key.
5. Live VoiceOS checks covered connection, event list/get/create/update, and ticket list/create/update/hide and type switches. Remaining checks are orders and attendees with real data, plus Publish, Unpublish and Cancel warnings and result feedback on a disposable event.
