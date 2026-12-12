# Maintaining the Docusaurus site

:::note[Sample]
If we used this for VoiceOS, this would be the maintenance guide for the hosted site.
:::

Meta’s Docusaurus reads Markdown, makes each document a React page, and bundles the pages into static HTML, CSS, and JavaScript. The sidebar and cross-links work in the generated site. Search requires a plugin, and versioning is available if a future project needs it. [Docusaurus](https://docusaurus.io/)

## Preview and build

Use Node.js 20 or later. From the repository root:

```sh
cd website
npm install
npm start
```

Open the localhost URL printed by the dev server. It reloads when you edit a page. Stop it with Ctrl-C. From `website/`, run `npm run build` to generate `website/build/`. Any static host can serve those files.

Restart `npm start` after adding, moving, or renaming a page. The preview server keeps its original file list, so links to new paths stay as raw `.md` URLs and break; `npm run build` is unaffected.

## Where a page belongs

- The classic preset reads `../docs` at route `/`. The start page sets `slug: /`. Markdown links such as `../agents/general/pitfalls.md` work in both the repository and the site.
- For a new team page, add Markdown under `docs/humans/` or `docs/agents/`, then add its ID (path under `docs/` without `.md`) to that category in `website/sidebars.js`.
- For a bug, add **Symptom**, **Cause**, **Fix**, and **Found in** to [the VoiceOS log](general/pitfalls.md) or the integration's own `agents/<integration>/pitfalls.md`. Link one sentence in [the human lessons](../humans/lessons.md) to its heading. Add workflow tips from your integration to the relevant agent page.
- `website/` holds the site config and dependencies. Keep integration-specific docs beside the integration so teammates can read the same Markdown on GitHub.

## Add an integration page

Create `integrations/<name>/docs/index.md`. For example:

```markdown
---
title: Eventbrite
sidebar_label: Eventbrite
description: Manage Eventbrite events and tickets from VoiceOS.
---

Describe the setup and a request someone can try.
```

At startup, `website/docusaurus.config.js` checks for `integrations/*/docs/**/*.md`. If it finds a match, it enables the second docs plugin at `/integrations`, its generated index, and the navbar link. The sidebar discovers the pages automatically. Restart the dev server after adding the first integration. During the trial, main had none. Eventbrite’s page will appear when its branch is merged.

From the repo root, run `cd website && npm run build`. Look for link warnings as well as a successful exit. Fix links within the team docs. Integration pages can reference sibling files such as `../README.md` and `../AGENTS.md` that are readable only in the repository.

## Hosting

This trial runs locally. A shared URL would give readers the sidebar and integration index without installing Node. A hosting owner could add search later. Before hosting, agree on who may read the site.

- A GitHub Actions workflow can build and publish to GitHub Pages. Pages for a private repo needs a paid GitHub plan. Restricting readers of an organization’s project site to people with repo access requires Enterprise Cloud. Check the organization’s plan. [GitHub plans](https://docs.github.com/en/get-started/learning-about-github/githubs-plans) · [Private Pages sites](https://docs.github.com/en/enterprise-cloud@latest/pages/getting-started-with-github-pages/about-privately-published-github-pages-sites)
- Vercel and Netlify offer free tiers. Check plan limits for builds from a private organization repository and for protecting the published site. Password protection may cost extra. [Vercel Git deployments](https://vercel.com/docs/git) · [Vercel deployment protection](https://vercel.com/docs/deployment-protection) · [Netlify plans](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/)

## Cost and decision

In the trial, six direct dependencies installed about 1,060 packages, using 349 MB for `node_modules`. Roughly 150 handled bundling and the dev server, 125 CSS, 95 Markdown/MDX, 45 Docusaurus plugins, and 18 React. The rest were mostly small helpers. Installation reported 23 transitive vulnerabilities, 16 critical. We haven’t investigated them. The tools run locally at build or preview time. A host needs only the small static output.

The coder built the site in one session and the lead skimmed it. Round 3 is over. Keep the content as Markdown whichever renderer we choose. For a future project with many integrations and a hosting owner, Docusaurus gives them a shared place to browse. Otherwise GitHub renders the same folder with zero setup. If we want a lighter site, consider MkDocs with Material (Python, few dependencies), VitePress (Node), or Starlight (Astro).
