# Is Docusaurus worth keeping?

**Only if we host it.** Hosting is the whole benefit. A hosted site gives every teammate, and their agents, one link with a sidebar, search, and every integration in one place, with nothing to install. Without hosting, each reader has to clone the repo, install about 1,060 packages, and run a local server to see Markdown that GitHub already renders.

## What hosting takes

- **One owner** who sets it up and decides who can read it.
- **A host.** GitHub Pages can publish on every merge to `main` through a GitHub Actions workflow. This repo is private, so Pages needs a paid GitHub plan, and limiting readers to the team needs Enterprise Cloud. Vercel and Netlify have free tiers, but private repos and password protection can cost extra. [Hosting details](../agents/docusaurus.md#hosting)
- **Nothing else changes.** Teammates keep writing Markdown in `docs/` and `integrations/<name>/docs/`; the site rebuilds itself.

## The rest

- **What it is.** Meta's [Docusaurus](https://docusaurus.io/) turns Markdown into a static website with a sidebar, links, search plugins, and versions.
- **Cost.** About 1,060 packages and 349 MB, all on the machine that builds the site. `npm install` reported 23 vulnerabilities (16 critical) that we haven't investigated. Readers of a hosted site only download small static files.
- **Alternatives.** Plain Markdown on GitHub needs no setup. MkDocs Material (Python) and VitePress (Node) are lighter site tools. Starlight uses Astro. All of them can read the same `docs/` folder.

## My verdict

In my opinion, it's not really worth it. Hosting costs something no matter what. Even free hosting on Vercel would need a login system so bots don't scrape it, which is annoying to build unless we really want the site. And hosting only helps humans: agents don't read documentation the way we do. If the Markdown files are already in the repo, it's easy to download them and read them yourself.

Round 3 is over, so this was a trial for future projects. The Markdown content is the useful part, and it works without the site.

## What I'd do instead

Keep the docs as Markdown in the repo, in the structure this sample uses, and update them in the same PR as the code. When you hit a bug while building an integration, add its entry in that integration's PR. No separate docs PR, no announcement: every new branch starts from `main`, so the next person and their agents get it automatically.

**I think keeping our docs organized and up to date would help us move faster on future client projects.** Prerak recently ran into an error while developing Webflow with VoiceOS Studio. If I remember right, we’d talked about using Studio at the start of the project, too. I built and tested my integrations without Studio. I don’t know what caused that particular error, but if I’d written down the steps I used, we’d have had a working setup to share right there in the thread.

The same goes for changing requirements. When CI started enforcing a 100-character limit on tool descriptions, adding that limit to the integration docs in the same PR would have helped people catch it while writing their tools, before a CI run failed.

## This only works if PRs merge quickly!!!

Docs in the repo are only as current as `main`. Right now they would sit in unmerged PRs:

- 13 PRs are open. The oldest, from round 1, have waited more than five weeks.
- The usual pattern: one reviewer approves, the PR waits for a second look, then QA findings get added to the same PR. Each round makes it bigger and harder to review, so it waits longer.

A bug note stuck in a month-old PR helps nobody. Two changes would fix it:

1. **Merge as soon as a PR is approved.** `CODEOWNERS` lists both reviewers, which on GitHub normally means either one's approval is enough.
2. **File QA findings as GitHub issues, each fixed in its own small PR,** instead of adding them to the original PR.

That keeps `main` current, keeps PRs small enough to review quickly, and gives QA a clear list of what's fixed.

## Pointing your agent at it

That works, but there's a better default.

- **Agents read the Markdown more easily than the website.** The files in `docs/agents/` are the same content without the page chrome, and Claude Code or Codex can open them directly when they have the repo.
- **Better: put the pointer in the repo, so you never have to say it.** If we adopt this workflow, we could add a line to the root `AGENTS.md` and import it from `CLAUDE.md` for Claude Code: "Before starting an integration, read `docs/agents/general/pitfalls.md` and the bug log for any integration you build on." Coding agents load that file automatically at the start of every session, for every teammate.
- **The hosted site is for agents without the repo,** such as a fresh session in another project or a chat assistant. Pasting the link with "read the agent bug logs before you start" works there, unless the site is behind a login, because agents can't get past sign-in pages.
