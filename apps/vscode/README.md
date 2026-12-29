# rattlebell for VS Code

This extension helps you edit `rattlebell.json`, the manifest of a [rattlebell](https://rattlebell.com) package, and runs three commands of `bell` for you.

## What it does

In an open `rattlebell.json`:

- **The keys** complete with their descriptions, and a mistyped key is marked. This part uses the JSON Schema that ships with the extension, and needs no network.
- **Package names** complete from the registry while you type one in a list of dependencies.
- **Version ranges** complete from the published versions, first the one `bell` would take. A version `bell` would hold back shows the reason beside it.
- **A hover** on a dependency shows its description, its platform check, its newest version, and which version the range takes, or why it takes none.
- **Quiet marks** show a range that takes no version, a deprecated version, and a version newer than the one the range takes. A quick fix writes the new range where there is one.

It judges each package by itself, by the rules of `bell`. Whether all dependencies fit together, `bell install` decides.

The Command Palette has three commands:

- `rattlebell: Install the dependencies (bell install)`
- `rattlebell: Add a dependency (bell add)`
- `rattlebell: List the outdated dependencies (bell outdated)`

Each starts `bell` in a terminal you see. They need `bell` on your machine; see [Install the CLI](https://rattlebell.com/docs/install-the-cli).

## The language itself

This extension knows the manifest, not the language. For Rattle sources it recommends the extension `RattleFoundation.rattle`. It works without it: where that extension is absent, a message offers once to show it, and nothing is installed by itself.

## What it sends

For the completion of names and ranges, the hover, and the marks, the extension asks the registry. It does so only for an open `rattlebell.json` on your disk.

It sends names of packages, and nothing else of the file:

- the name of each registry dependency of the open file, and of each entry of its `overrides` that is no path dependency;
- the name of the entry in whose range you ask for a completion, also while that range is empty or half-typed;
- the start of a name you typed, when a completion is asked in it.

Every range stays on your machine. The name of a path dependency is sent only as such a start of a name, while you complete it. While the compiler pin or a release age setting of the file does not read, only a name you are typing is sent. Where the file pins a compiler, the extension also loads the public list of toolchains; that request carries nothing of the file.

The requests go to `https://rattlebell.com`, or to the address in the setting `rattlebell.registry`. They carry no token and follow no redirect to another address. An answer is kept for 5 minutes. While the registry gives none, the extension asks again every 30 seconds, as long as the file is open.

To send nothing, turn off the setting `rattlebell.registryLookups`. The keys still complete, and the commands still work. A workspace can change neither setting.

The extension sends no telemetry.

## What it runs

The extension runs nothing on its own. It starts `bell` only when you call one of the three commands, and `bell` then talks to the registry itself. In a workspace that is not trusted, it starts no program.

The setting `rattlebell.bellPath` names the program. A workspace cannot change it.

## Turn it off

Open the view Extensions, choose rattlebell, and select Disable, for everywhere or for one workspace. Uninstall removes it.

## Issues

[Open an issue](https://github.com/rattlebell/rattlebell/issues/new/choose) for a bug, a question, or an idea.
