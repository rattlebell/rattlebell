# VS Code

This page explains how to try the extension of rattlebell for VS Code, which helps you edit `rattlebell.json`.

[Its README](https://github.com/rattlebell/rattlebell/blob/main/apps/vscode/README.md) says what it shows, what it sends to the registry, and how you turn that off.

## Get the extension

The extension is in no store yet, neither the Visual Studio Marketplace nor Open VSX. You install it from a file, `rattlebell-vscode.vsix`, and there are two ways to get it.

**Download it.** Sign in to GitHub, open the newest successful [run of Publish CLI](https://github.com/rattlebell/rattlebell/actions/workflows/publish-cli.yml?query=is%3Asuccess), and download the artifact `rattlebell-vscode`. It is a zip archive with the file in it. GitHub deletes an artifact after some time, so take a recent run.

**Build it.** In a checkout of [the repository](https://github.com/rattlebell/rattlebell), with the Node.js and the pnpm its `.tool-versions` pins:

```sh
pnpm install
pnpm --filter rattlebell-vscode run package
```

The file is then `apps/vscode/dist/rattlebell-vscode.vsix`.

## Install it

```sh
code --install-extension rattlebell-vscode.vsix
```

Or open the view Extensions in VS Code, and choose "Install from VSIX..." in its menu. An extension installed from a file does not update itself: install a newer file over it.

The id of the extension is `rattlebell.rattlebell`. An older file has the id `rattlebell.rattlebell-vscode`, and VS Code runs both beside each other. Where `code --list-extensions` names both, remove the older one:

```sh
code --uninstall-extension rattlebell.rattlebell-vscode
```

## The language Rattle

The extension knows the manifest alone. For the Rattle sources, install `RattleFoundation.rattle`. Each works without the other.

## Without an extension

The setting `json.schemas` of VS Code stays the way to complete the keys of `rattlebell.json` with no extension: see [Completion in an editor](/docs/manifest#completion-in-an-editor).
