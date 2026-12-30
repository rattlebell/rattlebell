# VS Code

This page explains how to install the extension of rattlebell for VS Code, edit `rattlebell.json`, run project tasks, format a file, find source errors, inspect lints and proofs, and use Test Explorer.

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

## Explore dependencies

After `bell install`, open the Command Palette in a trusted workspace. These commands read the saved manifest and lockfile offline. They run in a visible terminal.

- **Show the dependency tree** runs [`bell tree`](/docs/dependencies#the-whole-tree) from the project.
- **Show dependents of a package** runs [`bell tree --invert`](/docs/dependencies#find-the-packages-that-depend-on-one-package). Follow the branches towards the project to see which packages an update could affect. Shared packages expand once.
- **Explain a dependency** runs [`bell why`](/docs/dependencies#why-a-package-is-in-the-graph) to show every chain from the project to that package.

For either command that needs a package name, put the cursor on the dependency name or its value in `rattlebell.json`. To look up an indirect dependency, move the cursor outside the dependency entries and type its name when prompted.

## Project tasks

Open the folder that holds `rattlebell.json`. In a trusted workspace, choose **Tasks: Run Task** from the Command Palette, then **rattlebell**. Each local workspace folder with a manifest at its root gets its own tasks. Listing them starts no program.

- **Tasks: Run Build Task** and **Tasks: Run Test Task** offer `bell build` and `bell test` for the whole project and for individual programs. The extension takes the root program name from the saved manifest and looks for `bins/<name>/src/main.rt` or `main.rs` on disk.
- [`bell build --check`](/docs/building#check-the-sources-without-building-a-program) checks sources for the project or a single program. Find it under **Tasks: Run Task**. The command leaves earlier executables in place, so run a build before starting the changed program.
- `bell check` gives a proof verdict. `bell prove` shows the goals still open.
- `bell lint` shows the lints of the compiler. `bell fmt --check` checks the formatting without rewriting a file.
- [`bell strength --fail-on-loose`](/docs/contract-strength) checks public contracts with the proof kit. The task fails for an unmarked loose contract or an incomplete check. Use this task in a build that depends on a complete check.
- [`bell mutate --list`](/docs/mutating#preview-the-changes) previews the changes the compiler can read without a proof kit. It tries no change. Run `bell mutate` in the terminal to find out which changes survive.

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

To [build one program](/docs/building#build-one-program), add `"bin": "serve"` to that task. For the [tests of the program](/docs/testing#choose-the-tests), add a task like this to the list:

```json
{
  "type": "rattlebell-project",
  "label": "Test serve",
  "action": "test",
  "bin": "serve",
  "group": "test"
}
```

Choose the name from [bell run --list](/docs/running#listing-scripts-and-programs), even if a script has the same name. The task runs `bell test --bin serve` in that project. The actions `build`, `build --check` and `test` take `bin`. Leave it out to keep the whole project.

Add `"release": true` to any of these three tasks to use [release mode](/docs/building#development-and-release). Both `build` and `build --check` take `target`. Without it, a task uses `x86_64-linux` on every machine. The `rattlebell.sourceCheckTarget` setting applies only to the command in Problems.

### Build for Apple silicon

In the arm64 edition of VS Code on a Mac with Apple silicon, **Tasks: Run Build Task** also offers **bell build --target aarch64-darwin** for the project and for each program. Follow [Build natively on a Mac](/docs/building#build-natively-on-a-mac) to install a toolchain. For an optimized build of one program, add this task to the list in `.vscode/tasks.json`.

```json
{
  "type": "rattlebell-project",
  "label": "Mac release",
  "action": "build",
  "target": "aarch64-darwin",
  "release": true,
  "bin": "serve",
  "group": "build"
}
```

The program goes to `.rattlebell/release/aarch64-darwin/serve`. To check the same program for Apple silicon without writing the executable, change the action to `"build --check"` and leave out `group`, or choose **bell build --check --target aarch64-darwin --bin serve** under **Tasks: Run Task** for development mode. A native build carries no proof. Tests and proof commands still use the Linux toolchain.

To use [a compiler from a folder](/docs/building#with-a-compiler-from-a-folder), set `rattlebell.macCompilerPath` in your **user settings** to the absolute path of a compiler folder you trust. Use a full path such as `/Users/me/tools/rattle-aarch64-macos`, without `~` or variables. The setting applies to every build task and [source check](#source-errors-in-problems) targeting `aarch64-darwin` on this machine. Leave it empty to use the project's locked Mac toolchain. A workspace cannot set the compiler path.

## Format the open file

Open the folder that holds `rattlebell.json` in a trusted workspace. With a `.rt`, `.rs` or `.antt` file active, choose **rattlebell: Format the open file (bell fmt)** in the Command Palette. You can leave your edits unsaved.

The extension passes the text to [bell fmt --stdin](/docs/formatting#format-in-an-editor) offline, using the [toolchain of the project](/docs/toolchains). Install the toolchain first. The result is one edit. Review it, undo it or save it as usual.

If you edit the file while the formatter runs, cancel the command or get an error, the extension leaves your text alone. The command keeps your default formatter and your format-on-save settings as they are.

## Source errors in Problems

By default, the extension uses the locked `x86_64-linux` compiler. Run `bell install` and [bell fetch --build-only](/docs/offline#prepare-for-offline-builds-and-tests) before you go offline. Save the files and choose **rattlebell: Check sources in Problems (bell build --check)** in the Command Palette.

The extension runs [bell build --check](/docs/building#check-the-sources-without-building-a-program) offline in each trusted local workspace folder with a `rattlebell.json` at its root. This checks the types of the saved sources, leaves built programs untouched and needs no proof kit. For the proof verdict use [bell check](#proofs-in-problems).

Choose a source error in **Problems** to jump to the line. Look under **bell build --check** in **Output** for the suggested fix and errors in dependencies. Editing a file clears its errors. After saving, run the command again to replace the source errors without clearing lints or proof results.

### Check sources on Apple silicon

To check the saved sources without Docker, choose `aarch64-darwin` for `rattlebell.sourceCheckTarget` in your **user settings**. Run `bell install` and prepare the [Mac compiler](/docs/building#build-natively-on-a-mac) first. Leave `rattlebell.macCompilerPath` empty to use the locked Mac compiler, or give it the absolute path of a compiler folder you trust.

```json
{
  "rattlebell.sourceCheckTarget": "aarch64-darwin",
  "rattlebell.macCompilerPath": "/Users/me/tools/rattle-aarch64-macos"
}
```

These settings apply to the machine. A workspace cannot choose them. Changing either clears earlier source errors without starting a compiler. Run **Check sources in Problems** again to check with the new settings. The target setting leaves build tasks, tests, lints and proof commands unchanged.

## Lints in Problems

Save your files and choose **rattlebell: Show project lints in Problems (bell lint)** in the Command Palette. This runs [bell lint](/docs/linting) offline in each trusted local workspace folder with a `rattlebell.json` at its root. Install the dependencies and [toolchain](/docs/offline) first.

In **Problems**, choose a finding from `bell lint` to jump to its source. A lint on a contract or one the project denies appears as an error. Other code lints appear as warnings. The message includes the suggestion when the compiler gives one.

If the project fails to compile, choose a compiler error in **Problems** to jump to the rejected source. The **bell lint** output channel keeps the command error and suggested fix. It also shows findings without a location in the project, including errors in dependencies. You still see findings from the other projects.

Editing a file clears its findings. Opening, editing or saving a file starts no lint run. Run the command again after saving to replace the results for all projects.

## Proofs in Problems

Open a trusted local folder with `rattlebell.json` at its root, run `bell install` and make sure the [toolchain and its proof kit are available offline](/docs/offline). Save the files you want to check. The Command Palette offers two commands.

- **rattlebell: Show open goals in Problems (bell prove)** tries the [proof](/docs/proving) as you work on it. When available, a goal shows the names of the facts known at that point and values the proof cannot rule out. A real execution might never reach those values. Use `bell prove --verbose` in the terminal for the full details.
- **rattlebell: Check contracts and show results in Problems (bell check)** runs a [fresh check](/docs/checking). Use it for the verdict after working on the goals.

Both commands run offline in each local project. Choose an open goal or a rejected source in **Problems** to jump to the reported line. Look in **Output** under **bell proofs** for findings in dependencies, assumptions, incomplete reports and errors without a project location. A dependency can have a file at the very same path as one in your project.

A completed run replaces the previous proof results and keeps the lints. Editing a file clears its results. Save it and run the command again when ready. The extension starts no proof on its own.

## Contract coverage in Problems

Save your files and choose **rattlebell: Show missing and incomplete contracts in Problems (bell docs)**. The extension runs [bell docs --contract-coverage](/docs/documenting#check-contract-coverage) offline in each trusted local project. Install the project and run [bell fetch --build-only](/docs/offline#prepare-for-offline-builds-and-tests) before you go offline. This command uses the Linux compiler and needs no proof kit.

- Choose **missing-contract** to go to a public function with no clauses. A mark such as `total` alone still leaves a gap.
- Choose **incomplete-contract** to inspect a function whose inherited clauses the compiler could only partly read.
- If the project offers no public functions or a finding has no local file, see **bell docs --contract-coverage** in **Output**.

Editing a file clears its warnings. Run the command again after saving. Lints, proofs and contract strength keep their own results. To check whether functions meet their contracts, use [bell check](#proofs-in-problems).

## Contract strength in Problems

Save the project and choose **rattlebell: Show loose and open contracts in Problems (bell strength)**. This runs [bell strength](/docs/contract-strength) offline in each trusted local project. Install its dependencies, compiler 0.1.0-preview.4 or newer and the [proof kit](/docs/toolchains#proof-kits) first.

- A loose contract shows the inputs and two outcomes a caller has to allow. The extension skips choices you [marked as deliberate](/docs/contract-strength#read-the-answers).
- An open question shows why the compiler could not decide.
- If the compiler found no public function to check, see **bell strength** in **Output**.

Choose a warning to jump to the function. Editing the file clears its results. Save and run the command again for a new report. Results from lints and proofs stay in their own collections. Run [bell check](/docs/checking) to verify that the code keeps its promises.

## Surviving changes in Problems

Save the project and choose **rattlebell: Show changes the proof accepts in Problems (bell mutate)**. This runs [bell mutate](/docs/mutating) offline in each trusted local project. It makes small changes to copies of your functions and proves each one. Install the dependencies, the compiler and its [proof kit](/docs/toolchains#proof-kits) first, and make sure [bell prove](#proofs-in-problems) shows no open goal.

- Choose **survived-mutation** to go to a change the proof accepts. Either the contract leaves that behavior open or the change alters none. [Look closer at a survivor](/docs/mutating#look-closer-at-a-survivor) before you change the contract.
- Choose **undecided-mutation** to see why a build or proof ended without an answer.
- If changes were left untried, none compiled or there was nothing to change, see **bell mutate** in **Output**.

A run proves many versions of your code and can take up to 30 minutes for each project. You can cancel it in its notification, which drops what it found so far. For a shorter run, [choose functions](/docs/mutating#choose-the-functions) in the terminal. Editing a file clears its results. Lints, proofs, coverage and contract strength keep their own.

## Test Explorer

1. Open a trusted folder with `rattlebell.json` at its root. Use a version of `bell` with [test listing](/docs/testing#choose-the-tests). Run `bell install` and make sure the [toolchain is available offline](/docs/offline).
2. Save your changes. In the Command Palette, choose **rattlebell: Discover tests in Test Explorer (bell test --list)**. This builds and lists the tests in each local project without running them. Opening a folder by itself starts no test discovery.
3. In Test Explorer, run a project, group or individual test. A failed assertion links to its source when the compiler gives a location in the project. If the project no longer compiles, the test run links to the first compiler error with a location in the project. If the failure is in a dependency, the message names that package and any source location within it. Use **Rerun Failed Tests** to try the failures again.

Discovery and runs use the files on disk and call `bell test` with `--offline`. The tests themselves run project code. Use **Refresh Tests** to pick up a new, renamed or removed test. After reopening the workspace, run the discovery command again.

**Run with bell** skips ignored tests by default. To run functions marked `#[ignore]` alongside the other tests in your selection, choose the **Run with bell including ignored tests** profile. This uses [`--include-ignored`](/docs/testing#choose-the-tests). Ignored documentation examples stay skipped in every profile.

To run the same selection with the optimizations of a release build, choose **Run with bell using release optimizations**. This profile uses [`bell test --release`](/docs/testing#choose-the-tests) and skips ignored tests. Discovery still uses `bell test --list` in development mode.

The library and its internal crates share `--lib`. Where several have a function with the same full name, `--exact` runs them together. They appear as one item with the crates listed beside it. Programs and test files each get a separate group.

A documentation example uses its full name as a text filter. If that would also run a different example, the extension asks you to run the Documentation group together.

## The language Rattle

For language features in Rattle sources, install `RattleFoundation.rattle`. Each works without the other.

## Without an extension

The setting `json.schemas` of VS Code stays the way to complete the keys of `rattlebell.json` with no extension: see [Completion in an editor](/docs/manifest#completion-in-an-editor).
