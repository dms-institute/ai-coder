# Start here: AI Coder

AI Coder lets you run Claude Code, Codex and other coding agents on your own machine and use them from a browser. It is an MIT-licensed fork of T3 Code v0.1.10, adding usage-limit account switching, sidebar groups, FEL-only replies for world-model chats, Linux desktop control and terminal access review.

## Setup

Install [Vite+](docs/operations/development.md#first-checkout); it uses the Node version pinned in `package.json`.

```sh
vp i
vp run --filter t3 build
node apps/server/dist/bin.mjs serve --base-dir "$HOME/.ai-coder" --host 127.0.0.1 --port 3774
```

For development: `npm run dev` (or `vp run dev`). Checks: `vp run typecheck`, `vp run lint`, `vp run test`, `vp run fmt:check`.

## Read in

- [README.md](README.md), then [FORK.md](FORK.md): what this fork changes and where that code lives.
- [AGENTS.md](AGENTS.md): conventions for agents and contributors.
- [docs/README.md](docs/README.md) and `docs/operations/development.md`: provider setup and development.
- Layout: `apps/server`, `apps/web`, `apps/desktop`, and shared packages under `packages/`.

## Good first tasks

1. Pick a `TODO` or `FIXME` in the fork-specific code described in `FORK.md` and resolve it with a test.
2. Add test coverage for usage-limit fallback order (`UsageLimitRecoveryWorker`).
3. Try `/explore-qa` against a staging app and file the rough edges you hit.
4. Fix a docs page in `docs/user/` that no longer matches the fork's settings.

## How to contribute

1. Create a branch from `main`. Keep each change small; this is a large codebase, so focus on fork-specific behavior and bug fixes.
2. Add or update tests next to the code you change, and run typecheck, lint and test before pushing.
3. Open a pull request against `main` on [DMSI Git](https://git.dmsinstitute.org/DMSI). [CONTRIBUTING.md](CONTRIBUTING.md) is the upstream T3 Code policy; bugs that also exist upstream belong there.

## Who to ask

David (DMSI). Open an issue on DMSI Git for questions, or mention it in your pull request.
