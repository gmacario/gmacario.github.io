# gmacario.github.io

[![Deploy Astro site to GitHub Pages](https://github.com/gmacario/gmacario.github.io/actions/workflows/build-and-deploy.yml/badge.svg)](https://github.com/gmacario/gmacario.github.io/actions/workflows/build-and-deploy.yml)
[![Check links](https://github.com/gmacario/gmacario.github.io/actions/workflows/check-links.yml/badge.svg)](https://github.com/gmacario/gmacario.github.io/actions/workflows/check-links.yml)
[![Super-Linter](https://github.com/gmacario/gmacario.github.io/actions/workflows/superlinter.yml/badge.svg)](https://github.com/gmacario/gmacario.github.io/actions/workflows/superlinter.yml)
[![Netlify Status](https://img.shields.io/badge/netlify-%E2%86%92%20check-blue?style=flat-square&logo=netlify)](https://app.netlify.com/sites/gmacario-blog/deploys)

Gianpaolo Macario's personal website and technical blog — a professional home
base with a bio/CV landing page and a decade of posts.

Built with [Astro](https://astro.build/) using the
[AstroPaper](https://github.com/satnaing/astro-paper) theme.

## Prerequisites

Node.js 24 (LTS) — see [`.nvmrc`](.nvmrc).

## Local development

```sh
npm install
npm run dev      # http://localhost:4321
```

## Build

```sh
npm run build    # astro check + astro build + Pagefind search index -> dist/
npm run preview
```

## Adding content

- Blog posts live in [`src/content/posts/`](src/content/posts) as Markdown.
  The filename becomes the permalink (`/posts/<filename>`).
- Standalone pages (e.g. About) live in
  [`src/content/pages/`](src/content/pages).
- Images and other static assets go under [`public/`](public) and are
  referenced with absolute paths (e.g. `/assets/...`, `/images/...`).
- Fenced code blocks tagged `mermaid` are rendered as
  [Mermaid](https://mermaid.js.org/) diagrams in the browser.

Site-wide configuration (title, author, social links, etc.) lives in
[`astro-paper.config.ts`](astro-paper.config.ts).

## Code quality

- `npm run lint` runs ESLint (`eslint.config.js`) over the Astro/TypeScript
  source.
- [`superlinter.yml`](.github/workflows/superlinter.yml) runs
  [Super-Linter](https://github.com/super-linter/super-linter) on changed
  files (YAML, JSON, Markdown, natural-language prose, GitHub Actions syntax,
  and secret scanning via gitleaks). Its configuration lives under
  [`.github/linters/`](.github/linters). JavaScript/TypeScript/Astro sources
  are intentionally left to `npm run lint` above rather than Super-Linter,
  since its bundled ESLint doesn't have the project's own plugins
  (`eslint-plugin-astro`, `@typescript-eslint`) available.
- [`check-links.yml`](.github/workflows/check-links.yml) checks outbound
  links in posts and pages with
  [linkspector](https://github.com/UmbrellaDocs/linkspector)
  (`.linkspector.yml`).

## Deployment

### Production

Pushes to `main` are built and deployed to **GitHub Pages** at
<https://gmacario.github.io/> by the
[`build-and-deploy.yml`](.github/workflows/build-and-deploy.yml) workflow
(via [`withastro/action`](https://github.com/withastro/action) and
`actions/deploy-pages`). Pull requests are built for verification but not
deployed.

### Staging & Deploy Previews

The same `main` branch is also deployed to **Netlify** at
<https://blog.gmacario.it/> (connected via the Netlify GitHub integration).
Netlify serves:
- A staging copy of the site for each production deploy.
- **Deploy previews** for every pull request — a unique URL is posted as a PR
  comment so reviewers can interact with the full built site before merging.

Build configuration is declared in [`netlify.toml`](netlify.toml) (config as
code); no repository secrets are used for the deploy.

## Analytics

The site uses [Cloudflare Web Analytics](https://www.cloudflare.com/web-analytics/),
which is cookieless and collects no personal data — so the site needs no cookie
consent banner. Production is hosted on GitHub Pages, which exposes no server
access logs, so a client-side beacon is the only option available.

To enable it, add the site in the Cloudflare dashboard and set the resulting
beacon token as a **repository variable** named
`PUBLIC_CLOUDFLARE_BEACON_TOKEN` (Settings → Secrets and variables → Actions →
Variables). It is deliberately a variable rather than a secret: Cloudflare
embeds the token in the page markup, so it is public by design.

The token is read only by the production workflow, which means Netlify staging
and deploy-preview builds never carry the beacon and their traffic stays out of
the statistics. When the variable is unset the beacon is omitted entirely and
no analytics are collected. Setting `analytics.cloudflareBeaconToken` in
[`astro-paper.config.ts`](astro-paper.config.ts) instead would enable it for
every build, previews included.

## Copyright and license

Disclaimer: [IANAL](https://en.wikipedia.org/wiki/IANAL)

Copyright 2006-2026 [Gianpaolo Macario](https://gmacario.github.io/).

The contents of this repository and the executable distribution are licensed
under the terms of the MIT license as detailed in the [LICENSE](LICENSE) file,
with the exception of the `src/content/posts` folder which is licensed under a
Creative Commons Attribution-Share Alike 4.0 License
(<https://creativecommons.org/licenses/by-sa/4.0/>).

![CC BY-SA 4.0](https://i.creativecommons.org/l/by-sa/4.0/88x31.png)

This site uses the [AstroPaper](https://github.com/satnaing/astro-paper) theme
by Sat Naing, distributed under the MIT license; its notice is retained in
[LICENSE-AstroPaper](LICENSE-AstroPaper).

<!-- EOF -->
