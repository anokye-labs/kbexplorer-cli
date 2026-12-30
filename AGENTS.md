# Agent guidance for kbexplorer-cli

## What this repository contains
- This repo is the kbexplorer CLI package, not the visual explorer app.
- The CLI entry points live under `src/commands/`; shared logic lives under `src/lib/` and `src/mcp/`.
- Authored knowledge lives under `content/`; derived artifacts under `content/derived/`.
- Tests live under `tests/`.

## Working conventions
- Keep changes scoped to the issue in hand and avoid unrelated refactors.
- Prefer small, deterministic changes that preserve existing command behavior.
- When you change CLI behavior, update or add tests under `tests/`.
- Follow the repo's issue-first workflow: reference the issue in commits and PRs.
- Use conventional commit messages and keep commits focused.

## Quality bar
- Before pushing, all four gates must pass: `npm run lint`, `npm run typecheck`, `npm run coverage`, and `npm run build` (`npm test` runs the suite without coverage).
- Coverage (`npm run coverage`, enforced in CI via Node's built-in test runner over `src/**`): at least 87% lines, 81% branches, and 89% functions.
- Never lower a threshold, raise it when coverage rises, and do not add coverage-ignore comments.
- Write behavior tests first for behavior changes.

## Common verification commands
- `npm test`
- `node --check src/commands/sync.js src/commands/affected.js`
- `grep -rn "function normalizeGraph" src/`

## Repo layout notes
- `src/commands/` contains the user-facing CLI commands.
- `src/lib/` contains reusable helpers and preflight logic.
- `src/mcp/` contains the local MCP server implementation.
- `content/` is the source of truth for authored KB pages.
## Publishing Policy

- Never publish directly to npm (`npm publish`) from local machines, scripts, or CI workflows.
- Never create, store, or pass static npm tokens (such as `NPM_TOKEN`, bypass-2FA granular tokens, or a non-empty `NODE_AUTH_TOKEN`) in code, `.npmrc`, or GitHub Actions workflows.
- Automated releases run only from `.github/workflows/publish.yml` via GitHub Actions OIDC Trusted Publishing using `npm stage publish --access public --provenance` with `NODE_AUTH_TOKEN: ''` (explicit empty string so setup-node does not leave an unresolved placeholder in `.npmrc`).
- Staged releases do not become public until the repository owner reviews and approves them on npmjs.com with two-factor authentication (2FA).
- Agents must not push release tags (`v*`), run `npm publish` or `npm stage publish`, or change package publishing settings without explicit owner approval for that release.
