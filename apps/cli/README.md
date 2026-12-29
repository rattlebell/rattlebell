# rattlebell

rattlebell is the package manager and registry of the language Rattle. Its command `bell` creates a project, installs its dependencies from the registry, builds it with the Rattle compiler, and publishes it.

## Install

```sh
curl -fsSL https://rattlebell.com/install | sh
```

Or with Homebrew, or, on Windows too, with npm and Node.js 22.15 or newer:

```sh
brew install rattlebell/rattlebell/rattlebell
npm install --global rattlebell
```

Or as [one file](https://rattlebell.com/docs/install-the-cli#standalone-binary) for Linux, macOS, and Windows, which needs no Node.js.

Each gives the commands `bell`, `b`, and `rattlebell`, which are the same. On Windows, the compiler runs in Docker or in WSL2; [Windows](https://rattlebell.com/docs/windows) shows both ways.

## Commands

The [commands reference](https://rattlebell.com/docs/commands) describes every command with its options.

`bell --help` prints the commands with the global options and the environment variables, and `bell <command> --help` the usage of one.

## Changelog

[CHANGELOG.md](https://github.com/rattlebell/rattlebell/blob/main/apps/cli/CHANGELOG.md) lists what changed in each release.

## Website

[rattlebell.com](https://rattlebell.com): the registry and the docs.
