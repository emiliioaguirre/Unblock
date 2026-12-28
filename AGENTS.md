# Agent instructions

Unblock plays Twitch and Kick on the web, on TVs and through a browser extension. It runs at https://unblock.emilioaguirre.dev. Read the guide of the area you touch before you write code.

| Need | File |
|---|---|
| How the pieces fit together | `docs/architecture.md` |
| Run, build, check, Docker | `docs/development.md` |
| Code, comments, texts, design, commits | `docs/conventions.md` |
| A feature's rules and limits, and the file that holds it | `docs/features.md` |
| The TV app and each brand of TV | `docs/tv.md` |
| Worker, variables, deployment | `docs/server.md` |
| Relay, reports | `docs/relay.md`, `docs/reports.md` |
| The extension | `extension/DOCUMENTATION.md`, `extension/PROTOCOL.md` |
| What each setting does, for users | `DOCUMENTATION.md` |

## Commands

| Task | Command |
|---|---|
| Install and run the site | `cd client && bun install && bun run dev` |
| Build the site | `cd client && bun run build` |
| Build the TV app for the site | `node tools/build-webos.mjs --site` |
| Every check | `node tools/check.mjs` |
| Some checks | `node tools/check.mjs csp apps` |
| Test the extension | `node extension/tests/run.mjs` |

## Rules that break something when forgotten

- `public/index.html`, `public/assets/app/` and `public/tv/` are built. Edit `client/` or `webos/src/`, build, and commit the result apart.
- `public/assets/js/` is shared by the site and the TV app. After a change there, build both.
- The TV app runs on Chromium 79: no flex `gap`, `aspect-ratio`, `inset`, `:is()`, `oklch` or `color-mix`.
- After changing an inline script in a page, run `node tools/csp-check.mjs --fix`, then build.
- A new text needs the site's 7 languages.
- Package manager: **Bun** in `client/`. The rest runs on Node 22 with no packages, except the TV build, which needs `esbuild@0.28.2` installed globally.
- Never commit `.env.local`, tokens or client secrets.
- Kick plays in its official player. Don't fetch its video playlist or fake its origin.

## Style

- Comments: only a reason the code can't show, in one short lowercase line, in English.
- JavaScript outside `client/`: 2 spaces, single quotes, no semicolons, 140 columns.
- Commits: Conventional Commits in English, one change each.
