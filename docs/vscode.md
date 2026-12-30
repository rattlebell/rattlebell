# VS Code

This page explains how to install the extension of rattlebell for VS Code, which helps you edit `rattlebell.json`.

[Its README](https://github.com/rattlebell/rattlebell/blob/main/apps/vscode/README.md) says what it shows, what it sends to the registry, and how you turn that off.

## Install it

The extension is in the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=rattlebell.rattlebell). Open the view Extensions in VS Code, search for rattlebell, and choose Install. Or run:

```sh
code --install-extension rattlebell.rattlebell
```

From then on, VS Code updates it by itself.

## Install it from a file

An editor that does not read the Marketplace takes the extension from a file, `rattlebell-vscode.vsix`, since it is not in Open VSX yet. There are two ways to get the file.

**Download it.** Sign in to GitHub and open the newest [run of Publish VS Code extension](https://github.com/rattlebell/rattlebell/actions/workflows/publish-vscode.yml) whose job `publish to the Visual Studio Marketplace` passed, even if the run as a whole failed. Its artifact `rattlebell-vscode` is a zip archive with the file in it, the very one the Marketplace took. GitHub deletes an artifact after some time; when it is gone, build the file.

**Build it.** In a checkout of [the repository](https://github.com/rattlebell/rattlebell), with the Node.js and the pnpm its `.tool-versions` pins:

```sh
pnpm install
pnpm --filter rattlebell-vscode run package
```

The file is then `apps/vscode/dist/rattlebell-vscode.vsix`.

To install the file, open the view Extensions and choose "Install from VSIX..." in its menu. With VS Code, this command does the same:

```sh
code --install-extension rattlebell-vscode.vsix
```

An extension installed from a file does not update itself: install a newer file over it.

## If you installed an earlier file

The id of the extension is `rattlebell.rattlebell`. An older file has the id `rattlebell.rattlebell-vscode`, and VS Code runs both beside each other, wherever the new one comes from. Where `code --list-extensions` names both, remove the older one:

```sh
code --uninstall-extension rattlebell.rattlebell-vscode
```

## Project tasks

Open the folder that holds `rattlebell.json`. In a trusted workspace, choose **Tasks: Run Task** from the Command Palette, then **rattlebell**. Each local workspace folder with a manifest at its root gets its own tasks. Listing them starts no program.

- `bell build` and `bell test` also appear under **Tasks: Run Build Task** and **Tasks: Run Test Task**.
- `bell check` gives a proof verdict. `bell prove` shows the goals still open.
- `bell lint` shows the lints of the compiler. `bell fmt --check` checks the formatting without rewriting a file.

The tasks run in the folder of the project and read the files on disk. Save your changes first if VS Code does not save before a task. [Install the CLI](/docs/install-the-cli) and set `rattlebell.bellPath` in your user settings if `bell` is outside your path.

To make `bell build` the default build task, put this in the project's `.vscode/tasks.json`. If you already have tasks, add the entry to the existing list.

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "type": "rattlebell-project",
      "action": "build",
      "group": { "kind": "build", "isDefault": true }
    }
  ]
}
```

## The language Rattle

The extension knows the manifest alone. For the Rattle sources, install `RattleFoundation.rattle`. Each works without the other.

## Without an extension

The setting `json.schemas` of VS Code stays the way to complete the keys of `rattlebell.json` with no extension: see [Completion in an editor](/docs/manifest#completion-in-an-editor).
