# rattlebell

_Hear what's coming._

rattlebell is a security-first package manager and registry for the language Rattle. Its command line is `bell` (or `b` for short), and its registry is [rattlebell.com](https://rattlebell.com).

## Install

```sh
curl -fsSL https://rattlebell.com/install | sh
```

On Windows, in PowerShell: `irm https://rattlebell.com/install.ps1 | iex`

Or with Homebrew, or with npm and Node.js 22.15 or newer:

```sh
brew install rattlebell/rattlebell/rattlebell
npm install --global rattlebell
```

Each gives the commands `bell`, `b`, and `rattlebell`, which are the same. [Install the CLI](https://rattlebell.com/docs/install-the-cli) shows every way, and [Getting started](https://rattlebell.com/docs/getting-started) the first project.

## What this repository is

The source of `bell`, the command line of rattlebell, and of what stands around it: the packages it is built from, the platform checker, the job that publishes the proof kits, the examples, and the docs. All of it is open source under the Apache License 2.0. This is also the one public spot for issues, questions, and ideas.

The registry behind [rattlebell.com](https://rattlebell.com), its API and its website, is not open source.

## What is where

| Folder                   | What it holds                                                     |
| ------------------------ | ----------------------------------------------------------------- |
| `apps/cli`               | the command `bell`, published to npm as `rattlebell`              |
| `apps/checker`           | the platform checker: proves one published version                |
| `apps/kit-publisher`     | the hourly job that publishes the proof kits as GitHub releases   |
| `packages/contract`      | the formats that cross a boundary, and the client of the registry |
| `packages/resolver`      | the search for dependency versions, for `bell` and the registry   |
| `packages/proof-system`  | the interface to what proves, builds, and reads a project         |
| `packages/archive`       | the tarballs of packages: pack, inspect, unpack                   |
| `packages/child-process` | the runner of a child process, for every app                      |
| `packages/release`       | the release of an app: its bundle, its notices, its release tag   |
| `examples`               | three small packages of Rattle source                             |
| `docs`                   | the pages of [rattlebell.com/docs](https://rattlebell.com/docs)   |

The repository is a pnpm workspace, and `.tool-versions` pins its Node.js and its pnpm. `pnpm install` installs it, and `pnpm run check` runs `format:check`, `lint`, `typecheck`, and `test`.

## An honest note

rattlebell is in beta. Feature releases can break things, bugs happen, and security, the reason this project exists, is not yet proven in the wild. Try it, break it, tell us.

## Tell us

[Open an issue](https://github.com/rattlebell/rattlebell/issues/new) for a bug, a question, or an idea. For a bug, three things help most:

- the output of `bell --version`;
- the command you ran;
- the error as `bell` printed it: every error carries a `code`, a `message`, and a `fix`.

Found a vulnerability? Please do not open a public issue. Report it in private through [Security → Report a vulnerability](https://github.com/rattlebell/rattlebell/security/advisories/new), as [SECURITY.md](SECURITY.md) describes.

Contributions come as issues and pull requests; [CONTRIBUTING.md](CONTRIBUTING.md) says how.

## Links

- [Website](https://rattlebell.com)
- [Docs](https://rattlebell.com/docs), from the first project to the first publish
- [Security](https://rattlebell.com/docs/security), the defaults and what they protect against
- [Roadmap](https://rattlebell.com/roadmap)
- [llms.txt](https://rattlebell.com/llms.txt), the docs for an AI agent

## License

Everything in this repository is licensed under the Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE).

---

An independent project, helping Rattle from Anthropic flourish. Not affiliated with or endorsed by Anthropic.
