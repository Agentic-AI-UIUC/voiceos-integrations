import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Composio } from "@composio/core";
import { z } from "zod";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { platform } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

// Composio owns OAuth, token storage/refresh, and Todoist requests.
// This adapter only saves this installation's identity and connection reference.
const server = new McpServer({ name: "composio-todoist", version: "1.0.18" });
// BEGIN TOOL CATALOG
const catalog: any = {
  "version": "20260731_00",
  "tools": [
    {
      "name": "create_task",
      "title": "Create task",
      "slug": "TODOIST_CREATE_TASK",
      "description": "Create a Todoist task. Use when asked to add a task, reminder, or recurring task. Put scheduling in due_string or exactly one precise due field. For a specific due date without a time, use due_date in the format Nov 13, 2026. Resolve project, section, and parent task IDs using lookups and pass each one's name (project_name, section_name, parent_name) for the confirmation; never guess IDs. With labels, check list_labels first, use the stored spelling, and pass labels_text with (new) after names that don't exist yet.",
      "readOnly": false,
      "inputSchema": {
        "type": "object",
        "title": "CreateTaskRequest",
        "required": [
          "content"
        ],
        "properties": {
          "order": {
            "type": "integer",
            "title": "Order",
            "examples": [
              1,
              2,
              3
            ],
            "description": "Non-zero integer value used to sort tasks under the same parent."
          },
          "labels": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "title": "Labels",
            "examples": [
              [
                "Food",
                "Shopping"
              ]
            ],
            "description": "Label names for the task. Write each label as the user said it: if it matches a list_labels name ignoring case, use that stored spelling; otherwise keep the user's word exactly. Never pluralize, singularize, fix spelling, or swap in a similar existing label. Names that don't exist yet are created as personal labels when the user confirms."
          },
          "content": {
            "type": "string",
            "title": "Content",
            "examples": [
              "Buy milk",
              "Call John about the project"
            ],
            "description": "Task content/title. Can contain markdown-formatted text and hyperlinks. Do NOT include due dates or times in this field - use due_string instead."
          },
          "due_date": {
            "type": "string",
            "title": "Due Date",
            "examples": [
              "Nov 13, 2026"
            ],
            "description": "Date without a time, relative to user's timezone. Use the English short month, day, and four-digit year (e.g. Nov 13, 2026) for a readable confirmation. YYYY-MM-DD is also accepted. For natural language dates, use due_string instead. Only one due_* field can be used at a time (except due_lang). Cannot express recurrence; one-off tasks only. Use due_string (e.g., 'every Friday') for recurring schedules."
          },
          "due_lang": {
            "type": "string",
            "title": "Due Lang",
            "pattern": "^[a-z]{2}$",
            "examples": [
              "en",
              "pt",
              "es",
              "fr",
              "de"
            ],
            "description": "2-letter ISO 639-1 language code for parsing due_string. Required when due_string is in a language other than English. Supported codes: da (Danish), de (German), en (English), es (Spanish), fi (Finnish), fr (French), it (Italian), ja (Japanese), ko (Korean), nb (Norwegian), nl (Dutch), pl (Polish), pt (Portuguese), ru (Russian), sv (Swedish), tw (Traditional Chinese), zh (Chinese)."
          },
          "duration": {
            "type": "integer",
            "title": "Duration",
            "examples": [
              15,
              30,
              60
            ],
            "description": "Task duration amount as a positive integer. Must be used together with duration_unit. Use this field for task duration instead of embedding 'for X minutes' in due_string. Example: for a 15-minute task, set duration=15 and duration_unit='minute'.",
            "exclusiveMinimum": 0,
            "minimum": 1
          },
          "priority": {
            "type": "integer",
            "title": "Priority",
            "maximum": 4,
            "minimum": 1,
            "examples": [
              1,
              2,
              3,
              4
            ],
            "description": "Task priority from 1 (normal) to 4 (urgent)."
          },
          "parent_id": {
            "type": "string",
            "title": "Parent Id",
            "examples": [
              "2995104339"
            ],
            "description": "Parent task ID for creating subtasks. Use IDs from TODOIST_GET_ALL_TASKS or TODOIST_GET_ACTIVE_TASK."
          },
          "due_string": {
            "type": "string",
            "title": "Due String",
            "examples": [
              "tomorrow at 12:00",
              "next Monday at 15:00",
              "in 2 hours",
              "every Friday at 9am",
              "Jan 21, 2026"
            ],
            "description": "Human-defined due date in arbitrary format. Accepts natural language expressions like 'tomorrow', 'next Monday at 3pm', 'in 2 hours', 'every Friday'. Also accepts formatted dates like 'Jan 21, 2026' or ISO dates like '2026-01-21'. Value is interpreted using local time. IMPORTANT: If the due string is in a language other than English (e.g., 'esta semana' in Portuguese, 'ma\u00f1ana' in Spanish, 'demain' in French), you MUST also set the due_lang field with the appropriate 2-letter language code (e.g., 'pt' for Portuguese, 'es' for Spanish, 'fr' for French, 'de' for German), otherwise the API will reject it with 'Invalid date format'. Do NOT include duration phrases like 'for X minutes' or 'for X days' in this field - use the separate duration and duration_unit fields instead. If duration is included, it will be automatically extracted and applied to the duration fields. Only one due_* field can be used at a time (except due_lang)."
          },
          "labels_text": {
            "type": "string",
            "minLength": 1,
            "title": "Labels text",
            "description": "The labels joined with commas, with (new) after each name not found by list_labels (e.g. Food, Shopping (new)). If a new name is close to an existing label, such as a plural or a typo, say so: reads (new, you have read). For confirmation display only. Required whenever labels is set."
          },
          "project_name": {
            "type": "string",
            "minLength": 1,
            "title": "Project name",
            "description": "Project name from the lookup, for confirmation display only. Required whenever project_id is set. Never invent a name or substitute it for project_id."
          },
          "section_name": {
            "type": "string",
            "minLength": 1,
            "title": "Section name",
            "description": "Section name from the lookup, for confirmation display only. Required whenever section_id is set. Never invent a name or substitute it for section_id."
          },
          "parent_name": {
            "type": "string",
            "minLength": 1,
            "title": "Parent task name",
            "description": "Parent task name from the lookup, for confirmation display only. Required whenever parent_id is set. Never invent a name or substitute it for parent_id."
          },
          "project_id": {
            "type": "string",
            "title": "Project Id",
            "examples": [
              "2203306141"
            ],
            "description": "Project ID where the task will be created. Use IDs from TODOIST_GET_ALL_PROJECTS or TODOIST_CREATE_PROJECT. If not set, task is added to the user's Inbox. Project names are not unique; always use numeric IDs."
          },
          "section_id": {
            "type": "string",
            "title": "Section Id",
            "examples": [
              "2203306141"
            ],
            "description": "Section ID to put task into. Use IDs from TODOIST_GET_ALL_SECTIONS."
          },
          "assignee_id": {
            "type": "string",
            "title": "Assignee Id",
            "examples": [
              "53792166"
            ],
            "description": "The responsible user ID for shared tasks (numeric format)."
          },
          "description": {
            "type": "string",
            "title": "Description",
            "examples": [
              "Need to get 2 gallons of milk from the store",
              "Remember to bring the report"
            ],
            "description": "Additional notes or details about the task. Can contain markdown-formatted text and hyperlinks. IMPORTANT: Do NOT include due dates, times, or scheduling information here - use the due_string field for natural language dates (e.g., 'tomorrow at 2pm') or due_date/due_datetime for specific dates."
          },
          "due_datetime": {
            "type": "string",
            "title": "Due Datetime",
            "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z$",
            "examples": [
              "2023-12-25T12:00:00Z"
            ],
            "description": "Specific date and time in RFC3339 format in UTC. Use this for exact date and time. Only one due_* field can be used at a time (except due_lang). Cannot express recurrence; one-off tasks only. Use due_string for recurring schedules."
          },
          "duration_unit": {
            "enum": [
              "minute",
              "day"
            ],
            "type": "string",
            "title": "DurationUnit",
            "examples": [
              "minute",
              "day"
            ],
            "description": "Units for task duration in Todoist."
          }
        },
        "description": "Request model for creating a task."
      }
    },
    {
      "name": "update_task",
      "title": "Update task",
      "slug": "TODOIST_UPDATE_TASK",
      "description": "Update an existing Todoist task. Find the exact task with get_active_tasks first. For the editable New name field, pass the requested name or prefill it with the current task name. Include other fields only for requested changes. For a specific due date without a time, use due_date in the format Nov 13, 2026. When changing labels, check list_labels first and use the stored spelling; pass labels, the same names one per line in replace_labels, and the current task labels as current_labels. Names that don't exist yet are created when the user confirms. For a follow-up before approval, revise the pending update, preserve the selected task and other pending edits, and show the confirmation again.",
      "readOnly": false,
      "inputSchema": {
        "type": "object",
        "title": "UpdateTaskRequest",
        "required": [
          "task_id",
          "target_name"
        ],
        "properties": {
          "labels": {
            "anyOf": [{ "type": "array", "items": { "type": "string" } }, { "type": "string" }],
            "title": "Labels",
            "examples": [["Food", "Shopping"]],
            "description": "Full list of label names to assign. Always send the same names in replace_labels too, which is what the card shows. For an add or remove request, start with the current task labels and change only the requested names. Write each label as the user said it: if it matches a list_labels name ignoring case, use that stored spelling; otherwise keep the user's word exactly. Never pluralize, singularize, fix spelling, or swap in a similar existing label. Names that don't exist yet are created as personal labels when the user confirms. Omit this field to keep existing labels. To remove every label, use clear_labels instead."
          },
          "replace_labels": { "type": "string", "description": "The same label names as labels, as text with one label per line (e.g. Food\nShopping). Required whenever labels is set; the card shows and edits this field." },
          "clear_labels": { "type": "boolean", "description": "Set to true only when explicitly asked to remove every label from the task. Omit labels when using this option." },
          "current_labels": { "anyOf": [{ "type": "string" }, { "type": "array", "items": { "type": "string" } }], "description": "Current task labels from the lookup as text joined with commas (e.g. Food, Shopping), for display only when changing labels." },
          "content": {
            "type": "string",
            "title": "Content",
            "examples": [
              "Buy groceries and snacks"
            ],
            "description": "Name shown in the editable New name field. Use the current task name unless the user requests a rename."
          },
          "task_id": {
            "type": "string",
            "title": "Task Id",
            "examples": [
              "2995104339"
            ],
            "description": "The ID of the task to update."
          },
          "due_date": {
            "type": "string",
            "title": "Due Date",
            "examples": ["Nov 13, 2026"],
            "description": "Date without a time. Use the English short month, day, and four-digit year (e.g. Nov 13, 2026) for a readable confirmation. YYYY-MM-DD is also accepted."
          },
          "due_lang": {
            "type": "string",
            "title": "Due Lang",
            "pattern": "^[a-z]{2}$",
            "examples": [
              "en",
              "fr",
              "de"
            ],
            "description": "Language code for parsing `due_string`, e.g., 'en'."
          },
          "duration": {
            "anyOf": [{ "type": "integer", "minimum": 1 }, { "type": "string" }],
            "title": "Duration",
            "examples": [
              15,
              30,
              60
            ],
            "description": "Positive integer for task duration amount (how long the task takes). Must be used together with duration_unit. This is separate from due date - use due_string/due_date/due_datetime for when the task is due."
          },
          "priority": {
            "anyOf": [{ "type": "integer", "minimum": 1, "maximum": 4 }, { "type": "string", "enum": ["1", "2", "3", "4"] }],
            "title": "Priority",
            "examples": [
              1,
              2,
              3,
              4
            ],
            "description": "Task priority from 1 (normal) to 4 (urgent)."
          },
          "due_string": {
            "type": "string",
            "title": "Due String",
            "examples": [
              "tomorrow at 17:00",
              "next Monday",
              "Jan 15 at 3pm"
            ],
            "description": "Human-readable due date string for natural language date parsing. Examples: 'tomorrow', 'next Monday', 'Jan 15 at 3pm', 'in 2 days'. Duration syntax like 'for X minutes' is automatically extracted and converted to the duration/duration_unit fields. Provide exactly one of due_string, due_date, or due_datetime per call \u2014 supplying multiple may cause silent failures. To clear an existing due date, pass 'no date'."
          },
          "assignee_id": {
            "type": "string",
            "title": "Assignee Id",
            "examples": [
              "1234567"
            ],
            "description": "User ID to assign the task to."
          },
          "description": {
            "type": "string",
            "title": "Description",
            "examples": [
              "Include fruits and vegetables"
            ],
            "description": "New description for the task. Provide nonblank text or use clear_description to remove the description."
          },
          "clear_description": { "type": "boolean", "description": "Set to true only when explicitly asked to remove the task description. Omit description when using this option." },
          "due_datetime": {
            "type": "string",
            "title": "Due Datetime",
            "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z$",
            "examples": [
              "2023-12-31T17:00:00Z"
            ],
            "description": "Due date and time in RFC3339 format."
          },
          "deadline_date": {
            "type": "string",
            "title": "Deadline Date",
            "pattern": "^\\d{4}-\\d{2}-\\d{2}$",
            "examples": [
              "2026-03-15"
            ],
            "description": "Deadline date in YYYY-MM-DD format (premium feature)."
          },
          "duration_unit": {
            "enum": [
              "minute",
              "day"
            ],
            "type": "string",
            "title": "DurationUnit",
            "examples": [
              "minute",
              "day"
            ],
            "description": "Units for task duration in Todoist."
          },
          "target_name": {
            "type": "string",
            "minLength": 1,
            "title": "Selected target",
            "description": "Human-readable name/title from the lookup, for confirmation display only. Never invent a name or substitute it for the required ID."
          }
        },
        "description": "Request model for updating an existing task in Todoist."
      }
    },
    {
      "name": "close_task",
      "title": "Complete task",
      "slug": "TODOIST_CLOSE_TASK_V1",
      "description": "Complete a Todoist task. Use when asked to finish or check off a task. Find its ID with get_active_tasks. Recurring tasks advance to their next occurrence instead of permanently completing.",
      "readOnly": false,
      "inputSchema": {
        "type": "object",
        "title": "CloseTaskV1Request",
        "required": [
          "task_id",
          "target_name"
        ],
        "properties": {
          "task_id": {
            "type": "string",
            "title": "Task Id",
            "examples": [
              "6Xvwww8jQhrQjFPW",
              "2995104339"
            ],
            "description": "String ID of the task to close. Regular tasks are marked complete and moved to history along with their subtasks. Tasks with recurring due dates are scheduled to their next occurrence."
          },
          "target_name": {
            "type": "string",
            "minLength": 1,
            "title": "Selected target",
            "description": "Human-readable name/title from the lookup, for confirmation display only. Never invent a name or substitute it for the required ID."
          }
        },
        "description": "Request model for closing a task."
      }
    },
    {
      "name": "get_active_tasks",
      "title": "Get active tasks",
      "slug": "TODOIST_GET_ALL_TASKS",
      "description": "Read incomplete Todoist tasks. Use for a task list, tasks due today, overdue tasks, or finding IDs before updating or completing a task. Use valid Todoist filter syntax and follow next_cursor for more results. Does not retrieve completed tasks.",
      "readOnly": true,
      "inputSchema": {
        "type": "object",
        "title": "GetAllTasksRequest",
        "properties": {
          "ids": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "title": "Ids",
            "examples": [
              [
                "6Xvwww9XFpHQc2qW",
                "6Xvwww8jQhrQjFPW"
              ]
            ],
            "description": "List of task IDs to retrieve (alphanumeric string IDs)."
          },
          "lang": {
            "type": "string",
            "title": "Lang",
            "examples": [
              "en",
              "es"
            ],
            "description": "Language code for parsing date/times in queries."
          },
          "limit": {
            "type": "integer",
            "title": "Limit",
            "minimum": 1,
            "examples": [
              50,
              100
            ],
            "description": "The number of tasks to return per page. Default is 50."
          },
          "cursor": {
            "type": "string",
            "title": "Cursor",
            "description": "Cursor for pagination. Provide the next_cursor value from previous response to get next page."
          },
          "filter": {
            "type": "string",
            "title": "Filter",
            "examples": [
              "today | overdue",
              "7 days",
              "-7 days",
              "created after: -14 days",
              "p1 & !#Work",
              "#Personal",
              "search: meeting",
              "search: yoga | search: gym",
              "due after: 2024-01-01",
              "no due date"
            ],
            "description": "Filter tasks using Todoist filter syntax. This endpoint only returns INCOMPLETE tasks. Terms must be valid keywords or reference existing entities; arbitrary text causes 400 errors. Supported filters: predefined keywords ('today', 'overdue', 'no due date', etc.), priority ('p1'-'p4'), projects ('#Name'), labels ('@Name'), relative dates ('7 days', '-7 days'), date filters ('due before: YYYY-MM-DD'), created/deadline ('created after: -14 days'), search ('search: keyword'). Operators: '&' (AND), '|' (OR), '!' (NOT). DO NOT USE: 'completed', '!completed', 'completed after' - these cause 400 errors on this endpoint (use TODOIST_GET_COMPLETED_TASKS_BY_COMPLETION_DATE instead)."
          }
        }
      }
    },
    {
      "name": "create_project",
      "title": "Create project",
      "slug": "TODOIST_CREATE_PROJECT2",
      "description": "Create a Todoist project or subproject. Resolve the parent ID with list_projects, pass its name as parent_name, and clarify duplicate names. For a follow-up before approval, revise the pending project, preserve its other fields, and show the confirmation again.",
      "readOnly": false,
      "inputSchema": {
        "type": "object",
        "title": "TodoistCreateProject2Request",
        "required": [
          "name"
        ],
        "properties": {
          "name": {
            "type": "string",
            "title": "Name",
            "examples": [
              "Work Tasks",
              "Personal Goals"
            ],
            "description": "The project name. This is the only required field."
          },
          "color": {
            "type": "string",
            "enum": [
              "", "berry_red", "red", "orange", "yellow",
              "olive_green", "lime_green", "green", "mint_green", "teal",
              "sky_blue", "light_blue", "blue", "grape", "violet",
              "lavender", "magenta", "salmon", "charcoal", "grey",
              "taupe"
            ],
            "description": "Todoist color name. Leave blank or omit to use the default, charcoal."
          },
          "parent_name": {
            "type": "string",
            "minLength": 1,
            "title": "Parent project name",
            "description": "Parent project name from list_projects, for confirmation display only. Required whenever parent_id is set. Never invent a name or substitute it for parent_id."
          },
          "parent_id": {
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "integer"
              }
            ],
            "title": "Parent Id",
            "examples": [
              "2203306141",
              2203306141
            ],
            "description": "Parent project ID. If provided, creates this project as a sub-project. Can be either a string or integer ID."
          },
          "view_style": {
            "type": "string",
            "title": "View Style",
            "examples": [
              "list",
              "board"
            ],
            "description": "View style of the project. Can be 'list' or 'board'.",
            "enum": [
              "list",
              "board"
            ]
          },
          "description": {
            "type": "string",
            "title": "Description",
            "examples": [
              "Project for tracking work-related tasks"
            ],
            "description": "Description of the project. Optional field."
          },
          "is_favorite": {
            "anyOf": [{ "type": "boolean" }, { "type": "string", "enum": ["true", "false"] }],
            "title": "Is Favorite",
            "examples": [
              true,
              false
            ],
            "description": "Whether the project is a favorite for the user. Default is false."
          },
          "workspace_id": {
            "type": "integer",
            "title": "Workspace Id",
            "examples": [
              123456
            ],
            "description": "Workspace ID. If provided, creates a workspace project instead of a personal project."
          }
        }
      }
    },
    {
      "name": "delete_project",
      "title": "Delete project",
      "slug": "TODOIST_DELETE_PROJECT2",
      "description": "Delete a Todoist project and its contents. Use only when explicitly asked to delete a project. First resolve its exact ID and name using list_projects. Clarify ambiguous names before proposing deletion.",
      "readOnly": false,
      "inputSchema": {
        "type": "object",
        "title": "TodoistDeleteProject2Request",
        "required": [
          "project_id",
          "target_name"
        ],
        "properties": {
          "project_id": {
            "type": "string",
            "title": "Project Id",
            "examples": [
              "2203306141",
              "6fq4qcJ8x47WJh6g"
            ],
            "description": "The ID of the project to delete. Can be numeric or alphanumeric format."
          },
          "target_name": {
            "type": "string",
            "minLength": 1,
            "title": "Selected target",
            "description": "Human-readable name/title from the lookup, for confirmation display only. Never invent a name or substitute it for the required ID."
          }
        },
        "description": "Request model for deleting a project using API v1."
      }
    },
    {
      "name": "create_section",
      "title": "Create section",
      "slug": "TODOIST_CREATE_SECTION_V1",
      "description": "Create a section inside an existing Todoist project. Use when asked to add a section. Resolve the project ID with list_projects and pass its name as project_name before proposing the action.",
      "readOnly": false,
      "inputSchema": {
        "type": "object",
        "title": "CreateSectionV1Request",
        "required": [
          "name",
          "project_id",
          "project_name"
        ],
        "properties": {
          "name": {
            "type": "string",
            "title": "Name",
            "examples": [
              "Backlog",
              "In Progress",
              "Done"
            ],
            "description": "Name of the new section. This will be the section heading in the project."
          },
          "order": {
            "type": "integer",
            "title": "Order",
            "examples": [
              1,
              2,
              5
            ],
            "description": "Position of the new section in the project. Lower values appear first. If not specified, the section will be added to the end."
          },
          "project_name": {
            "type": "string",
            "minLength": 1,
            "title": "Project name",
            "description": "Project name from list_projects, for confirmation display only. Never invent a name or substitute it for project_id."
          },
          "project_id": {
            "type": "string",
            "title": "Project Id",
            "examples": [
              "6XvwwRvRfmCjM5PW",
              "6fm7p873Gr4m66Gw"
            ],
            "description": "ID of the project to add the section to. Must be a new-format alphanumeric string ID. Legacy numeric project IDs are not supported by the v1 API."
          }
        },
        "description": "Request model for creating a new section using API v1."
      }
    },
    {
      "name": "delete_section",
      "title": "Delete section",
      "slug": "TODOIST_DELETE_SECTION2",
      "description": "Delete a Todoist section and its tasks. Use only when explicitly asked to delete a section. Resolve its exact ID using list_sections within the selected project; clarify ambiguity.",
      "readOnly": false,
      "inputSchema": {
        "type": "object",
        "title": "DeleteSection2Request",
        "required": [
          "section_id",
          "target_name"
        ],
        "properties": {
          "section_id": {
            "type": "string",
            "title": "Section Id",
            "examples": [
              "6fvWm9G4XJvWRcfF",
              "82181370"
            ],
            "description": "ID of the section to delete. This will delete the section and all tasks within it."
          },
          "target_name": {
            "type": "string",
            "minLength": 1,
            "title": "Selected target",
            "description": "Human-readable name/title from the lookup, for confirmation display only. Never invent a name or substitute it for the required ID."
          }
        },
        "description": "Request model for deleting a section."
      }
    },
    {
      "name": "get_productivity_stats",
      "title": "Get productivity stats",
      "slug": "TODOIST_GET_PRODUCTIVITY_STATS",
      "description": "Read Todoist productivity statistics. Use for karma, completion totals, daily or weekly completion history, and productivity questions. Report only values returned by Todoist.",
      "readOnly": true,
      "inputSchema": {
        "type": "object",
        "title": "GetProductivityStatsRequest",
        "properties": {},
        "description": "Request model for retrieving productivity statistics. No parameters required."
      }
    },
    {
      "name": "list_projects",
      "title": "List Todoist projects",
      "slug": "TODOIST_GET_ALL_PROJECTS",
      "description": "Read Todoist projects. Use when asked to show projects or to resolve project names into IDs before an approved action. Names may repeat: clarify ambiguous matches. Follow next_cursor for more results.",
      "readOnly": true,
      "inputSchema": {
        "type": "object",
        "title": "GetAllProjectsRequest",
        "properties": {
          "limit": {
            "type": "integer",
            "title": "Limit",
            "minimum": 1,
            "description": "The number of projects to return per page. Defaults to server default if not provided."
          },
          "cursor": {
            "type": "string",
            "title": "Cursor",
            "description": "Pagination cursor from a previous response. Use the next_cursor value to fetch the next page of results."
          }
        }
      }
    },
    {
      "name": "list_sections",
      "title": "List Todoist sections",
      "slug": "TODOIST_LIST_SECTIONS",
      "description": "Read Todoist sections, optionally restricted to a project ID. Use when asked for sections or to find the exact section ID before an approved action. Follow next_cursor for more results.",
      "readOnly": true,
      "inputSchema": {
        "type": "object",
        "title": "ListSectionsRequest",
        "properties": {
          "limit": {
            "type": "integer",
            "title": "Limit",
            "minimum": 1,
            "examples": [
              50,
              100
            ],
            "description": "The number of objects to return in a page. Default is 50."
          },
          "cursor": {
            "type": "string",
            "title": "Cursor",
            "examples": [
              "eyJwYWdlIjogMn0"
            ],
            "description": "Pagination cursor for fetching the next page of results. Use the next_cursor value from a previous response."
          },
          "project_id": {
            "type": "string",
            "title": "Project Id",
            "examples": [
              "2203306141"
            ],
            "description": "String ID of the project to get sections from. If omitted or null, get sections from all projects."
          }
        },
        "description": "Request model for listing sections with pagination support."
      }
    },
    {
      "name": "list_labels",
      "title": "List Todoist labels",
      "readOnly": true,
      "slug": "TODOIST_LIST_LABELS",
      "description": "Read Todoist labels and resolve label names into IDs. Returns personal labels (with IDs) and, on the first page, shared_labels (names only, no ID). Use before adding labels to a task or before an update or deletion. Clarify duplicate names and follow next_cursor for more personal labels. Use create_label, update_label, or delete_label for changes.",
      "inputSchema": {
        "type": "object",
        "properties": {
          "limit": {
            "type": "integer",
            "title": "Limit",
            "default": 50,
            "minimum": 1,
            "examples": [
              50,
              100
            ],
            "description": "The number of objects to return in a page. Default is 50."
          },
          "cursor": {
            "type": "string",
            "title": "Cursor",
            "examples": [
              "eyJpZCI6ICI3MTg0MzI5OCIsICJvcmRlciI6IDB9"
            ],
            "description": "Cursor for pagination. Use the next_cursor value from the previous response to get the next page of results."
          }
        }
      }
    },
    {
      "name": "create_label",
      "title": "Create label",
      "readOnly": false,
      "slug": "TODOIST_CREATE_LABEL_V1",
      "description": "Create a personal Todoist label. For a follow-up before approval, revise the pending label, preserve its other fields, and show the confirmation again.",
      "inputSchema": {
        "type": "object",
        "required": ["name"],
        "properties": {
          "name": { "type": "string", "minLength": 1, "maxLength": 128, "description": "Name of the new label." },
          "color": {
            "type": "string",
            "enum": [
              "", "berry_red", "red", "orange", "yellow",
              "olive_green", "lime_green", "green", "mint_green", "teal",
              "sky_blue", "light_blue", "blue", "grape", "violet",
              "lavender", "magenta", "salmon", "charcoal", "grey",
              "taupe"
            ],
            "description": "Todoist color name. Leave blank or omit to use the default, charcoal."
          },
          "is_favorite": { "anyOf": [{ "type": "boolean" }, { "type": "string", "enum": ["true", "false"] }], "description": "Whether to mark the label as a favorite. Defaults to false if omitted." }
        }
      }
    },
    {
      "name": "update_label",
      "title": "Update label",
      "readOnly": false,
      "slug": "TODOIST_UPDATE_LABEL_V1_SECOND",
      "description": "Update a personal Todoist label. Shared labels have no ID and can't be changed here; say so plainly if asked. Look up the exact label with list_labels and clarify ambiguous names. Prefill name, color, and is_favorite from the matched label, applying any changes the user requested. Pass is_favorite as the string true or false for the dropdown. For follow-ups before approval, preserve the other values on the pending card.",
      "inputSchema": {
        "type": "object",
        "required": ["label_id", "target_name", "name", "color", "is_favorite"],
        "properties": {
          "label_id": { "type": "string", "description": "ID of the label to update." },
          "target_name": { "type": "string", "minLength": 1, "description": "Existing label name from list_labels, for confirmation display only. Never substitute it for label_id." },
          "name": { "type": "string", "minLength": 1, "maxLength": 128, "description": "Name to save. Use the current name unless the user requests a rename." },
          "color": {
            "type": "string",
            "enum": [
              "berry_red", "red", "orange", "yellow",
              "olive_green", "lime_green", "green", "mint_green", "teal",
              "sky_blue", "light_blue", "blue", "grape", "violet",
              "lavender", "magenta", "salmon", "charcoal", "grey",
              "taupe"
            ],
            "description": "Color to save. Use the current color from list_labels unless the user requests a different one."
          },
          "is_favorite": { "anyOf": [{ "type": "boolean" }, { "type": "string", "enum": ["true", "false"] }], "description": "Favorite status to save. Use the current status unless the user requests a change." }
        }
      }
    },
    {
      "name": "delete_label",
      "title": "Delete label",
      "slug": "TODOIST_DELETE_LABEL_V1",
      "description": "Delete a personal Todoist label and remove it from every task that uses it. Shared labels have no ID and can't be deleted here; say so plainly if asked. Use only when explicitly asked to delete a label. Resolve its exact ID and name with list_labels, clarify ambiguous names, and require confirmation. Tasks themselves are not deleted.",
      "readOnly": false,
      "inputSchema": {
        "type": "object",
        "title": "DeleteLabelV1Request",
        "required": [
          "label_id",
          "target_name"
        ],
        "properties": {
          "label_id": {
            "type": "string",
            "title": "Label Id",
            "examples": [
              "2182932094"
            ],
            "description": "The ID of the personal label to delete. All instances of the label will be removed from tasks."
          },
          "target_name": {
            "type": "string",
            "minLength": 1,
            "title": "Selected label",
            "description": "Human-readable label name from list_labels, for confirmation display only. Never substitute it for label_id."
          }
        },
        "description": "Request model for deleting a personal label."
      }
    }
  ]
};
// END TOOL CATALOG
const stateFile = new URL("./.composio-auth.json", import.meta.url);
type State = { userId: string; accountId?: string; pending?: { id: string; url: string }; needsReauthorization?: boolean };
let client: Composio | undefined;
let connecting: Promise<any> | undefined;
let disconnecting: Promise<any> | undefined;

function api() {
  const apiKey = process.env.COMPOSIO_API_KEY?.trim();
  if (!apiKey) throw new Error("Add your Composio API key in Todoist settings first.");
  // SDK upgrade notices go to stdout, which must contain only MCP messages.
  return client ??= new Composio({ apiKey, baseURL: "https://backend.composio.dev", allowTracking: false, disableVersionCheck: true });
}

async function save(state: State) {
  const temporary = new URL(`./.composio-auth.${randomUUID()}.tmp`, import.meta.url);
  await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(temporary, stateFile);
}

async function load(): Promise<State> {
  try {
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    if (typeof state.userId !== "string" || !state.userId.startsWith("voiceos-")) {
      throw new Error("Invalid local Todoist identity. Reset the local connection state before connecting.");
    }
    return state;
  } catch (error: any) {
    if (error.code !== "ENOENT") throw error;
    const state = { userId: `voiceos-${randomUUID()}` };
    await save(state);
    return state;
  }
}

function result(data: object, title: string, message: string) {
  return { content: [{ type: "text" as const, text: JSON.stringify({
    ...data,
    _voiceos_glance: { blocks: [
      { type: "header", title: "Todoist", trailing: title },
      { type: "keyValue", pairs: [["Status", message]] },
    ] },
  }) }] };
}

class TodoistError extends Error {
  constructor(public code: string, message: string, public reconnectRequired = false) { super(message); }
}

function isTimeout(error: unknown): boolean {
  // Composio wraps transport failures; preserve timeout guidance through causes.
  const seen = new Set<unknown>();
  while (error && typeof error === "object" && !seen.has(error) && seen.size < 8) {
    seen.add(error);
    const current = error as { name?: string; message?: string; cause?: unknown };
    if (current.name === "AbortError" || current.name === "TimeoutError"
      || /timed?\s*out|aborted/i.test(current.message ?? "")) return true;
    error = current.cause;
  }
  return false;
}

function failure(error: unknown) {
  let message = error instanceof Error ? error.message : "Composio request failed.";
  const key = process.env.COMPOSIO_API_KEY?.trim();
  if (key) message = message.split(key).join("[redacted]");
  message = message.replace(/https?:\/\/[^\s"<>]+/g, "[link redacted]").slice(0, 500);
  const code = error instanceof TodoistError ? error.code : "REQUEST_FAILED";
  const reconnectRequired = error instanceof TodoistError && error.reconnectRequired;
  return { ...result({ error: message, code, reconnectRequired }, "Error", message), isError: true };
}

async function progress(extra: any, message: string, done = false) {
  const token = extra?._meta?.progressToken;
  if (token === undefined) return; // VoiceOS still displays its normal tool loading state.
  try {
    await extra.sendNotification({ method: "notifications/progress", params: {
      progressToken: token, progress: done ? 100 : 0, total: 100, message,
    } });
  } catch { /* A progress display failure must never change an operation's outcome. */ }
}

async function notifyAuthorizationStatus(message: string) {
  try {
    await server.server.request({
      method: "voiceos/reminders/trigger", params: { message: message.slice(0, 1900), speak: false },
    } as any, z.object({ notificationId: z.string() }), { timeout: 4000 });
  } catch {
    console.error("VoiceOS could not queue the Todoist authorization notification.");
  }
}

async function withFeedback(title: string, extra: any, run: () => Promise<any>) {
  await progress(extra, `${title}…`);
  let output: any;
  try { output = await run(); } catch (error) { output = failure(error); }
  await progress(extra, `${title}: ${output.isError ? "failed" : "finished"}`, true);
  return output;
}

let activeConnectWatcher: AbortController | undefined;

function stopBackgroundConnectWatcher() {
  if (activeConnectWatcher) {
    activeConnectWatcher.abort();
    activeConnectWatcher = undefined;
  }
}

function shouldWatchBackgroundConnect(): boolean {
  if (!process.env.TODOIST_TEST_SCENARIO) return true;
  try {
    const scenario = JSON.parse(readFileSync(process.env.TODOIST_TEST_SCENARIO, "utf8"));
    return Boolean(scenario.watchBackgroundConnect);
  } catch {
    return false;
  }
}

function getPollIntervalMs(): number {
  if (!process.env.TODOIST_TEST_SCENARIO) return 2000;
  try {
    const scenario = JSON.parse(readFileSync(process.env.TODOIST_TEST_SCENARIO, "utf8"));
    return scenario.pollIntervalMs ?? 50;
  } catch {
    return 50;
  }
}

function startBackgroundConnectWatcher(connectionId: string) {
  if (!shouldWatchBackgroundConnect()) return;
  stopBackgroundConnectWatcher();
  const controller = new AbortController();
  activeConnectWatcher = controller;
  const pollIntervalMs = getPollIntervalMs();

  (async () => {
    const startTime = Date.now();
    // Poll for up to 180 seconds (3 minutes)
    while (!controller.signal.aborted && Date.now() - startTime < 180000) {
      await delay(pollIntervalMs);
      if (controller.signal.aborted) break;
      try {
        const account = await api().connectedAccounts.get(connectionId, {
          signal: AbortSignal.timeout(5000),
        });
        if (account?.status === "ACTIVE" && !account.isDisabled) {
          const state = await load();
          if (state.pending?.id === connectionId) {
            state.accountId = connectionId;
            delete state.pending;
            delete state.needsReauthorization;
            await save(state);
            await notifyAuthorizationStatus("Todoist — Connected successfully. Your account is ready to use.");
          }
          break;
        }
        if (["FAILED", "EXPIRED", "REVOKED"].includes(account?.status)) {
          await notifyAuthorizationStatus(`Todoist — Authorization ${account.status.toLowerCase()}. Say "connect me to Todoist" to try again.`);
          break;
        }
      } catch {
        // Continue polling until timeout or aborted
      }
    }
  })().catch(() => {});
}

function pendingAccountCard(message: string) {
  const initialMessage = JSON.stringify(message).replace(/</g, "\\u003c");
  const html = `<!doctype html><html><meta charset="utf-8">
  <style>
    :root{color-scheme:dark;--ink:#fff;--muted:#bbb}
    :root[data-theme=light]{color-scheme:light;--ink:#161616;--muted:#515151}
    *{box-sizing:border-box}
    body{margin:0;padding:14px;color:var(--ink);font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    header{display:flex;justify-content:space-between;gap:12px;font-weight:600}
    p{margin:8px 0;color:var(--muted)}
  </style>
  <header><span>Todoist</span><span id="status">Authorization pending</span></header>
  <p id="message" role="status" aria-live="polite"></p>
  <script>(() => {
    const status = document.getElementById("status");
    const message = document.getElementById("message");
    const deadline = Date.now() + 180000;
    let canInvoke = false;
    let requestId;
    let timer;
    let finished = false;
    message.textContent = ${initialMessage};

    function checkStatus() {
      clearTimeout(timer);
      if (!canInvoke || finished || document.hidden || requestId) return;
      if (Date.now() >= deadline) {
        message.textContent = "Ask VoiceOS to check your Todoist connection.";
        return;
      }
      requestId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("_");
      parent.postMessage({ type: "voiceos:invokeTool", name: "connection_status", args: {}, requestId }, "*");
    }

    document.addEventListener("visibilitychange", checkStatus);

    addEventListener("message", ({ source, data }) => {
      if (source !== parent || !data) return;
      if (data.type === "voiceos:init") {
        canInvoke = !!data.capabilities?.invokeTool;
        document.documentElement.dataset.theme = data.theme?.mode ?? "dark";
        if (canInvoke) checkStatus();
        else if (!finished) message.textContent = "After approving in your browser, ask VoiceOS to check your Todoist connection.";
        return;
      }
      if (!requestId || data.type !== "voiceos:toolResult" || data.requestId !== requestId ||
          !["completed", "failed", "cancelled", "unknown"].includes(data.status)) return;
      requestId = undefined;
      const block = data.result?.content?.find(item => item.type === "text");
      let result;
      try { if (block) result = JSON.parse(block.text); } catch {}
      if (typeof result?.connected === "boolean" && typeof result.status === "string") {
        finished = !["INITIATED", "INITIALIZING", "PENDING"].includes(result.status);
        if (finished) {
          status.textContent = result.status;
          message.textContent = result.message;
        }
      }
      if (!finished) timer = setTimeout(checkStatus, 5000);
    });

    new ResizeObserver(() => {
      if (!document.hidden && document.documentElement.offsetWidth) {
        parent.postMessage({ type: "voiceos:resize", height: Math.ceil(document.documentElement.getBoundingClientRect().height) }, "*");
      }
    }).observe(document.documentElement);
  })()</script></html>`;
  return { type: "widget", html, height: 100, label: "Todoist connection status" };
}

function accountResult(connected: boolean, status: string, message: string, extraData: object = {}) {
  const data = { connected, status, message, ...extraData };
  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify({
        ...data,
        _voiceos_glance: {
          blocks: status === "Authorization pending" ? [pendingAccountCard(message)] : [
            { type: "header", title: "Todoist", trailing: connected ? "Connected" : status },
            { type: "keyValue", pairs: [["Status", message]] },
          ],
        },
      }),
    }],
  };
}

async function savedAccount(state: State) {
  const id = state.pending?.id ?? state.accountId;
  if (!id) return undefined;
  let account;
  try { account = await api().connectedAccounts.get(id, { signal: AbortSignal.timeout(8000) }); }
  catch (error: any) {
    if (error.status === 404 || error.cause?.status === 404) return undefined;
    if (error.status === 401 || error.cause?.status === 401) throw new TodoistError("API_KEY_REJECTED", "Composio rejected the saved API key. Update it in Todoist settings; reconnecting Todoist alone will not fix the key.");
    throw error;
  }
  if (account.toolkit.slug !== "todoist") throw new Error("Saved connection is not a Todoist connection.");
  return account;
}

async function activeAccount(state: State) {
  const account = await savedAccount(state);
  if (account?.status === "ACTIVE" && !account.isDisabled) {
    if (state.pending?.id && state.pending.id === account.id) {
      stopBackgroundConnectWatcher();
      state.accountId = account.id;
      delete state.pending;
      delete state.needsReauthorization;
      await save(state);
    }
    return account;
  }
  return undefined;
}

async function requireAccount(state: State) {
  if (state.needsReauthorization) throw new TodoistError("AUTH_REJECTED", 'Todoist rejected the saved authorization. Say "connect me to Todoist" to authorize again.', true);
  const account = await savedAccount(state);
  if (!account) throw new TodoistError("NOT_CONNECTED", 'Todoist is disconnected or its saved connection was removed. Say "connect me to Todoist".', true);
  if (account.status === "EXPIRED") throw new TodoistError("AUTH_EXPIRED", 'Your Todoist authorization expired. Say "connect me to Todoist" to authorize again.', true);
  if (account.status === "REVOKED") throw new TodoistError("AUTH_REVOKED", 'Your Todoist authorization was revoked. Say "connect me to Todoist" to authorize again.', true);
  if (account.isDisabled) throw new TodoistError("AUTH_DISABLED", 'Your Todoist connection is disabled. Say "connect me to Todoist" to link it again.', true);
  if (["INITIATED", "INITIALIZING", "PENDING"].includes(account.status)) throw new TodoistError("AUTH_PENDING", 'Todoist authorization is waiting for approval in your browser. Finish it, then refresh your connection status.');
  if (account.status !== "ACTIVE") throw new TodoistError("AUTH_INACTIVE", `Todoist authorization is ${account.status.toLowerCase()}. Say "connect me to Todoist" to authorize again.`, true);
  return account;
}

async function connect() {
  // Connect is a short browser handoff, not a task that waits for user consent.
  // Bound the whole handoff so it finishes before VoiceOS's MCP request timeout.
  const signal = AbortSignal.timeout(12000);
  const state = await load();
  const existing = await activeAccount(state);
  if (existing && (!state.needsReauthorization || state.pending?.id === existing.id)) {
    stopBackgroundConnectWatcher();
    state.accountId = existing.id;
    delete state.pending;
    delete state.needsReauthorization;
    await save(state);
    return accountResult(true, "Connected", "Todoist authorization verified. Your saved connection is ready to use.");
  }
  // If not active, create a fresh authorization session with a valid redirect link.
  // Reopening a previously launched link fails because Composio link sessions expire once visited.
  delete state.pending;
  const session = await api().sessions.create(state.userId, {
    toolkits: ["todoist"],
    tools: { todoist: { enable: catalog.tools.map((tool: any) => tool.slug) } },
  }, { signal });
  const request = await session.authorize("todoist", undefined, { signal });
  const url = request.redirectUrl;
  if (!url || new URL(url).protocol !== "https:") {
    throw new Error("Composio did not return a valid authorization link.");
  }
  state.pending = { id: request.id, url };
  await save(state);
  // Only an explicit Connect request opens the OAuth consent page.
  await new Promise<void>((resolve, reject) => {
    const onOpened = (error: Error | null) => error ? reject(error) : resolve();
    if (platform() === "win32") {
      // Pass the URL as data so query parameters aren't parsed as PowerShell code.
      execFile("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-Command",
        "Start-Process -FilePath $env:TODOIST_AUTHORIZATION_URL -ErrorAction Stop",
      ], {
        env: { ...process.env, TODOIST_AUTHORIZATION_URL: url },
        windowsHide: true,
        timeout: 8000,
        signal,
      }, onOpened);
    } else {
      execFile("/usr/bin/open", [url], { timeout: 8000, signal }, onOpened);
    }
  });
  startBackgroundConnectWatcher(request.id);
  return accountResult(
    false,
    "Authorization pending",
    "Finish authorizing Todoist in your browser. This card checks for approval while open.",
    { authorizationUrl: state.pending.url },
  );
}

server.registerTool("connect_account", {
  title: "Connect Todoist",
  description: "Connect Todoist using Composio OAuth. Use when asked to connect or authorize Todoist. Verify a saved active connection; otherwise open browser authorization and immediately return pending with its link. To check or verify connection status without opening another tab, use connection_status.",
  inputSchema: {}, annotations: { readOnlyHint: false, destructiveHint: false },
}, async (_input, extra) => withFeedback("Connect Todoist", extra, async () => {
    if (disconnecting) throw new Error("A Todoist disconnect is still running. Wait for it to finish before connecting.");
    if (!connecting) connecting = connect().finally(() => { connecting = undefined; });
    return await connecting;
}));

server.registerTool("connection_status", {
  title: "Todoist account", description: "Show Todoist connection status with an account status card. Use for account settings, connection status, or expired authorization. Does not start OAuth.",
  inputSchema: {}, annotations: { readOnlyHint: true, destructiveHint: false },
}, async (_input, extra) => withFeedback("Check connection", extra, async () => {
  const state = await load();
  const account = await savedAccount(state);
  const connected = account?.status === "ACTIVE" && !account.isDisabled && !state.needsReauthorization;
  const status = state.needsReauthorization ? "Authorization rejected" : connected ? "Connected" : account?.isDisabled ? "Disabled" : account?.status ?? "Disconnected";
  const message = connected ? "Todoist is connected and ready to use."
    : state.needsReauthorization ? "Todoist rejected your saved authorization. Connect again to authorize."
    : status === "EXPIRED" ? "Your Todoist authorization expired. Connect again to authorize."
    : status === "REVOKED" ? "Your Todoist authorization was revoked. Connect again to authorize."
    : ["INITIATED", "INITIALIZING", "PENDING"].includes(status) ? "Finish authorizing Todoist in your browser, then refresh."
    : "Todoist is disconnected. Connect to authorize in your browser.";
  return accountResult(Boolean(connected), status, message);
}));

async function disconnect() {
  stopBackgroundConnectWatcher();
  if (connecting) throw new Error("Todoist authorization is still running. Finish or wait for it before disconnecting.");
  const state = await load();
  let providerRevoked = true;
  for (const id of new Set([state.accountId, state.pending?.id].filter(Boolean) as string[])) {
    let account;
    try { account = await api().connectedAccounts.get(id, { signal: AbortSignal.timeout(8000) }); }
    catch (error: any) { if (error.status === 404 || error.cause?.status === 404) continue; throw error; }
    if (account.toolkit.slug !== "todoist") throw new Error("Refusing to disconnect a non-Todoist connection.");
    if (account.status === "REVOKED") continue;
    try {
      const revoked = await api().connectedAccounts.revoke(id, { signal: AbortSignal.timeout(12000) });
      if (revoked.connectedAccount.status !== "REVOKED") throw new Error("Composio did not confirm that Todoist access was revoked. Refresh status before retrying.");
    }
    catch (error: any) {
      // Some providers cannot revoke programmatically; disable the Composio
      // connection instead and explicitly distinguish this from provider revocation.
      const status = error.status ?? error.cause?.status;
      if (![400, 409].includes(status)) throw error;
      if (!account.isDisabled) await api().connectedAccounts.disable(id, { signal: AbortSignal.timeout(8000) });
      providerRevoked = false;
    }
  }
  delete state.accountId;
  delete state.pending;
  delete state.needsReauthorization;
  await save(state);
  return accountResult(false, "Disconnected", providerRevoked
    ? "Todoist is disconnected. No tasks or projects were deleted."
    : "Todoist is disconnected in Composio. To also remove provider consent, revoke Composio in Todoist Settings → Integrations.", { providerRevoked });
}

server.registerTool("disconnect_account", {
  title: "Disconnect Todoist", description: "Disconnect this installation's Todoist connection. Use only when explicitly asked to disconnect or unlink Todoist. Revokes authorization where supported; otherwise disables the Composio connection. Never deletes Todoist data.",
  inputSchema: {}, annotations: { readOnlyHint: false, destructiveHint: false },
}, async (_input, extra) => withFeedback("Disconnect Todoist", extra, async () => {
  if (!disconnecting) disconnecting = disconnect().finally(() => { disconnecting = undefined; });
  return await disconnecting;
}));

// Convert the inspected JSON input definitions into MCP's Zod schemas. Keep
// optional values absent so partial updates never inject unwanted defaults.
function fieldSchema(field: any): z.ZodTypeAny {
  let value: z.ZodTypeAny;
  if (field.anyOf) {
    value = z.union(field.anyOf.map(fieldSchema) as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
  } else if (field.enum) {
    value = z.enum(field.enum as [string, ...string[]]);
  } else if (field.type === "string") {
    let text = z.string();
    if (field.minLength !== undefined) text = text.min(field.minLength);
    if (field.maxLength !== undefined) text = text.max(field.maxLength);
    value = text;
  } else if (field.type === "integer" || field.type === "number") {
    let number = z.number();
    if (field.type === "integer") number = number.int();
    if (field.minimum !== undefined) number = number.min(field.minimum);
    if (field.maximum !== undefined) number = number.max(field.maximum);
    value = number;
  } else if (field.type === "boolean") value = z.boolean();
  else if (field.type === "array") value = z.array(fieldSchema(field.items));
  else throw new Error(`Unsupported input schema type: ${field.type}`);
  return field.description ? value.describe(field.description) : value;
}

function inputShape(schema: any): z.ZodRawShape {
  return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([name, field]) => {
    let validator = fieldSchema(field);
    if (!(schema.required ?? []).includes(name)) validator = validator.optional();
    return [name, validator];
  }));
}

// VoiceOS sends edited top-level confirmation fields as text.
function normalizeConfirmationEdits(name: string, args: Record<string, any>) {
  if ((name === "create_project" || name === "create_label") && args.color === "") {
    delete args.color;
  }
  if (typeof args.is_favorite === "string") args.is_favorite = args.is_favorite === "true";
  if (name !== "update_task") return;
  if (typeof args.priority === "string") args.priority = Number(args.priority);
  if (typeof args.duration === "string") {
    const duration = Number(args.duration);
    if (!/^\d+$/.test(args.duration) || !Number.isSafeInteger(duration) || duration < 1) {
      throw new Error("Enter a positive whole number for the duration.");
    }
    args.duration = duration;
  }
  if (args.clear_description === true) {
    if (args.description !== undefined) throw new Error("Choose whether to replace or remove the description.");
    args.description = "";
  } else if (typeof args.description === "string" && !args.description.trim()) {
    throw new Error("Enter a description or ask VoiceOS to remove it.");
  }
  delete args.clear_description;
  if (args.clear_labels === true) {
    if (typeof args.labels === "string" && args.labels.trim()) throw new Error("Choose whether to replace or remove the labels.");
    args.labels = [];
  }
  delete args.clear_labels;
  if (typeof args.labels !== "string") return;
  const labels = args.labels.trim();
  if (!labels) {
    delete args.labels;
  } else if (labels.startsWith("[")) {
    try {
      args.labels = z.array(z.string().min(1)).parse(JSON.parse(labels));
    } catch {
      throw new Error('Enter one label per line, a list like ["Work"], or [] to remove all labels.');
    }
  } else {
    args.labels = labels.split(/\r?\n/).map(label => label.trim()).filter(Boolean);
  }
}

function normalizeDueDate(value: string): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const readable = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(value);
  let iso = value;
  if (readable) {
    const [, month, day, year] = readable;
    const monthNumber = months.indexOf(month) + 1;
    iso = `${year}-${String(monthNumber).padStart(2, "0")}-${day.padStart(2, "0")}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const date = new Date(`${iso}T00:00:00Z`);
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso) return iso;
  }
  throw new Error("Enter a valid due date such as Nov 13, 2026.");
}

function validateArguments(name: string, args: Record<string, any>) {
  for (const key of ["content", "name", "task_id", "project_id", "section_id", "label_id"]) {
    if (typeof args[key] === "string" && !args[key].trim()) throw new Error(`${key} cannot be blank.`);
  }
  if (name === "create_task" || name === "update_task") {
    if (["due_string", "due_date", "due_datetime"].filter(key => args[key] !== undefined).length > 1) {
      throw new Error("Provide only one of due_string, due_date, or due_datetime.");
    }
    if ((args.duration !== undefined) !== (args.duration_unit !== undefined)) {
      throw new Error("Provide duration and duration_unit together.");
    }
    if (name === "create_task" && args.order === 0) throw new Error("Task order must be non-zero.");
    if (name === "update_task" && !Object.keys(args).some(key => key !== "task_id")) {
      throw new Error("Choose at least one task field to update.");
    }
  }
}

// Lookups and label creation run before the task write, so a failure here leaves the task untouched.
async function executeStep(state: any, account: any, slug: string, args: Record<string, any>) {
  let response;
  try {
    response = await api().tools.execute(slug, {
      userId: state.userId, connectedAccountId: account.id, arguments: args, version: catalog.version,
    }, { signal: AbortSignal.timeout(8000) });
  } catch (error: any) {
    if (isTimeout(error)) throw new Error("Todoist took too long to respond while checking labels. Nothing was changed; try again.");
    throw error;
  }
  if (!response.successful) {
    const detail = typeof response.error === "string" ? response.error : (response.error as any)?.message;
    throw new Error(`Todoist could not check or create labels, so nothing was changed${detail ? `: ${detail}` : "."}`);
  }
  return response.data;
}

// Personal labels are objects with a name; shared labels are bare names.
async function labelNames(state: any, account: any, slug: string, extra: Record<string, any> = {}) {
  const names: string[] = [];
  let cursor: string | undefined;
  // shortcut: stops after 10 pages (2,000 labels); raise it if anyone has more.
  for (let page = 0; page < 10; page++) {
    const { items, nextCursor } = listPage(await executeStep(state, account, slug, { limit: 200, ...extra, ...(cursor ? { cursor } : {}) }), ["labels"]);
    names.push(...items.map(item => typeof item === "string" ? item : item?.name).filter((name): name is string => typeof name === "string"));
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  return names;
}

// Decides, for each requested label, which stored name to use and which names are new.
// requested: names from the card, as typed. personal / shared: names Todoist already has.
// Returns labels (the final list to save, no duplicates) and created (names to create as personal labels).
function matchLabels(requested: string[], personal: string[], shared: string[]): { labels: string[]; created: string[] } {
  // Personal first: if a name is both personal and shared, the personal spelling wins.
  const stored = new Map<string, string>();
  for (const name of [...shared, ...personal]) stored.set(name.trim().toLowerCase(), name);
  const labels = new Map<string, string>();
  const created: string[] = [];
  for (const raw of requested) {
    const name = raw.trim();
    const key = name.toLowerCase();
    if (!name || labels.has(key)) continue;
    const match = stored.get(key);
    if (match === undefined) created.push(name);
    labels.set(key, match ?? name);
  }
  return { labels: [...labels.values()], created };
}

async function resolveLabels(state: any, account: any, requested: string[]) {
  const [personal, shared] = await Promise.all([
    labelNames(state, account, "TODOIST_LIST_LABELS"),
    labelNames(state, account, "TODOIST_LIST_SHARED_LABELS", { omit_personal: true }),
  ]);
  const result = matchLabels(requested, personal, shared);
  for (const name of result.created) await executeStep(state, account, "TODOIST_CREATE_LABEL_V1", { name });
  return result;
}

function listPage(data: any, keys: string[], depth = 0): { items: any[]; nextCursor?: string } {
  if (Array.isArray(data)) return { items: data };
  if (depth < 4 && data && typeof data === "object") {
    for (const key of ["results", ...keys, "items", "data", "response"]) {
      if (data[key] !== undefined) {
        const page = listPage(data[key], keys, depth + 1);
        return { ...page, nextCursor: data.next_cursor ?? page.nextCursor };
      }
    }
  }
  throw new Error("Unexpected list response from Composio; no empty list was assumed.");
}

function formatTaskDueDate(due: { date?: string; timezone?: string | null } | null | undefined) {
  if (typeof due?.date !== "string") return;
  // Date-only and floating values already use the intended calendar day.
  const isFixed = due.date.endsWith("Z");
  const date = new Date(isFixed ? due.date : due.date.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(date.getTime())) return;
  try {
    return date.toLocaleDateString("en-US", {
      timeZone: isFixed ? due.timezone ?? "UTC" : "UTC",
      weekday: "short", month: "short", day: "numeric", year: "numeric",
    });
  } catch {
    // An unsupported timezone should only suppress this row's subtitle.
    return undefined;
  }
}

function operationResult(tool: any, args: Record<string, any>, data: any, extras: { created_labels?: string[]; shared_labels?: string[] } = {}) {
  const listKeys: Record<string, string> = {
    list_projects: "projects", list_sections: "sections", get_active_tasks: "tasks", list_labels: "labels",
  };
  const entity = listKeys[tool.name];
  const payload: Record<string, any> = { success: true, operation: tool.name, data };
  const blocks: any[] = [{ type: "header", title: tool.title }];
  if (entity) {
    const page = listPage(data, [entity]);
    payload[entity] = page.items;
    if (page.nextCursor) payload.next_cursor = page.nextCursor;
    const shared = extras.shared_labels ?? [];
    if (extras.shared_labels) payload.shared_labels = shared;
    blocks[0].trailing = `${page.items.length + shared.length} returned`;
    if (page.items.length || shared.length) {
      const rows = page.items.slice(0, 6).map(item => {
        const due = entity === "tasks" ? formatTaskDueDate(item.due) : undefined;
        const isFavorite = (entity === "projects" || entity === "labels") && item.is_favorite === true;
        const subtitle = due ? `Due ${due}` : isFavorite ? "Favorite" : undefined;
        return {
          title: String(item.name ?? item.content ?? "Item").slice(0, 60),
          ...(subtitle ? { subtitle } : {}),
        };
      });
      rows.push(...shared.map(name => ({ title: name.slice(0, 60), subtitle: "Shared" })));
      blocks.push({ type: "list", rows: rows.slice(0, 6) });
    } else blocks.push({ type: "keyValue", pairs: [["Results", "No items returned"]] });
    if (page.nextCursor) blocks.push({ type: "keyValue", pairs: [["More results", "Ask for the next page"]] });
  } else if (tool.name === "get_productivity_stats") {
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Unexpected productivity statistics response.");
    const stats = data.data ?? data;
    const items = [["Karma", stats.karma], ["Completed", stats.completed_count ?? stats.total_completed]]
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([label, value]) => ({ label, value: String(value) }));
    blocks.push(items.length ? { type: "stats", items } : { type: "keyValue", pairs: [["Status", "Productivity statistics retrieved"]] });
  } else {
    payload.arguments = args;
    if (extras.created_labels) payload.created_labels = extras.created_labels;
    const selected = args.target_name ?? args.content ?? args.name ?? args.task_id ?? args.project_id ?? args.section_id ?? args.label_id;
    blocks.push({ type: "keyValue", pairs: [
      ["Status", `${tool.title} succeeded`],
      ...(selected ? [["Item", String(selected).slice(0, 180)]] : []),
      ...(extras.created_labels ? [["Created labels", extras.created_labels.join(", ").slice(0, 180)]] : []),
    ] });
  }
  return { content: [{ type: "text" as const, text: JSON.stringify({ ...payload, _voiceos_glance: { blocks } }) }] };
}

for (const tool of catalog.tools) {
  server.registerTool(tool.name, {
    title: tool.title, description: tool.description, inputSchema: z.object(inputShape(tool.inputSchema)).strict(),
    annotations: { readOnlyHint: tool.readOnly, destructiveHint: ["delete_project", "delete_section", "delete_label"].includes(tool.name), openWorldHint: true },
  }, async (input: Record<string, any>, extra) => withFeedback(tool.title, extra, async () => {
      const { target_name, current_labels, project_name, section_name, parent_name, labels_text, ...args } = input;
      if (target_name !== undefined && !target_name.trim()) throw new Error("target_name cannot be blank.");
      // Display-only names label their field's card row, so a field without its name would show a blank or raw row.
      for (const [id, field, value] of [["project_id", "project_name", project_name], ["section_id", "section_name", section_name], ["parent_id", "parent_name", parent_name], ["labels", "labels_text", labels_text]]) {
        if (tool.inputSchema.properties?.[field] && (args[id] !== undefined || value !== undefined) && !value?.trim()) {
          throw new Error(`${field} is required with ${id} and cannot be blank.`);
        }
      }
      if (tool.name === "update_task") {
        if (args.replace_labels !== undefined) args.labels = args.replace_labels;
        else if (args.labels !== undefined) throw new Error("replace_labels is required with labels, so the card shows the labels being saved. Send the same names in replace_labels, one per line.");
        delete args.replace_labels;
      }
      normalizeConfirmationEdits(tool.name, args);
      if (tool.name === "update_task" && args.content === target_name) delete args.content;
      validateArguments(tool.name, args);
      if ((tool.name === "create_task" || tool.name === "update_task") && args.due_date !== undefined) {
        args.due_date = normalizeDueDate(args.due_date);
      }
      const state = await load();
      const account = await requireAccount(state);
      const extras: { created_labels?: string[]; shared_labels?: string[] } = {};
      if ((tool.name === "create_task" || tool.name === "update_task") && Array.isArray(args.labels) && args.labels.length) {
        const { labels, created } = await resolveLabels(state, account, args.labels);
        args.labels = labels;
        if (created.length) extras.created_labels = created;
      }
      if (tool.name === "list_labels" && !args.cursor) {
        extras.shared_labels = await labelNames(state, account, "TODOIST_LIST_SHARED_LABELS", { omit_personal: true });
      }
      try {
        // A single selected action, no fallback tool names and no automatic OAuth.
        let response;
        try {
          response = await api().tools.execute(tool.slug, {
            userId: state.userId, connectedAccountId: account.id,
            arguments: args, version: catalog.version,
          }, { signal: AbortSignal.timeout(20000) });
        } catch (error: any) {
          if (isTimeout(error)) {
            throw new TodoistError("OUTCOME_UNKNOWN", tool.readOnly
              ? "Todoist took too long to respond. Try the read request again."
              : "Todoist did not return a final response in time. The change may have completed; check Todoist before retrying to avoid a duplicate.");
          }
          throw error;
        }
        if (!response.successful) {
          const detail = typeof response.error === "string" ? response.error
            : (response.error as any)?.message ?? (response.error as any)?.detail ?? "Composio could not complete the selected Todoist operation.";
          if (/revoked/i.test(detail) || (/expired|invalid|unauthoriz|authentication/i.test(detail) && /token|oauth|credential|authoriz|connection/i.test(detail))) {
            state.needsReauthorization = true;
            await save(state);
          }
          if (/revoked/i.test(detail)) throw new TodoistError("AUTH_REVOKED", 'Your Todoist authorization was revoked. Say "connect me to Todoist" to authorize again.', true);
          if (/expired/i.test(detail) && /token|oauth|authoriz|connection/i.test(detail)) throw new TodoistError("AUTH_EXPIRED", 'Your Todoist authorization expired. Say "connect me to Todoist" to authorize again.', true);
          if (/invalid|unauthoriz|authentication/i.test(detail) && /token|oauth|credential|authoriz|connection/i.test(detail)) throw new TodoistError("AUTH_REJECTED", 'Todoist rejected the saved authorization. Check your Todoist connection and authorize again if needed.', true);
          throw new Error(detail);
        }
        return operationResult(tool, { ...args, ...(target_name ? { target_name } : {}) }, response.data, extras);
      } catch (error) {
        // shortcut: new labels stay in Todoist when the task write fails; clean them up if users find them confusing.
        if (extras.created_labels && error instanceof Error) {
          const many = extras.created_labels.length > 1;
          const names = extras.created_labels.map(name => `"${name}"`).join(", ");
          const created = `the new label${many ? "s" : ""} ${names} ${many ? "were" : "was"} already created and still exist${many ? "" : "s"} in Todoist.`;
          // A timeout may still have saved the task, so only say "wasn't saved" when Todoist rejected it.
          error.message = error instanceof TodoistError && error.code === "OUTCOME_UNKNOWN"
            ? `${error.message} Also, ${created}`
            : `The task wasn't saved, but ${created} ${error.message}`;
        }
        throw error;
      }
  }));
}

await server.connect(new StdioServerTransport());
