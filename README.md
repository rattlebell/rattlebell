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
[![License](https://img.shields.io/github/license/rattlebell/rattlebell?color=4a5863)](LICENSE)

<!-- Discussions joins this row once they are switched on for the repository. -->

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
- **A new version waits 72 hours, unless it closes a security advisory.** That leaves time to notice one pushed with a stolen account, and a security fix still installs at once. [Minimum release age →](https://rattlebell.com/docs/dependencies#minimum-release-age)
- **Programs run without a compiler.** `bell x` downloads the program the proof ended with, checks it, and starts it, on x86-64 Linux by itself, and on a Mac and on Windows in Docker. [Published programs →](https://rattlebell.com/docs/published-programs)
- **Every package is pinned by its hash.** The lockfile holds the SHA-256 of each one, and `bell` unpacks nothing that does not match. [Lockfile →](https://rattlebell.com/docs/lockfile)

All of this is on by default.

## Install

On macOS and Linux, with nothing else on the machine:

```sh
curl -fsSL https://rattlebell.com/install | sh
```

Or with the package manager you use, on Windows with npm:

```sh
brew install rattlebell/rattlebell/rattlebell
npm install --global rattlebell
pnpm add --global rattlebell
bun add --global rattlebell
```

Each gives the commands `bell`, `b`, and `rattlebell`, which are the same. From npm, the package needs Node.js 22.15 or newer, but does not run on Node.js 23. [Install the CLI](https://rattlebell.com/docs/install-the-cli) has the updates and the shell completion, and [Windows](https://rattlebell.com/docs/windows) the way to a proof there.

An extension for VS Code helps to edit `rattlebell.json`. It is in the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=rattlebell.rattlebell) and in [Open VSX](https://open-vsx.org/extension/rattlebell/rattlebell); [VS Code](https://rattlebell.com/docs/vscode) says how to install it.

## Quickstart

Run a program someone published, with no project. `bell` shows what it is about to run and asks once:

```sh
bell x ratwc README.md
```

Or start a project of your own, in an empty folder named `answer`:

```console
$ bell init
  ✓ Created the project answer 0.1.0
    Compiler rattle-foundation@0.1.0-preview.4
```

Write a function of your own, with its contract, into `src/lib.rt`:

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

For Claude Code, `/plugin marketplace add rattlebell/rattlebell` and then `/plugin install rattlebell@rattlebell` bring the skill that drives `bell` and the MCP server of the registry; see [For AI agents](https://rattlebell.com/docs/getting-started#for-ai-agents).

## How a version earns its proof

```mermaid
flowchart TD
    publish["<b>bell publish</b><br>sends a version"]
    prove["<b>The registry</b><br>proves it"]
    wait["<b>72 hours</b><br>from the publish,<br>none for a security fix"]
    install["<b>bell install</b><br>pins its hash"]
    held["<b>Held back</b><br>until a project<br>names it"]

    publish --> prove
    prove -- proved --> wait --> install
    prove -- "refused, uncheckable,<br>or undecided" --> held
```

Proved means that the code keeps the contracts it states. Whether they are the ones you need, nobody reviews: see [what rattlebell does not check](https://rattlebell.com/docs/security#what-rattlebell-does-not-check).

## How it compares

As of 28 December 2026, with the rows where rattlebell is behind. Something here is wrong or out of date? [Tell us](https://github.com/rattlebell/rattlebell/issues/new/choose).

✅ yes · 🟡 partial · ❌ no, and for the proofs 💯 perfect · 👍 good · 👎 weak

|                                            | rattlebell | Rattlery | Maraca | Rattle Registry | RattleRack |
| ------------------------------------------ | :--------: | :------: | :----: | :-------------: | :--------: |
| Registry proves packages itself            |     💯     |    👍    |   👍   |       👎        |     💯     |
| Refuses unproved versions by default       |     ✅     |    🟡    |   🟡   |       ❌        |     ✅     |
| Waiting time for new versions              |     ✅     |    ❌    |   🟡   |       ❌        |     ❌     |
| Runs published programs without a compiler |     ✅     |    ❌    |   ❌   |       ❌        |     ❌     |
| Packages listed                            |     94     |   191    | 3,461  |       144       |     34     |
| Works in a Bazel project                   |     ❌     |    ✅    |   ✅   |       ✅        |     🟡     |
| Security advisories                        |     ❌     |    ✅    |   ❌   |       ❌        |     🟡     |

<!--
The packages listed, as read on 28 December 2026: the package pages in https://rattlebell.com/sitemap.xml, the home pages of https://rattlery.dev and https://maraca.dev, and the entries of https://rattlerack.com/cans. The count of Rattle Registry has no source here yet.
-->

## What this repository is

The source of `bell`, the command line of rattlebell, and of what stands around it: the packages it is built from, the platform checker, the job that publishes the proof kits, the extension for VS Code, the examples, and the docs. All of it is open source under the Apache License 2.0. This is also the one public spot for issues, questions, and ideas.

The registry behind [rattlebell.com](https://rattlebell.com), its API and its website, is not open source.

## Contributing

[Open an issue](https://github.com/rattlebell/rattlebell/issues/new/choose) for a bug, a question, or an idea. Contributions come as issues and pull requests; [CONTRIBUTING.md](CONTRIBUTING.md) says how, from the setup to [what is where](CONTRIBUTING.md#what-is-where).

## Security

Found a vulnerability? Please do not open a public issue. Report it in private through [Security → Report a vulnerability](https://github.com/rattlebell/rattlebell/security/advisories/new), as [SECURITY.md](SECURITY.md) describes.

## License

Everything in this repository is licensed under the Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE).

---

An independent project, helping Rattle from Anthropic flourish. Not affiliated with or endorsed by Anthropic.
