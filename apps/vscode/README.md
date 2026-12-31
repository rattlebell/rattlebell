# rattlebell for VS Code

This extension helps you edit `rattlebell.json`, the manifest of a [rattlebell](https://rattlebell.com) package, and run `bell` from the editor: through commands, tasks and Test Explorer, with its findings in Problems.

## What it does

In an open `rattlebell.json`:

- **The keys** complete with their descriptions, and a mistyped key is marked. This part uses the JSON Schema that ships with the extension, and needs no network.
- **Package names** complete from the registry while you type one in a list of dependencies.
- **Version ranges** complete from the published versions, first the one `bell` would take. A version `bell` would hold back shows the reason beside it.
- **A hover** on a dependency shows its description, its platform check, its newest version, and which version the range takes, or why it takes none.
- **Quiet marks** show a range that takes no version, a deprecated version, and a version newer than the one the range takes. A quick fix writes the new range where there is one.

It judges each package by itself, by the rules of `bell`. Whether all dependencies fit together, `bell install` decides.

From the Command Palette, choose a command to run in a visible terminal.

- `rattlebell: Install the dependencies (bell install)`
- `rattlebell: Add a dependency (bell add)`
- `rattlebell: List the outdated dependencies (bell outdated)`
- `rattlebell: Show the dependency tree (bell tree)`
- `rattlebell: Show dependents of a package (bell tree --invert)`
- `rattlebell: Explain a dependency (bell why)`

Put the cursor on a package name or its value in `rattlebell.json`. Choose **Show dependents of a package** to see which packages use it, or **Explain a dependency** to see every chain that leads to it. With no single entry selected, either command asks for a package name. You can also name an indirect dependency there.

From **Tasks: Run Task**, choose rattlebell to build, test, check, prove, lint or check the formatting of a project. The extension offers tasks for each trusted local workspace folder with a `rattlebell.json` at its root. **Tasks: Run Build Task** and **Tasks: Run Test Task** also offer `bell build` and `bell test` for the whole project and for each program. See [Project tasks](https://rattlebell.com/docs/vscode#project-tasks) to set a default or choose one program with `"bin": "serve"`.

From **Tasks: Run Task**, choose **bell build --check** to check the sources of a project or a single program. For Apple silicon, choose the task with **--target aarch64-darwin**. These checks leave earlier executables in place. Use **bell build** before running the new code.

Two project tasks help review contracts. **bell strength --fail-on-loose** needs the proof kit and fails on an unmarked loose contract or an incomplete check. **bell mutate --list** previews the changes a mutation run would try without running a proof. Use the same actions, `"strength --fail-on-loose"` and `"mutate --list"`, in a `rattlebell-project` task in `.vscode/tasks.json`.

On Apple silicon, choose **bell build --target aarch64-darwin** to build natively. Set `rattlebell.macCompilerPath` in your user settings to use a trusted compiler folder or leave it empty for the locked Mac toolchain. A `build`, `build --check` or `test` task in `tasks.json` can set `"release": true` to use release optimizations.

The commands and tasks need `bell` on your machine. See [Install the CLI](https://rattlebell.com/docs/install-the-cli).

## Format the open file

Choose **rattlebell: Format the open file (bell fmt)** in a trusted local project. It sends the current text of a `.rt`, `.rs` or `.antt` file to [bell fmt](https://rattlebell.com/docs/formatting#format-in-an-editor) offline and applies the result as one edit. You can undo it or review it before saving. Your default formatter stays the same.

## Source errors in Problems

Save the files and choose **rattlebell: Check sources in Problems (bell build --check)**. The extension checks the sources in each trusted local project offline with the pinned Linux compiler by default. Choose an error to open the file at that line. This needs no proof kit and leaves built programs in place. Use **bell check** for a proof verdict.

On Apple silicon, set `rattlebell.sourceCheckTarget` to `aarch64-darwin` in your user settings to check the saved sources without Docker. This uses the same `rattlebell.macCompilerPath` setting as native build tasks. Leave the path empty to use the locked Mac toolchain. See [Source errors in Problems](https://rattlebell.com/docs/vscode#source-errors-in-problems).

## Lints in Problems

Save your files and choose **rattlebell: Show project lints in Problems (bell lint)**. The extension runs `bell lint` offline in each trusted local project. Choose a finding in **Problems** to jump to the source. Editing the file clears its findings. Run the command again after saving. See [Lints in Problems](https://rattlebell.com/docs/vscode#lints-in-problems).

## Proofs in Problems

In a trusted workspace, save the files and choose **rattlebell: Show open goals in Problems (bell prove)** to work on a proof. Choose **rattlebell: Check contracts and show results in Problems (bell check)** for a fresh verdict. Both commands need the toolchain and proof kit offline. See [Proofs in Problems](https://rattlebell.com/docs/vscode#proofs-in-problems).

## Contract coverage in Problems

Save the project in a trusted workspace and choose **rattlebell: Show missing and incomplete contracts in Problems (bell docs)**. Jump to a public function that has no clauses or whose inherited contract the compiler could only partly read. The command needs the installed project and compiler offline. It needs no proof kit. See [Contract coverage in Problems](https://rattlebell.com/docs/vscode#contract-coverage-in-problems).

## Contract strength in Problems

In a trusted workspace, save the project and choose **rattlebell: Show loose and open contracts in Problems (bell strength)**. See two outcomes a contract allows for the same inputs or why the compiler could not decide. The command needs the proof kit offline. See [Contract strength in Problems](https://rattlebell.com/docs/vscode#contract-strength-in-problems).

## Surviving changes in Problems

In a trusted workspace, save the project and choose **rattlebell: Show changes the proof accepts in Problems (bell mutate)**. Find behavior your contracts leave open. The command tries small changes on copies of your code and needs the proof kit offline. A run can take a while, and you can cancel it. For a shorter one, choose **rattlebell: Show changes the proof accepts in the open file (bell mutate)**. See [Surviving changes in Problems](https://rattlebell.com/docs/vscode#surviving-changes-in-problems).

## Test Explorer

Save your changes, then choose **rattlebell: Discover tests in Test Explorer (bell test --list)** in a trusted workspace. This builds and lists the tests of each local project. Choose a test, a group or the whole project to run it. Use **Refresh Tests** after adding or renaming tests.

Discovery and test runs use the files on disk and run `bell` offline. Install the project's dependencies and toolchain first. The default profile skips ignored tests. Choose **Run with bell including ignored tests** to include functions marked `#[ignore]` in the selection. Ignored documentation examples stay skipped. Choose **Run with bell using release optimizations** to compile the selection with `bell test --release` and skip ignored tests. See [Test Explorer](https://rattlebell.com/docs/vscode#test-explorer) for the selection rules.

## The language itself

For language features in Rattle sources, the extension recommends `RattleFoundation.rattle`. It works without it: where that extension is absent, a message offers once to show it, and nothing is installed by itself.

## What it sends

For the completion of names and ranges, the hover, and the marks, the extension asks the registry. It does so only for an open `rattlebell.json` on your disk.

It sends names of packages, and nothing else of the file:

- the name of each registry dependency of the open file, and of each entry of its `overrides` that is no path dependency;
- the name of the entry in whose range you ask for a completion, also while that range is empty or half-typed;
- the start of a name you typed, when a completion is asked in it.

Every range stays on your machine. The name of a path dependency is sent only as such a start of a name, while you complete it. While the compiler pin or a release age setting of the file does not read, only a name you are typing is sent. Where the file pins a compiler, the extension also loads the public list of toolchains; that request carries nothing of the file.

The requests go to `https://rattlebell.com`, or to the address in the setting `rattlebell.registry`. They carry no token and follow no redirect to another address. An answer is kept for 5 minutes. While the registry gives none, the extension asks again every 30 seconds, as long as the file is open.

To send nothing, turn off the setting `rattlebell.registryLookups`. The keys still complete, and the commands still work.

The extension sends no telemetry.

## What it runs

The extension starts `bell` only in a trusted workspace, for a command, task or Test Explorer request. Listing tasks starts no program. The dependency commands save any open manifest they need first. Tasks follow the save settings of VS Code. `bell tree` and `bell why` read the local dependency graph offline. Other dependency commands and tasks can contact the registry.

The setting `rattlebell.bellPath` names the program. A workspace cannot change any setting of the extension.

## Turn it off

Open the view Extensions, choose rattlebell, and select Disable, for everywhere or for one workspace. Uninstall removes it.

## Issues

[Open an issue](https://github.com/rattlebell/rattlebell/issues/new/choose) for a bug, a question, or an idea.
