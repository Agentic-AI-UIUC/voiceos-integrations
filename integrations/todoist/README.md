# Todoist integration — 1.0.18

A VoiceOS integration for Todoist powered by Composio OAuth. It enables voice control to manage tasks, projects, sections, and personal labels, monitor productivity stats, and handle account authentication with interactive cards and confirmation dialogs.

## Download & Installation

- **Download Link**: [https://api.voiceos.com/integration-share/GZS8H9CtoVvI/page](https://api.voiceos.com/integration-share/GZS8H9CtoVvI/page)


## Platform and setup

VoiceOS launches the integration with `run.sh` on macOS and `run.cmd` on Windows.
Connect opens the Composio authorization page in your default browser on either platform.

Enter `COMPOSIO_API_KEY` in VoiceOS’s Todoist integration settings; VoiceOS stores
and injects it into the server environment. `.env.example` documents the required
variable. For direct local development with Bun, an ignored `.env` file can
supply it automatically.

## Tools

The integration exposes **18 tools: 15 business tools and 3 account/setup helpers**:

### Account & Setup
- **Connect Todoist** (`connect_account`): opens browser authorization and immediately returns its pending state and link, or verifies a saved active connection. The pending card checks for approval while it is open.
- **Todoist account** (`connection_status`): Displays the current connection status (active, pending, disconnected, or expired) with an account status card in the notch.
- **Disconnect Todoist** (`disconnect_account`): Unlinks the active Todoist account, revokes access, and clears cached state (requires confirmation).

### Tasks
- **Create task** (`create_task`): Creates a new task with editable name, optional project, section, priority, due date/string, and labels (requires confirmation). The card marks labels that don't exist yet as `(new)`.
- **Update task** (`update_task`): Updates an existing task's name, description, priority, due date, duration, deadline, or labels (requires confirmation). Labels are edited as plain names, one per line, and can all be removed by voice.
- **Complete task** (`close_task`): Completes/closes a task; recurring tasks automatically advance to their next occurrence (requires confirmation).
- **Get active tasks** (`get_active_tasks`): Read-only lookup with filters (project, section, label, priority, due date ranges), task ID resolution, and pagination.

### Projects & Sections
- **List Todoist projects** (`list_projects`): Read-only lookup listing projects with pagination.
- **Create project** (`create_project`): Creates a new project with a name and optional description, color, and favorite status (requires confirmation).
- **Delete project** (`delete_project`): Deletes a project along with all nested sections and tasks (requires confirmation).
- **List Todoist sections** (`list_sections`): Read-only lookup of sections, with optional project filtering and pagination.
- **Create section** (`create_section`): Creates a new section within a project (requires confirmation).
- **Delete section** (`delete_section`): Deletes a section and its contained tasks (requires confirmation).

### Labels
- **List Todoist labels** (`list_labels`): Read-only lookup of personal labels with name resolution, limit, and cursor pagination. The first page also returns shared label names (`shared_labels`), which have no ID.
- **Create label** (`create_label`): Creates a new personal label with a name and optional color and favorite status (requires confirmation).
- **Update label** (`update_label`): Renames a personal label or updates its color or favorite status (requires confirmation). Shared labels can't be changed.
- **Delete label** (`delete_label`): Deletes a personal label and removes it from all associated tasks (requires confirmation). Shared labels can't be deleted.

### Productivity
- **Get productivity stats** (`get_productivity_stats`): Read-only lookup returning completed tasks count, daily/weekly goals, and karma.

## Result and Confirmation Cards

Every action that changes data uses a confirmation card with a Cancel/Action footer. The screenshots show the macOS layout.

| Connect Account | Create Task | Delete Confirmation |
| :---: | :---: | :---: |
| ![Connect Todoist card](ui_images/connect.png) | ![Create task confirmation card](ui_images/create_task/create_task_with_date&project.png) | ![Delete project confirmation card](ui_images/deletion.png) |

| Update Task | Update Label | Get Active Tasks |
| :---: | :---: | :---: |
| ![Update task confirmation card](ui_images/update_task_name.png) | ![Update label confirmation card](ui_images/update_label.png) | ![Active tasks result card](ui_images/get_tasks.png) |

| Create Section |
| :---: |
| ![Create section confirmation card](ui_images/create_section.png) |

| Create Task with Labels | Update Task Labels | Remove All Labels |
| :---: | :---: | :---: |
| ![Create task card with labels](ui_images/create_task/create_task_with_labels.png) | ![Update task card editing labels](ui_images/update_task_labels.png) | ![Update task card removing all labels](ui_images/update_task_removelabels.png) |

- **Creation**: Task, project, section, and label creation share an editable `Name` field followed by a details summary. Due dates read like `Dec 17, 2026`. Projects, sections, and parent tasks show by name, never by raw ID.
- **Updates**: Both update cards show the original name and an editable `New name`, prefilled with the current name. They differ in how they show the other fields:
  - **Update task** shows a field only when the request changes it. The task has about 12 optional fields, so showing them all would make the card unreadable.
  - **Update label** always shows color and favorite, prefilled from the label's current values. A label has only three fields, so the card matches `create_label` and stays short. Prefilling also means saving never resets a value the user didn't mention.
- **Destructive actions**: Deletion confirmations display the item’s name and a warning explaining the consequences (e.g. deleting a project also deletes all containing sections and tasks).
- **Read-only lookups**: Return glance cards with structured data without prompting for confirmation.
- **Label operations**: `list_labels` reads labels with optional `limit` and `cursor`. Modifying labels is handled cleanly by dedicated `create_label`, `update_label`, and `delete_label` tools.
- **Labels on tasks**: Cards never show a raw list. Create task shows the labels as text, with `(new)` after names that don't exist yet. Update task shows the current labels as text and an editable `Replace labels` field with one name per line; leaving it blank keeps the labels, and "remove all labels" shows `Labels: Will be removed`.
  - **New labels**: When the user confirms, the server reads the personal and shared labels again and matches names regardless of case, using the stored spelling, so "Read" uses an existing `read`. Names that still don't exist are created as personal labels before the task is saved. Without this, Todoist would only attach the name to the task, and it would appear under Shared Labels.
  - **Failures**: If a label can't be created, the task isn't saved. If the task save fails after a label was created, the error says the label still exists. The result lists any labels that were created.

## Architecture & Reliability

- **SDK & Protocol Safety**: Built with `@composio/core` (0.28.0) and `@modelcontextprotocol/sdk`. The Composio SDK automatic version check is disabled to ensure stdout contains only valid MCP JSON-RPC protocol messages and prevents upgrade notices from disrupting communication.
- **Synchronous OAuth Handoff & Background Status Notification**: Connect is a short, synchronous browser handoff; it opens browser authorization and immediately returns a pending status with its link rather than blocking VoiceOS or scheduling an orphaned sidebar task. A non-blocking background watcher monitors Composio for browser approval and surfaces a single completion notification once active. Normal task and project writes omit sticky toast notifications to keep the UI clean (UIUC-17).
- **Resilient Recovery**: Stalled pending-link lookups abort safely after 8 seconds while caching the saved pending link, allowing users to resume authorization without lost state.

## Automated tests

From `integrations/todoist/`, run:

```sh
bun install
bun test
```

The repository's existing GitHub Actions workflow runs those commands for this
integration. No API keys, saved authorization, or live Todoist account are needed.

`tests/server.test.ts` starts a disposable copy of the real server and calls it
over MCP using the real Composio SDK. `tests/mock-composio.ts` intercepts every
fetch with local fixtures and rejects unexpected requests. The temporary server
copy redirects only its browser-opening import to a recording stub; the installed
integration and real OAuth state are never loaded or changed. Temporary files and
the child server are cleaned up when the suite finishes.

Coverage includes:

- The fifteen business tools, including separate label creation, updates, and deletion, and the three current
  account/setup helpers. The explicit catalog assertion documents the setup
  helpers separately; it does not imply additional business-tool approval.
- Exact Composio operations and arguments, partial updates, and invalid inputs.
- Action confirmation definitions, read-only confirmation exclusions, result-card limits, empty responses, and
  pagination while retaining full response data.
- Background OAuth success/failure notifications, credential redaction,
  and SDK-wrapped timeouts without repeating writes (per-write toasts removed per UIUC-17).
- MCP stdout remains protocol-only when npm advertises a newer Composio SDK;
  the SDK version check is disabled so upgrade notices cannot break the connection.
- Saved, pending, expired, revoked, disabled, and rejected account states;
  mocked OAuth completion and reuse; concurrent connects; disconnect success,
  unsupported provider revocation, and failure recovery. A stalled pending-link
  lookup aborts after eight seconds and keeps the saved link for recovery.
- Connect is a short, synchronous browser handoff; it returns pending immediately and relies on a non-blocking background watcher to surface completion notifications when browser authorization finishes. Stale or unapproved pending links are safely replaced with fresh sessions on reconnect. Status verification is checked via connection_status without reopening the browser. Concurrent Connect calls share a single authorization attempt; Connect and Disconnect cannot run at the same time.

These offline tests complement manual checks in VoiceOS and Todoist. They verify
notification payloads and confirmation definitions, not their visual rendering.
Mocked OAuth completion also does not verify provider consent or a real token
refresh. There is no live-account test script included or run by CI.
