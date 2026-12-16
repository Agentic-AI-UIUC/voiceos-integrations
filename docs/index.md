---
title: Start here
slug: /
---

This site is a **sample**: what the VoiceOS integration team's docs would look like if we adopted Docusaurus. Every page opens with a note saying what it would hold if we used it officially. The content itself is real, filled in from building the Eventbrite integration, with Monday and Todoist as references.

Why it's shaped this way: each integration's README and pull request already cover its tools, setup, and test results, so this site doesn't repeat them. It holds what you'd reuse on the next integration: the bugs we hit, how to live-test in VoiceOS, and how to install and refresh. There are two readers, so there are two sections.

- **[About this trial](trial/docusaurus.md)** — whether Docusaurus is worth keeping (only if we host it) and how agents should use these docs.
- **[For humans](humans/index.md)** — short pages: the general idea and the critical bugs, one line each.
- **[For agents](agents/index.md)** — long and exact: every bug's symptom, cause, and fix, plus commands and scripts. Humans can read it too.
- **[My workflow (optional)](workflow/index.md)** — how I split work across agents. One Claude Code session can do the same job.

Each integration's own docs page also appears under Integrations when it's on the checked-out branch.[^repo]

[^repo]: An integration page may link to a sibling file such as `../README.md`. Open those files in the repository. The local site includes only Markdown from the integration’s `docs/` folder.
