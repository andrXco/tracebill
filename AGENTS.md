# figma-make-app

React + Vite + Tailwind CSS project running inside Figma Make.

## Development Server

A Vite development server is **already running** on `$PORT` (default 8443). You don't need to start it manually.

- Preview URL: The user can access the running app through the preview panel
- Hot reload: Changes to source files are reflected immediately

## Project Structure

This is the canonical project structure. Start with task-relevant files below. Only follow imports or inspect other files when required, when a documented path is missing, or when the repository contradicts this guide.

- `src/main.tsx` - React entrypoint; imports `src/index.css` and mounts `src/App.tsx` into the `#root` element
- `src/App.tsx` - Primary application component and the usual starting point for UI work
- `src/index.css` - Global CSS entrypoint and Tailwind CSS v4 import
- `index.html` - Vite HTML shell containing the `#root` element and loading `src/main.tsx`
- `package.json` - Project dependencies and the Vite build, development, preview, and formatting scripts
- `vite.config.ts` - Vite configuration with React, Tailwind CSS v4, and Figma Make plugins plus the `@` alias for `src`
- `.mise.toml` - Toolchain versions for Node.js and pnpm

## Dependencies

- Runtime: React 19 and React DOM 19
- Styling: Tailwind CSS v4 with the `@tailwindcss/vite` plugin
- Build tooling: Vite 8, TypeScript 5.7, and `@vitejs/plugin-react`
- Formatting: oxfmt

## Styling

This project uses **Tailwind CSS v4** through the `@tailwindcss/vite` plugin configured in `vite.config.ts`. `src/index.css` imports Tailwind with `@import 'tailwindcss';`. Use Tailwind utility classes directly in JSX and put global CSS or Tailwind v4 theme customization in `src/index.css`. This scaffold does not need a Tailwind config file or PostCSS config.

`src/main.tsx` imports `src/index.css`, so global font wiring belongs in `src/index.css`. Keep CSS `@import` statements first, then add any `@font-face` rules and font-family defaults there.

Tailwind emits utility classes in `@layer utilities`, and CSS outside any cascade layer overrides every layer regardless of specificity. Put global element styles, such as resets and defaults for `body`, headings, `button`, or `input`, inside `@layer base { ... }` so utility classes on those elements still apply. Tailwind's Preflight already applies `box-sizing: border-box`, removes default margins, and sets `font: inherit` on form controls, so do not repeat those rules.

## Git Workflow

For implementation and bug-fix requests, follow this end-to-end workflow through push by default. Skip commit and push for analysis-only tasks or when the user asks to keep the work local. Never claim a check or push succeeded unless its command confirms success.

### End-to-end workflow

1. **Inspect the repository.** Run `git status --short`, identify the current branch and remote, and inspect staged and unstaged diffs before editing. Note all pre-existing changes and leave them intact.
2. **Choose the task branch.** Use a short lowercase kebab-case name with a prefix matching the task: `feat/`, `fix/`, `refactor/`, `perf/`, `test/`, `docs/`, `build/`, `ci/`, `chore/`, or `revert/`. Never create a `codex/` branch. If on `main` or `master`, create and switch to a task branch from the current `HEAD` before editing. If the branch already exists, do not reset or overwrite it; inspect it and choose a safe branch or stop and report the blocker. Preserve pre-existing uncommitted changes when switching branches; if Git cannot do that safely, stop before switching.
3. **Implement the task.** Keep the changes focused and follow the existing architecture and project conventions. Do not change unrelated user work.
4. **Run relevant checks.** Inspect `package.json` and project guidance to select applicable formatting, lint, build, and test commands. Run the relevant checks and report any that cannot run. This repository's current files do not pass the full `oxfmt --check`, so do not treat formatting as a passing CI gate until that baseline is cleaned up. Also run `git diff --check` before committing.
5. **Review and stage only task changes.** Inspect the full diff and `git status`. Stage only task-related paths or hunks; do not use `git add -A` or `git commit -a` when unrelated changes exist. Review `git diff --cached` and confirm it contains no unrelated edits, generated artifacts, secrets, credentials, or local environment files. If changes to the same file cannot be separated confidently, stop before committing and explain why.
6. **Create the commit.** Use Conventional Commits 1.0.0: `type(scope): description`, omitting the scope when it adds no useful context. Allowed types: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `ci`, `chore`, and `revert`. Write a concise English subject with lowercase type/scope and an imperative verb. Commit only the reviewed staged diff; do not amend existing commits unless asked.
7. **Push the task branch.** Confirm the current branch is not `main` or `master`, then push it to `origin`; use `git push -u origin <branch>` when it has no upstream. Never force-push, delete a remote branch, or rewrite published history unless the user explicitly requests it. If authentication, network, or repository policy blocks the push, keep the commit and report the exact failure.
8. **Open a draft pull request.** After a successful push, create a draft PR from the task branch to `main` by default, unless the user asked for local-only work or no PR. Use a Conventional Commit title and complete the repository PR template. Do not mark the PR ready until the implementation and CI checks are ready for human review.
9. **Wait for CI and human review.** The `CI` workflow must pass tests and build checks. Fix failures on the task branch and push the fixes. Never approve your own PR or merge automatically. A human must approve; merge only when the user explicitly asks.
10. **Report completion.** Summarize the change, checks and their results, commit hash, branch, push status, and PR link. Clearly distinguish anything that could not be completed.

### One-time GitHub repository setup

Protect the `main` branch in GitHub repository settings or a repository ruleset:

- Require pull requests and at least one approving review before merging.
- Require the `CI / validate` status check to pass (tests and build).
- Require conversations to be resolved before merging.
- Block direct pushes and force pushes to `main`.
- Prefer squash merging to keep the main branch history concise.

These protections are GitHub repository settings; adding this file does not enable them automatically.
