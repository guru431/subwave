# Contributing to SUB/WAVE

Thanks for your interest in SUB/WAVE. It's a small project — contributions,
bug reports, and ideas are all welcome.

## Community content — skills, personas, shows, stations

Community-contributed **DJ skills, personas, shows, and the public station
directory** don't live in this repo. They live in a separate content repo,
**[`getsubwave/community`](https://github.com/getsubwave/community)**,
which every running station fetches **live** — so a merged entry reaches every
station without a software release. To share a skill, persona, or show, or to add
your station to the map, open the matching no-fork issue form there. See
[`docs/community.md`](docs/community.md) for the artifact schemas and the install
flow.

The rest of this guide describes developing SUB/WAVE and proposing code to
[upstream](https://github.com/perminder-klair/subwave). For the radio fork,
follow the [branch and publication rules](AGENTS.md) and [station checks](station/README.md#как-тестировать).

## Getting set up

Read the [architecture](docs/internals/architecture.md) and [dev setup](docs/deployment.md#development).
Run the following from the repository root on a development machine. Use Node 22 as in CI
and install each package’s dependencies with `npm ci` in that package. On Windows
use Git Bash for shell tests. Match the Node version used to install native modules
such as `better-sqlite3`. The MCP launcher
also needs the controller dependencies because it imports `controller/src/mcp/`.

```bash
docker compose -f docker-compose.dev.yml up -d
npm --prefix web run dev
```

### Checks

[Lint CI](.github/workflows/lint.yml) checks PRs and pushes to `main` and
`develop`. Controller and web run ESLint and `tsc --noEmit`. MCP runs the type checker.
Match the surrounding code and the [Prettier configuration](.prettierrc.json).

```bash
npm --prefix controller run lint
npm --prefix web run lint
npm --prefix mcp-subwave run lint
npm --prefix web run build
npm --prefix cli run typecheck
```

Run tests separately. Lint CI does not run them.

- Before pushing controller changes run `npm --prefix controller test` on a development
  machine. Filter by filename with `npm --prefix controller test -- picker`.
  [The runner](controller/scripts/run-tests.ts) discovers `controller/scripts/*.test.ts`
  and runs each in a separate process with `--test-concurrency=1`. Plain scripts still
  work, but prefer `node:test` for per-assertion reports. For `SQLITE_IOERR_WRITE` in
  `observatory-scale.test.ts` use a disk-backed `TMPDIR`. Its 200k-track database
  can exhaust a tmpfs (observed on Arch with a 12 GB `/tmp`).
- Use [station checks](station/README.md#как-тестировать) for the fork and
  [web checks](web/AGENTS.md#проверки) for the listener library and admin UI.
  Web has no `npm test` script. For native changes use the [app checks](app/AGENTS.md).
- For CLI assets and releases see [building binaries](cli/README.md#building-binaries).
  For MCP, `npm --prefix mcp-subwave run lint` is the package check. There is no MCP
  test script in that package. The [server guide](docs/mcp-server.md) covers manual checks.

### Generated files

Edit the sources, run the matching command from the root and review the generated diff.
After staging the intended changes, regenerate and run `git diff --exit-code -- PATH`
for each output. This checks for unstaged drift against the index.

| Source | Command | Tracked output |
| --- | --- | --- |
| [Browser-safe schemas](controller/src/schemas/) excluding `*-server.ts`, [generator](controller/scripts/gen-schemas.ts) | `npm --prefix controller run gen:schemas` | [web/lib/schemas.generated.ts](web/lib/schemas.generated.ts) |
| [Theme registry](controller/src/theme-tokens.ts), [generator](controller/scripts/gen-theme-tokens.ts) | `npm --prefix controller run gen:themes` | [web/lib/theme-tokens.generated.ts](web/lib/theme-tokens.generated.ts) |
| [CLI asset list](cli/scripts/embed-assets.ts) with all five root compose files, `.env.example` and [CLI version](cli/package.json) | `npm --prefix cli run embed-assets` | [cli/src/assets.generated.ts](cli/src/assets.generated.ts) |

[Lint CI](.github/workflows/lint.yml) compares both web mirrors and requires
the same nonempty `dependencies.zod` range in controller and web.
[CLI verification](.github/workflows/verify-cli-assets.yml) also regenerates and
diffs its output. Its path filter omits the two GPU overlays and the CLI package
manifest, so run the check locally on those changes too. For a merge conflict,
regenerate from the merged sources. Never hand-edit the outputs.

## Reporting bugs

Open an issue with:

- what you expected vs. what happened,
- steps to reproduce,
- relevant logs (`docker compose logs -f controller` / `liquidsoap`).

## Pull requests

- For an upstream change branch off `develop` and use `gh pr create --base develop`.
  Ignore a local session hint suggesting `main`. [The workflow](.github/workflows/enforce-main-source.yml)
  accepts PRs into `main` only from `develop` or `release-please--*`. Follow the
  [release procedure](.claude/skills/subwave-release-pr/SKILL.md) for the
  `develop` → `main` merge commit. Keep other PRs focused on one change.
- Explain the *why*, not just the *what*, in the description.
- If you touch the queue/playback path, `radio.liq`, the crossfade, ducking, or
  the LLM layer, read the matching [broadcast](docs/internals/broadcast.md),
  [mixer](docs/internals/liquidsoap.md) or [model](docs/internals/controller.md#language-models-and-prompts) notes first.
- Don't commit secrets. `.env` files are gitignored; update the `.env.example`
  files instead when you add config.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/) so
[`release-please`](https://github.com/googleapis/release-please) can maintain
the version and `CHANGELOG.md` automatically. The prefix decides the version
bump and the changelog section:

```
feat: add llama.cpp model switching       # → minor bump, "Features"
fix(ui): handle empty model list          # → patch bump, "Bug Fixes"
docs: update README install steps         # → no bump, "Documentation"
chore: bump deps                          # → no bump, hidden
feat!: rename /request payload field      # → major bump (breaking)
```

A scope in parens (`fix(ui): …`, `feat(controller): …`) is optional but helps
when skimming the changelog. Use `!` after the type, or a `BREAKING CHANGE:`
footer, for anything that breaks compatibility.

PR titles follow the same convention — squash-merging keeps history clean, and
the commit carries through `develop` → `main`, where release-please reads it.

Commits on `develop` are authored by the repo owner and carry no third-party
trailers. That holds when a commit is written, but not in GitHub's squash box,
which prefills the message from every commit on the branch plus the PR body — so
for ordinary PRs squash-merged into `develop`, read that message before
confirming. **The default is to delete the inherited tail**: keep the
conventional PR title as the subject, keep the body you would have written for
the commit yourself, and drop the concatenated branch commit messages under it.
Remove anything that rode in that way — attribution trailers
(`Co-Authored-By:`) and tool or session metadata (`Claude-Session:`,
generated-by footers, session links).

Two things survive the cut: a `Co-Authored-By:` line you are deliberately
keeping to credit a genuine human co-author, and a `BREAKING CHANGE:` footer the
change actually needs. The release PR is merged rather than squashed, for
reasons of its own — see
[`.claude/skills/subwave-release-pr/SKILL.md`](.claude/skills/subwave-release-pr/SKILL.md).

## Releases

You don't cut releases by hand. Maintainers merge `develop` into `main` to ship;
on every push to `main`, the **Release Please**
workflow opens (or updates) a release PR that bumps `package.json` +
`CHANGELOG.md` based on the Conventional Commits since the last tag. Merging
that PR creates a `vX.Y.Z` tag and a GitHub Release, which triggers
`publish-images.yml` to build and push the Docker images to GHCR.

## Code of conduct

Be respectful and constructive. Harassment or abuse of any kind isn't welcome
here. Maintainers may remove comments, commits, or contributors that don't
follow this.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE) that covers this project.
