<!-- vale off -->
<!-- prettier-ignore-start -->
<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Imports

Import `defineConfig` from `vite-plus` in `vite.config.ts`. Import test APIs from `vite-plus/test`, for example `import { describe, expect, it } from 'vite-plus/test'`, not from `vitest`. A single `vite-plus` install provides them.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->
<!-- prettier-ignore-end -->
<!-- vale on -->

## Gates

The pre-commit hook runs only `stylua`, `vale` and `vp check --fix`. Before you open a pull request, run `sh scripts/ci.sh --all` and `vp run test.mutation -- --mutate 'src/<dir>/**/*.ts,!src/**/test/**'` for each folder that you changed. `CONTRIBUTING.md` describes the setup, the layout, the test layers and the review rules.

## Agent skills

### Issue tracker

- Issues and specs are GitHub issues in `riicodespretty/tern-worktrees`. Run `gh` in a clone: `gh issue create`, `gh issue view <n> --comments` (also to fetch a ticket), `gh issue comment`, `gh issue edit --add-label`, `gh issue close <n> --comment`.
- Pull requests are not a request surface: only issues go into the triage queue.
- A map is one issue labeled `wayfinder:map`, with the headings `Destination`, `Notes`, `Decisions so far`, `Not yet specified`, `Out of scope` and `Resolutions`. Its tickets are sub-issues with one label `wayfinder:<research|prototype|grilling|task>`.
- A blocking edge is a native issue dependency: `gh api --method POST repos/riicodespretty/tern-worktrees/issues/<child>/dependencies/blocked_by -F issue_id=<id>`, where `<id>` is the database id of the blocker (`gh api repos/riicodespretty/tern-worktrees/issues/<n> --jq .id`), not its number or `node_id`.
- The frontier is the first open child in map order with no open blocker and no assignee. Claim it with `gh issue edit <n> --add-assignee @me` before any other write. To resolve it, post the answer as a comment and run `gh issue close <n>`. Then, in `Decisions so far` of the map, add a line that links the ticket.

### Triage labels

The five roles use the default label strings: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human` and `wontfix`.

### Domain docs

The repository has one context. Read `docs/GLOSSARY.md` and the rows of `docs/decisions.md` for the area you change. Use the glossary terms, not the terms of an `_Avoid_` line. Note a missing term for `/domain-modeling`. Say so when your output contradicts a decision. `docs/` is the source of the wiki, so each file name in it is unique.
