<div align="center">

<h1>
  <a href="https://rattlebell.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
      <img src=".github/assets/logo-light.svg" alt="rattlebell" width="440">
    </picture>
  </a>
</h1>

_Hear what's coming._

A security-first package manager and registry for the language Rattle, which proves every version itself.

[![npm version](https://img.shields.io/npm/v/rattlebell?label=npm&color=9c4325)](https://www.npmjs.com/package/rattlebell)
[![CI](https://github.com/rattlebell/rattlebell/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rattlebell/rattlebell/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/rattlebell/rattlebell?color=4a5863)](LICENSE)

[Docs](https://rattlebell.com/docs) &nbsp;•&nbsp;
[Packages](https://rattlebell.com/packages) &nbsp;•&nbsp;
[Changelog](https://rattlebell.com/changelog) &nbsp;•&nbsp;
[Roadmap](https://rattlebell.com/roadmap) &nbsp;•&nbsp;
[Security](https://rattlebell.com/docs/security)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/terminal-dark.svg">
  <img
    src=".github/assets/terminal-light.svg"
    alt="A terminal: bell add refuses version 0.1.0 of a package because the platform has not checked it, then adds the proved version 0.1.1, and bell check proves the project."
    width="640"
  >
</picture>

<sub>What the real <code>bell</code> prints, drawn by <a href="apps/cli/terminal-picture">a script</a>. Long waits are shortened.</sub>

</div>

## Why rattlebell

- **The registry proves every version itself.** It builds each new version and checks its proofs in a container of its own. What the publisher says about them counts for nothing. [How a check works →](https://rattlebell.com/docs/platform-checks)
- **A new version waits 72 hours.** Until then no install takes it, so there is time to notice one pushed with a stolen account. [Minimum release age →](https://rattlebell.com/docs/dependencies#minimum-release-age)
- **Programs run without a compiler.** On x86-64 Linux, `bell x` downloads the program the proof ended with, checks it, and starts it. [Published programs →](https://rattlebell.com/docs/published-programs)
- **Every package is pinned by its hash.** The lockfile holds the SHA-256 of each one, and `bell` unpacks nothing that does not match. [Lockfile →](https://rattlebell.com/docs/lockfile)

All of this is on by default.

## Install

On macOS and Linux, with nothing else on the machine:

```sh
curl -fsSL https://rattlebell.com/install | sh
```

Or with the package manager you use:

```sh
brew install rattlebell/rattlebell/rattlebell
npm install --global rattlebell
pnpm add --global rattlebell
bun add --global rattlebell
```

Each gives the commands `bell`, `b`, and `rattlebell`, which are the same. From npm, the package needs Node.js 22.15 or newer, but does not run on Node.js 23. [Install the CLI](https://rattlebell.com/docs/install-the-cli) has the updates and the shell completion.

## Quickstart

Run a program someone published, with no project. `bell` shows what it is about to run and asks once:

```sh
bell x ratwc README.md
```

Or start a project of your own, in an empty folder named `answer`:

```console
$ bell init
  ✓ Created rattlebell.json for answer 0.1.0
    Compiler rattle-foundation@0.1.0-preview.4
```

Write a function with a contract into `src/lib.rt`:

```rust
pub fn answer() -> u8
    ensures { result ≡ 42 }
{
    42
}
```

Then add a package, build, and prove:

```console
$ bell add bell_example_greeting
  ✓ Added bell_example_greeting   ^0.1.1, locked at 0.1.1

$ bell build
  ✓ Built answer for development   0.3 s

$ bell prove --default-tactic
  ✓ No goal open

$ bell check
  ◆ Every contract holds

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    2 of 2 packages proved
```

The output is shortened to its results. The compiler runs on x86-64 Linux with AVX2 and Python 3.11 or later, and in Docker elsewhere; [Where the compiler runs](https://rattlebell.com/docs/building#where-the-compiler-runs) names the limits. `bell` downloads it by itself, and it takes about 3.5 GB. [Getting started](https://rattlebell.com/docs/getting-started) goes on to the first publish, and an AI agent reads [llms.txt](https://rattlebell.com/llms.txt).

## How a version earns its proof

```mermaid
flowchart TD
    publish["<b>bell publish</b><br>The version is fixed, its number never used again"]
    prove["<b>The registry builds and proves it</b><br>in a container of its own, with every version below it"]
    verdict{"Verdict"}
    wait["<b>72 hours</b><br>Time to notice a stolen account"]
    install["<b>bell install takes it</b><br>and pins its hash in the lockfile"]
    held["<b>Held back</b><br>A project takes it only by naming it"]

    publish --> prove --> verdict
    verdict -- proved --> wait --> install
    verdict -- "refused, uncheckable,<br>or undecided" --> held
```

Proved means that the code keeps the contracts it states. Whether they are the ones you need, nobody reviews: see [what rattlebell does not check](https://rattlebell.com/docs/security#what-rattlebell-does-not-check).

## How it compares

As of 28 December 2026, with the rows where rattlebell is behind. Something here is wrong or out of date? [Tell us](https://github.com/rattlebell/rattlebell/issues/new).

|                                            | rattlebell | Rattlery | Maraca  | Rattle Registry | RattleRack |
| ------------------------------------------ | ---------- | -------- | ------- | --------------- | ---------- |
| Registry proves packages itself            | Perfect    | Good     | Good    | Weak            | Perfect    |
| Refuses unproved versions by default       | Yes        | Partial  | Partial | No              | Yes        |
| Waiting time for new versions              | Yes        | No       | Partial | No              | No         |
| Runs published programs without a compiler | Yes        | No       | No      | No              | No         |
| Packages listed                            | 94         | 191      | 3,461   | 144             | 34         |
| Works in a Bazel project                   | No         | Yes      | Yes     | Yes             | Partial    |
| Security advisories                        | No         | Yes      | No      | No              | Partial    |

## An honest note

rattlebell is in beta. Feature releases can break things, bugs happen, and security, the reason this project exists, is not yet proven in the wild. Try it, break it, tell us.

## What this repository is

The source of `bell`, the command line of rattlebell, and of what stands around it: the packages it is built from, the platform checker, the job that publishes the proof kits, the examples, and the docs. All of it is open source under the Apache License 2.0. This is also the one public spot for issues, questions, and ideas.

The registry behind [rattlebell.com](https://rattlebell.com), its API and its website, is not open source.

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

## Contributing

[Open an issue](https://github.com/rattlebell/rattlebell/issues/new) for a bug, a question, or an idea. Contributions come as issues and pull requests; [CONTRIBUTING.md](CONTRIBUTING.md) says how.

## Security

Found a vulnerability? Please do not open a public issue. Report it in private through [Security → Report a vulnerability](https://github.com/rattlebell/rattlebell/security/advisories/new), as [SECURITY.md](SECURITY.md) describes.

## License

Everything in this repository is licensed under the Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE).

---

An independent project, helping Rattle from Anthropic flourish. Not affiliated with or endorsed by Anthropic.
