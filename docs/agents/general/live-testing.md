# Live-testing VoiceOS with Cua Driver

:::note[Sample]
If we used this for VoiceOS, this would be the team's standard recipe for live-testing in the real app. In this sample, it's the recipe used on Eventbrite.
:::

Offline tests call the integration directly. In VoiceOS, the cloud agent chooses the tool and arguments. We saw it skip a prepare tool and get a schema denial before our server ran.

Live writes also exposed two ticket changes Eventbrite rejected. Switching Paid to Free requires `cost` set to `"<CUR>,0"`, with the event currency in place of `<CUR>`. Switching Donation to Paid requires `donation: false` and a quantity.

With Cua Driver, the lead sees the same confirmation card as the user, operates it in the real app, and reads the reply before checking the provider record. The human grants access once for the task. The lead can reproduce and fix a bug in the same session without asking the human to click through each case.

On Eventbrite we tested account connection, event list/get/create/update, ticket list/create/update/hide, and ticket type switches. We verified every write through the Eventbrite API and deleted the test data. The [bug log](pitfalls.md) records the schema denial and ticket transitions in detail.

## Set up on macOS

```sh
/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"
cua-driver --version
cua-driver permissions grant
cua-driver doctor
cua-driver status
cua-driver permissions status
```

The human grants control of the apps under test (VoiceOS and Eventbrite here) and authorizes creating and deleting test data in the test account.

Grant Accessibility and Screen Recording when prompted. Telemetry is on by default. Foreground clicks briefly move focus, and desktop screenshots can include other apps. Review images before sharing them.

Start a session for each task. Use its label as the `session` argument on every call that accepts it. If a call is refused with `session_ended`, start the session again. To use the helper below, use its session label.

```sh
cua-driver call start_session '{"session":"superset-computer-voiceos-island"}'
cua-driver list-tools
cua-driver describe get_window_state
```

## Drive the VoiceOS island

1. Find the VoiceOS process ID with `pgrep -x VoiceOS`. Click the notch at desktop scope and check a screenshot. If the island is still closed, click the notch again.
2. Call `list_windows` with the VoiceOS PID. The island only appears in this scoped list. Choose the window titled `VoiceOS Agent` and keep its window ID.
3. Capture it with `get_window_state` using both PID and window ID. Its Electron accessibility tree is empty. Use the screenshot to locate the input or confirmation button.
4. For every click inside the island, use coordinates from that capture and target the same PID and window ID. Desktop clicks can fall through. We opened images in Paradev underneath the island that way.
5. Aim `type_text` at the window, enter the request, and press Return there. Capture the window about three seconds later. If the agent is still thinking, capture it again. Replies usually took three to six seconds.
6. Read the card, approve the test write, then fetch the changed record through the provider API. Compare the stored fields with the request after every write. Delete the test data and verify the cleanup through the API.

For a verification script that needs `COMPOSIO_API_KEY`, prefer passing the key directly from your project’s secret store into the script’s environment. Keep it in memory and out of files and command output.

## Trace a failed call

```sh
grep -E 'Denied|Executing custom MCP tool|agent-confirm-response' ~/Library/Logs/VoiceOS/main.log | tail -50
```

Match the denial, execution, or confirmation to the request you just sent. If the agent paraphrases a failure, ask “What was the exact error message, word for word, and which tool did you call with which arguments?”

## Helper used on Eventbrite

Save this as `dk.sh` in a writable scratch directory and run `chmod +x dk.sh`. It stores captures next to the script. Its notch click uses (700, 14) on a 1400-wide desktop capture. Inspect your own capture and adjust those coordinates for your screen.

| Command | What it does |
| --- | --- |
| `./dk.sh shot desktop` | Saves a desktop screenshot so you can locate the notch. |
| `./dk.sh notch` | Toggles the island with a desktop click. Check that it opened. |
| `./dk.sh ishot island` | Saves the island screenshot and capture ID for the next click. |
| `./dk.sh iclick X Y` | Clicks the window at coordinates from the latest island capture. |
| `./dk.sh say X Y "list events"` | Clicks the input, types, presses Return, and saves a reply screenshot after three seconds. |

```bash
#!/bin/bash
# dk.sh shot NAME          desktop capture (needed only to see the notch / whole screen)
# dk.sh notch              toggle the island open/closed (desktop click on the notch)
# dk.sh ishot NAME         capture the island window itself
# dk.sh iclick X Y         click inside the island, coordinates from the latest ishot.
#                          Posted to the VoiceOS process, so it can't fall through to the app underneath.
# dk.sh say X Y TEXT       iclick the input, type TEXT, press return, then ishot "reply" after 3s
S=$(cd "$(dirname "$0")" && pwd); SES=superset-computer-voiceos-island
PID=$(pgrep -x VoiceOS | head -1)
win() { cua-driver call list_windows "{\"pid\":$PID}" | python3 -c "import json,sys;d=json.load(sys.stdin);print(next(w['window_id'] for w in d.get('windows',d) if w.get('title')=='VoiceOS Agent'))"; }
cap() { python3 -c "import json,sys;d=json.load(sys.stdin);print(d.get('capture_id') or sys.exit(json.dumps(d)))" > "$S/.cap"; }
case $1 in
  shot) cua-driver call get_desktop_state "{\"session\":\"$SES\",\"screenshot_out_file\":\"$S/$2.png\",\"max_image_dimension\":1400}" | cap && echo "$S/$2.png" ;;
  notch) "$0" shot .notch >/dev/null && cua-driver call click "{\"scope\":\"desktop\",\"delivery_mode\":\"foreground\",\"x\":700,\"y\":14,\"capture_id\":\"$(cat "$S/.cap")\",\"session\":\"$SES\"}" >/dev/null; sleep 1; echo toggled ;;
  ishot) cua-driver call get_window_state "{\"pid\":$PID,\"window_id\":$(win),\"session\":\"$SES\",\"screenshot_out_file\":\"$S/$2.png\"}" | cap && echo "$S/$2.png" ;;
  iclick) cua-driver call click "{\"pid\":$PID,\"window_id\":$(win),\"x\":$2,\"y\":$3,\"capture_id\":\"$(cat "$S/.cap")\",\"delivery_mode\":\"foreground\",\"session\":\"$SES\"}" | grep -q refused && echo REFUSED || echo clicked ;;
  say) "$0" iclick "$2" "$3" >/dev/null; W=$(win)
    cua-driver call type_text "{\"pid\":$PID,\"window_id\":$W,\"text\":\"$4\",\"session\":\"$SES\",\"delivery_mode\":\"foreground\"}" >/dev/null
    cua-driver call press_key "{\"pid\":$PID,\"window_id\":$W,\"key\":\"return\",\"session\":\"$SES\",\"delivery_mode\":\"foreground\"}" >/dev/null
    sleep 3; "$0" ishot reply ;;
esac
```
