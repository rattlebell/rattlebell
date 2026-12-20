# Getting started

This page explains what rattlebell is and walks through a first project, from `bell init` to `bell publish`.

rattlebell is a security-first package manager and registry for the language Rattle. Its command line is `bell`, and its registry is `https://rattlebell.com`. What security-first covers, and what it does not, is gathered in [Security](/docs/security).

## A first project

1. [Install the CLI](/docs/install-the-cli), which gives you the command `bell`.
2. Create `rattlebell.json` in the folder of your project with `bell init`. See [Manifest](/docs/manifest).
3. Add a dependency with `bell add <name>`, which writes it to `rattlebell.json` and installs it. See [Dependencies](/docs/dependencies).
4. Resolve all dependencies, write `rattlebell.lock`, and link each package into the project with `bell install`. See [Installing](/docs/installing) and [Lockfile](/docs/lockfile).
5. Build the project and its dependencies with `bell build`. See [Building](/docs/building).
6. Log in to the registry with `bell login`. See [Logging in](/docs/logging-in).
7. Publish the package with `bell publish`. See [Publishing](/docs/publishing).

```sh
bell init
bell add file_path
bell install
bell build
bell login
bell publish
```

Every command with its options is listed in [Commands](/docs/commands).

## For AI agents

These docs are also served as one plain text index at [/llms.txt](/llms.txt), and as the agent skill `rattlebell` at [/skills/rattlebell/SKILL.md](/skills/rattlebell/SKILL.md). Every error of `bell` carries a ready prompt that names the fix; see [Errors](/docs/errors). With `--json`, every command prints its events and its outcome as JSON for a script or an agent to read; see [JSON output](/docs/json-output).
