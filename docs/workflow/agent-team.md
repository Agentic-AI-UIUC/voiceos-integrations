# Roles, commands, and templates

Optional. This is one way to run the steps; a single Claude Code session can do the same. The brief and review-request templates below are useful either way.

| Role | Who | Responsibility |
| --- | --- | --- |
| Lead | Claude Opus | Keeps the full context, plans the work, writes briefs, checks changes, triages reviews, and live-tests. |
| Coder | Codex in a Paradev terminal | Implements the brief with `gpt-6.2-astra` at medium effort. Earlier work used `gpt-6.2-sol`. |
| Reviewer | A new Claude Opus session each round | Reads the brief and diff with read-only access. The human can watch its terminal in Paradev. |
| Human | Project owner | Makes product decisions, approves every commit and push, and takes the final screenshots last. |

The ChatGPT subscription had more headroom for coding. Claude handled judgment calls. A fresh reviewer can assess the current change without feeling committed to an earlier verdict. The lead already knows the expected behavior and spots mistakes during live testing. Passing that context to a separate tester took more time than it saved.

## One feature at a time

1. The lead writes an untracked brief at the repo root with the task, files in scope, decisions already made, checks to run, and the required completion report.
2. The coder builds the feature and reports back. The lead runs the tests and build and checks the scope of the diff. A failure goes straight back to the coder.
3. For code changes, the lead opens a fresh reviewer session with a `REVIEW_*.md` file. It includes the brief and defines which findings block the change. Later rounds include earlier findings and how each was resolved. Docs-only work skips this step.
4. The lead sends bugs to the coder, asks the human about findings that conflict with a product decision, and records a reason for rejecting incorrect findings. After three rounds, escalate any unresolved blocker to the human.
5. The lead refreshes the installed integration and tests it in VoiceOS. The human reviews the result and approves the commit. Get approval for the push as well.

## Running the coder in Paradev

Use the terminal ID returned by the create command to wait, read the report, send a finding back, or close the session.

```sh
paradev agents create --workspace "$workspace_id" --local --agent codex --model gpt-6.2-astra --effort medium --prompt "Read the brief at the repo root and do the task it describes."
paradev agents wait --terminal "$terminal_id" --until settled
```

The terminal commands are `paradev terminals read`, `paradev terminals send`, and `paradev terminals close`.

## Reporting back

End the terminal output with one of these blocks. If the block is missing, the lead reads the entire output.

```text
SUPERSET_WORKER_DONE
task: <brief ID>
summary: <what changed>
files: <paths>
checks: <commands and outcomes>
handoff: <what the lead should know>
```

```text
SUPERSET_WORKER_BLOCKED
task: <brief ID>
reason: <what prevents completion>
needs: <decision, access, or input required>
```

Before a context reset, update `HANDOFF.md` with the goal, current state, decisions, dead ends, and next steps. The next session uses that file together with agent memory.

## A design rule from live testing

The VoiceOS cloud agent skipped our prepare tool and called the write directly. Follow the Todoist pattern. Give each write one confirmed tool, and bind the confirmation card to that tool’s raw arguments so the user sees and approves the values the server will receive.

## Feature brief template

```text
# Task <ID> — <title>
Untracked; do not commit.

Context
Base commit, decisions already made, existing implementation to reuse.

Scope
Exact files the coder may add, edit, or remove.

Requirements
1. Observable behavior and constraints.
2. Edge cases the implementation must cover.

Checks
Commands to run and what a passing result looks like.

Done envelope
SUPERSET_WORKER_DONE
task: <ID>
summary: <one line>
files: <paths>
checks: <commands and outcomes>
handoff: <remaining uncertainty>
```

## Review-request template

```text
You are a fresh reviewer. Read only.

What to review
Read <brief> and compare the working change with <base commit>.

Context files
Read <paths>. Prior rounds: <finding, resolution, and where to verify it>.

Blocking means
A wrong result, data written that the user did not see on the card, data loss,
a security issue, breaking an agreed decision, or new logic without a test.

Allowed commands
Run only the listed tests. No network or git writes.

Output format
For each finding: BLOCKING or NON-BLOCKING | file:line | problem | failure scenario | fix.
If there are no blocking findings, say so.

Done envelope
SUPERSET_WORKER_DONE
task: <ID and review round>
summary: <verdict>
files: <paths reviewed>
checks: <tests and outcomes>
handoff: <open questions>
```
