# My workflow (optional)

:::note[Sample]
If we used this for VoiceOS, this section would hold each teammate's own workflow, as optional examples. This one is mine.
:::

This is how I like to work. You don't need to adopt it. One Claude Code session can do the same job: plan, code, get a review from a fresh session, and live-test. What matters is the steps, not how many agents run them.

My setup splits the steps across agents:

- The lead (Claude Opus) keeps the context and writes a brief with the decisions, scope, and checks.
- The coder (Codex) implements it. The lead runs the tests and build and sends failures straight back.
- A fresh Claude reviewer reads each code change. The lead triages findings and escalates unresolved blockers after three rounds. Docs-only work skips review.
- The lead installs the change and tests it in VoiceOS while the expected behavior is still fresh.
- I make product decisions, approve each commit and push, and take the final screenshots.

Why I split it: my ChatGPT plan has more room for coding, and a reviewer that didn't write the code catches more. With one tool, keep the parts that matter: a written plan, a review in a fresh session, and a live test. [Roles, commands, and templates](agent-team.md)
