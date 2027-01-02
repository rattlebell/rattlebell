# Contributing

A bug report, an idea, a better sentence in the docs, or a change of the code: each is welcome.

## Issues

[Open an issue](https://github.com/rattlebell/rattlebell/issues/new/choose) for a bug, an idea, or a question. Each has a form that asks for what helps most.

A vulnerability is no issue: [SECURITY.md](SECURITY.md) says how to report it in private.

Looking for something to do? An issue with the label [good first issue](https://github.com/rattlebell/rattlebell/labels/good%20first%20issue) is small and described to the end, and one with [help wanted](https://github.com/rattlebell/rattlebell/labels/help%20wanted) is open to anyone. Say in a comment that you take it. [`.github/labels.json`](.github/labels.json) says what every label means.

## The roadmap

[rattlebell.com/roadmap](https://rattlebell.com/roadmap) shows each issue of a maintainer with the label [roadmap](https://github.com/rattlebell/rattlebell/labels/roadmap), and follows it within minutes. The first paragraph of the issue is its text there, and a task list in it shows as steps done. The first row that fits says where it stands:

| The issue                        | On the page                       |
| -------------------------------- | --------------------------------- |
| is closed as completed           | Shipped                           |
| is closed as not planned         | not shown                         |
| has the label `roadmap: waiting` | Waiting for the Rattle Foundation |
| has an assignee                  | In progress                       |
| has the label `roadmap: next`    | Next                              |
| has none of these                | Later                             |

So assign the issue when you start, and write `Closes #12` in the pull request that ends the work. One in another repository writes `Closes rattlebell/rattlebell#12`. Where a release is still to come, keep the issue open and leave the release as the last step.

## Set up

You need Git, and the Node.js and the pnpm that [`.tool-versions`](.tool-versions) pins; version managers such as mise and asdf read that file. No Rattle toolchain and no Docker is needed. Then three commands take you to a checkout where everything passes:

```sh
git clone https://github.com/rattlebell/rattlebell.git && cd rattlebell
pnpm install
pnpm run check
```

`pnpm run check` runs `format:check`, `lint`, `typecheck`, and `test`, as CI does. `pnpm exec dprint fmt` mends the format.

To run the CLI from the source:

```sh
pnpm --filter rattlebell run build
node apps/cli/dist/bell.mjs --help
```

To build `bell` as one file that brings its own Node.js, for the system you are on, and to compare it with the build above:

```sh
pnpm --filter rattlebell run build:binary
pnpm --filter rattlebell run check:binary
```

The archive lands in `apps/cli/dist-binary`. The executable holds the Node.js that runs the build, which has to come from nodejs.org or be built like it: one that loads Node.js as a shared library, as Homebrew ships it, cannot carry the program. On Windows, `signtool` of the Windows SDK has to be in the `PATH`.

To build the extension for VS Code and start a window of VS Code with it:

```sh
pnpm --filter rattlebell-vscode run build
code --extensionDevelopmentPath="$PWD/apps/vscode/dist/extension"
```

`pnpm --filter rattlebell-vscode run package` packs it into `apps/vscode/dist/rattlebell-vscode.vsix`, and `pnpm --filter rattlebell-vscode run test:start` then tests that file in a real VS Code, which it downloads.

## What is where

The repository is a pnpm workspace.

| Path                            | What it holds                                                     |
| ------------------------------- | ----------------------------------------------------------------- |
| `apps/cli`                      | the command `bell`, published to npm as `rattlebell`              |
| `apps/checker`                  | the platform checker: proves one published version                |
| `apps/kit-publisher`            | the hourly job that publishes the proof kits as GitHub releases   |
| `apps/vscode`                   | the extension for VS Code: helps to edit `rattlebell.json`        |
| `packages/contract`             | the formats that cross a boundary, and the client of the registry |
| `packages/contracts-comparison` | what changed in the contracts between two versions, and its words |
| `packages/resolver`             | the search for dependency versions, and what a range takes        |
| `packages/proof-system`         | the way to prove, build, test, format, and read a project         |
| `packages/archive`              | the tarballs of packages: pack, inspect, unpack                   |
| `packages/child-process`        | the runner of a child process, for every app                      |
| `packages/release`              | the release of an app: bundle, executable, notices, release tag   |
| `examples`                      | three small packages of Rattle source                             |
| `docs`                          | the pages of [rattlebell.com/docs](https://rattlebell.com/docs)   |
| `packaging`                     | the manifests a release writes, and `package.nix`, kept by hand   |
| `flake.nix`                     | `bell` as a package of Nix                                        |
| `plugins/rattlebell`            | the plugin for Claude Code: a skill and the MCP server            |
| `.claude-plugin`                | the marketplace that offers this plugin                           |
| `scripts`                       | the check of the spelling of the name, and the run in WSL2        |
| `.github`                       | the workflows, the forms of issues, and the labels                |

The registry behind [rattlebell.com](https://rattlebell.com), its API and its website, is not open source. An issue about it is welcome here all the same.

## How the parts fit together

```mermaid
flowchart LR
  cli["apps/cli<br>the command bell"]
  checker["apps/checker"]
  kitPublisher["apps/kit-publisher"]
  vscode["apps/vscode"]
  contractsComparison["packages/contracts-comparison"]
  resolver["packages/resolver"]
  proofSystem["packages/proof-system"]
  registry(["the registry"])
  cargoRattle(["cargo-rattle<br>and the formatters"])

  cli --> contractsComparison
  cli --> resolver
  cli --> proofSystem
  checker --> proofSystem
  vscode --> resolver
  vscode -- starts --> cli
  proofSystem -- starts --> cargoRattle
  cli -- HTTP --> registry
  checker -- HTTP --> registry
  kitPublisher -- HTTP --> registry
  vscode -- HTTP --> registry
```

- **`packages/contract` is the ground.** Every app and every package but `child-process` imports it: the schema of `rattlebell.json` and `rattlebell.lock`, the routes of the registry with their client, the error codes, and the catalogue of the commands. What two programs have to agree on stands there once. So do the lexical rules of Rattle and AnTT, in `src/source-text.ts` and `src/logic-text.ts`, for every part that reads such a text: the comparison of contracts, the search for the crates a source uses, and in `apps/cli` the pages of docs, the paths of a function or a type, and the source `bell mutate` changes.
- **`packages/proof-system` hides the tool.** `src/proof-system.ts` says in the terms of rattlebell what it is to prove, build, test, format, and read a project. Only the adapter beside it, `src/cargo-rattle.ts` with its folder `src/cargo-rattle`, knows how `cargo-rattle` and the two formatters, `rattle_format` and `antt fmt`, are called and what they print.
- **`packages/contracts-comparison` needs neither the compiler nor the disk.** It takes the contracts of two versions as values, so a program other than `bell` can compare them by the same rules. The version number the changes ask for and the words of a comparison stand there too, in `src/version-raise.ts` and `src/comparison-text.ts`; what only a terminal needs, such as the marks `was:` and `now:`, stays in `apps/cli/src/output`.
- **A `package.json` names every edge.** A part imports only the parts its own `package.json` lists, by their package name. The lint refuses the rest, and its message says why; `eslint.config.ts` also holds the finer rules, such as which files are pure. The `devDependencies` of a package serve its specs and fixtures alone.

Within `apps/cli/src`, a command in `commands` builds on `lib`, `manifest-import`, `resolve`, `scaffold`, and `toolchain`, which import nothing of `commands`; `manifest-import` reads the project files of other tools for `bell init --from`, and `scaffold` holds the files of a new project. A command returns data, and describes the text of it in the blocks of `output/blocks.ts`. The folder `terminal` alone draws them on the screen. The folder `private-packages` leads each read of a package to the routes of its members or to the public ones, and imports none of the other folders. A command takes its client from `context.registry`, or opens one with `context.registryReading.openClient`, so no read sends the name of a private package to a public route. What changes a package, such as `bell yank`, goes to the routes of `publish`, which answer nobody without a token.

## Add a command

[`why`](apps/cli/src/commands/why.ts) is a small command to read first, together with its spec.

1. **Describe it** in `packages/contract/src/commands.ts`, as an entry of `commandCatalogue`: its summary, its usage, its options, and the page of the docs it links to. The help, the completion of the shell, and the reference of the commands on the website come from this entry, so you write none of them.
2. **Build it** in `apps/cli/src/commands/<name>.ts`. `run` returns the result as data. `blocks` says what a reader sees of it, and it is drawn in two forms, for a person and plain. [ACCESSIBILITY.md](ACCESSIBILITY.md#when-you-change-what-bell-prints) says what both have to hold.
3. **Bind it** with a row in `apps/cli/src/commands/index.ts`. The type check fails while the row is missing.
4. **Give each error a way out.** An error has a `code`, a `message` that says what went wrong, and a `fix` that a person or an AI agent can follow as it stands. The codes stand in `packages/contract/src/errors.ts`. Take one that fits before you add one; a new one also gets its sentence in `docs/errors.md`.
5. **Keep the JSON stable.** `--json` prints the result of `run`, and scripts rely on it: a result may gain a field and never loses or renames one. `docs/json-output.md` describes the fields that need words.
6. **Write the docs**, as a section of the page the entry names. A new page also needs its slug in `docs/src/navigation.ts`, whose spec fails without it.
7. **Write the spec** beside the command, `apps/cli/src/commands/<name>.spec.ts`: each result, each error, and both forms of the text. The helpers stand in `apps/cli/src/testing`.

When you rename a command or an option, the old name keeps working beside the new one, because scripts and [the plugin for Claude Code](#changing-the-plugin-for-claude-code) rely on it. The old name of a command stays as the `alias` of its entry in `commandCatalogue`, or, where that entry has an alias already, as a second entry with the same implementation. The old name of an option stays as a second key in the `options` of its command.

A new key of `rattlebell.json` is more than a command: every `bell` that is out already refuses a key it does not know. Open an issue before you build on one.

## Run the specs of the proof system

The specs of `packages/proof-system` replay recorded output of `cargo-rattle`, so they need no toolchain and take seconds:

```sh
pnpm --filter @rattlebell/proof-system run test
```

They replay the output of each release that `recordedCompilerIntegrities` in `src/cargo-rattle/recorded-runs.fixtures.ts` lists. To run the same cases against the real tool, unpack one of them for Linux on x86-64 from the [releases of the Rattle Foundation](https://github.com/rattle-foundation/rattle/releases), which takes 3.5 GB, and name its folder:

```sh
RATTLE_RELEASE_PATH=<folder> pnpm --filter @rattlebell/proof-system exec vitest run src/cargo-rattle/conformance.spec.ts
```

It takes some minutes and needs Python 3.11 or later; `RATTLE_PYTHON_PATH` names one other than `/usr/bin/python3`. The spec tells the release by the SHA-256 of its compiler. The same command runs the two formatters of the release over a few short sources, a case that has no recording.

A case is an entry in `src/cargo-rattle/sample-runs.fixtures.ts`: the packages it runs on, and the answer it expects, which is the same for each release. A new or changed case needs a new recording of each release whose tool has its command, in its folder below `src/cargo-rattle/recorded-output`. The first release that can run tests is the one `cargoRattleFirstTestingVersion` names, so a case that runs tests has no recording of an earlier one, and the specs skip it there. With `RATTLE_RECORD_OUTPUT=1`, each case that passes against the real tool writes its own. A recording names its work folder as `<work folder>`, which a replay turns into the folder of its own run. `--testNamePattern` takes one case alone, and the `$` keeps out a longer title that starts the same:

```sh
RATTLE_RELEASE_PATH=<folder> RATTLE_RECORD_OUTPUT=1 pnpm --filter @rattlebell/proof-system exec vitest run src/cargo-rattle/conformance.spec.ts --testNamePattern '<title of the case>$'
```

A case that lists contracts is an entry in `src/cargo-rattle/contracts-samples.fixtures.ts` instead: a title, the name of its recording, and its packages, which it can read from `examples/` or from `src/cargo-rattle/published-packages`. The answer it expects is a file, the contracts document in `src/cargo-rattle/recorded-documents` with the name of the recording. A run writes the document of a new case by itself. To renew the one of a changed case together with its recording, add `--update` to the command above. After a change of the adapter alone, renew the documents from the recordings, without a toolchain:

```sh
pnpm --filter @rattlebell/proof-system exec vitest run src/cargo-rattle.spec.ts --update
```

Then run the specs again without `--update`, since one document has to hold for each release, and read the changed documents against the sources before you commit them.

To add a release, first give it an entry on top of the table `recordedCompilerIntegrities` in `src/cargo-rattle/recorded-runs.fixtures.ts`, then record every case against it. The run without an entry fails, and its message names the hash.

Three more specs need `RATTLE_RELEASE_PATH`, and have no recordings. The first holds `take-crates.py`, with which a proof takes crates from the files an earlier one built, against the real tool. The second holds the lists of foreign functions of such a proof against those of a full proof, a list the tool calls incomplete and one that is cut among them. The third does the same as the first for the prover of the checker, and downloads a few published packages from the registry. All three fit one release alone, the one whose `cargo_rattle.py` has the hash `crateTakingToolIntegrity` in `src/cargo-rattle/built-crates.ts`; with any other tool, a proof that is handed built crates ends with an error. For a new release, compare the method `take-crates.py` replaces with the one of the new tool, and how the new tool fills and reads `compiler_foreign` and `foreign_unlisted`, set the hash to that of the new tool, and commit the change only once all three specs pass against it. Each takes some minutes:

```sh
RATTLE_RELEASE_PATH=<folder> pnpm --filter @rattlebell/proof-system exec vitest run src/cargo-rattle/taken-crates.conformance.spec.ts
RATTLE_RELEASE_PATH=<folder> pnpm --filter @rattlebell/proof-system exec vitest run src/cargo-rattle/taken-foreign-functions.conformance.spec.ts
RATTLE_RELEASE_PATH=<folder> pnpm --filter @rattlebell/checker exec vitest run src/prove-package.conformance.spec.ts
```

The specs named `*.end-to-end.spec.ts` in `apps/cli` run `bell` against the real compiler, with the toolchain of the real registry; the comment at the top of each says what it does. `pnpm test` leaves them out, and CI runs them for the tag of a release. To run them yourself:

```sh
pnpm --filter rattlebell run test:real-toolchain
```

They need a machine that [runs the compiler](https://rattlebell.com/docs/building#where-the-compiler-runs) and take about 3.3 GB of toolchain, which the first run downloads into `RATTLEBELL_HOME`, by default `~/.rattlebell`, where that folder lacks it. They publish nothing.

On a Mac with Apple silicon, set `RATTLE_MAC_PATH` to the [folder of a trusted compiler](docs/building.md#with-a-compiler-from-a-folder) to include native source checks, a build and run in both modes, and a run and install from a local test registry. The source checks include a failing sibling program and check that earlier outputs stay in place.

The default `pnpm test` skips these cases even with `RATTLE_MAC_PATH` set. To run that spec on its own without downloading a toolchain:

```sh
RATTLE_MAC_PATH=~/rattle-aarch64-macos pnpm --filter rattlebell exec vitest run --config vitest.real-toolchain.config.ts src/commands/local-compiler.end-to-end.spec.ts
```

Where a sandbox disallows local servers, append `-t 'links the offline example'` to that command. This case packs the two example libraries into a temporary store, restores the links from a frozen lockfile and runs `bell_example_app` in both modes. Its exit code of 10 comes from the two libraries together.

## Changing the manifest

`packages/contract/schema/rattlebell.json` is the JSON Schema of `rattlebell.json`, generated from `projectManifestSchema` in `packages/contract/src/manifest.ts`. `manifest-json-schema.spec.ts` fails when the file is stale. Renew it and commit it:

```sh
pnpm --filter @rattlebell/contract exec vitest run src/manifest-json-schema.spec.ts --update
```

The description of a key stands word for word in the section of its top-level key in `docs/manifest.md`, and a spec of the docs holds the two together, so change both.

[The docs](docs/manifest.md#completion-in-an-editor) point editors at the file on `main`. So a change reaches them with the merge, before a release of `bell` knows it, and the file keeps its path, which stands in the settings of the people who use it.

### A key for a feature to come

Every released `bell` refuses a key it does not know, in `rattlebell.json` and in `rattlebell.lock` alike. So the form of a new key can be laid down before the feature behind it is built. `packages/contract/src/feature-support.ts` lists each such feature and whether `bell` acts on it. While its line is `false`, `bell` refuses the key with an error that says that this version does not support it yet, the types do not hold it, and the JSON Schema does not offer it.

The change that builds the feature sets the line to `true`, and nothing else switches the form on. The type check then names code that has to decide over the new form, and the specs ask for the JSON Schema and for the passage in `docs/manifest.md`. Neither finds code that passes over the form in silence, so also read each place that walks the dependencies of a manifest or the packages of a lockfile.

## Changing the platform checker

`apps/checker/recipe.json` holds the recipe, a fingerprint of what the checker hands to `cargo-rattle` and of the names of its isolation cases in `apps/checker/isolation`. No code stores a result under its recipe yet. The recipe is there so that an accepted result can be reused later, as long as the recipe it was made under still stands, so a change that matters to a result has to change it. Two checks hold that:

- `recipe.spec.ts` fails where the recipe is not the recorded one, and prints the new value. Where you meant the change, record it and commit the file:

  ```sh
  pnpm --filter @rattlebell/checker exec vitest run isolation/recipe.spec.ts --update
  ```

- `check-watched-files.ts` fails the tag of a release that changes a file the isolation rests on since the release before and leaves the recipe as it was. Run it on your commits with `node apps/checker/isolation/check-watched-files.ts origin/main`. Add a case for what changed, which changes the recipe, or say in a line of `apps/checker/isolation/still-valid.md` why the results from before stay valid. A new file below `apps/checker/src` is watched too, until an exemption in `watched-files.ts` names what holds it instead. A `.spec.ts` there is never watched, since the image holds none.

The recorded starts of the tool use `<work>` for each temporary work folder. The recipe also takes the path that `<work>` stands for in the image, since a program can hold the paths of its sources. If you move the home in the Dockerfile, update `checkerWorkFolderPath` in `apps/checker/isolation/image-commands.ts` with it. An image case checks the folder the command starts in.

A case that promises something else than before takes a new name. The cases of the image run in CI, as root in the built image; to run them yourself:

```sh
docker build --platform linux/amd64 --file apps/checker/Dockerfile --tag rattlebell-checker:ci .
pnpm --filter @rattlebell/checker run test:image
```

## Changing the plugin for Claude Code

`plugins/rattlebell` is what a user of [the plugin](docs/getting-started.md#the-plugin-for-claude-code) installs, the whole folder and nothing else. `.claude-plugin/marketplace.json` offers it.

**A merge to `main` is the release.** The manifest holds no `version`, so Claude Code takes the commit for it, and each user gets the change with the next update of the marketplace. There is no number to raise.

`bell` and the website reach their users later than that, with a release of their own. So the skill keeps to what is out:

- It names only commands and options that the newest release of `bell` has. `apps/cli/src/claude-plugin.spec.ts` holds it to the commands on `main`, which can be ahead. When that spec fails after a rename, give the old name back to `bell`, as [Add a command](#add-a-command) says; the skill takes the new name once the release is out.
- It links only to pages that [rattlebell.com](https://rattlebell.com) serves already. `docs/src/navigation.spec.ts` holds the links to the pages on `main`, which can be ahead too.

The skill copies nothing of the docs and links to them. The one that rattlebell.com serves at `/skills/rattlebell/SKILL.md` is another text, which comes from the website and not from this repository. The job `claude-plugin` of the CI validates both files with Claude Code itself and refuses anything that would run on its own, such as a hook.

To try a change, add your checkout as a marketplace in Claude Code and install the plugin from it. The checkout is named `rattlebell` too, so it replaces the marketplace from GitHub until you run `/plugin marketplace add rattlebell/rattlebell` again:

```text
/plugin marketplace add ./
/plugin install rattlebell@rattlebell
```

## Pull requests

Anyone may open a pull request, from a fork into `main`. No workflow runs on it, nor on a push to `main`: all checks run for the tag of a release. So run `pnpm run check` before you open it. A maintainer can start a workflow for a branch of this repository by hand, such as `gh workflow run ci.yml --ref <branch>`.

Its title has the form `<type>(<scope>): <summary>`, such as `fix(cli): name the package that holds an install back`, since the changelog is written from the titles. `node apps/cli/release/check-pull-request-title.ts '<title>'` checks it. [The changelog](apps/cli/RELEASING.md#the-changelog) says which scope a title takes and which types reach it.

## Conduct and license

Everyone who takes part keeps to the [code of conduct](CODE_OF_CONDUCT.md).

A contribution is licensed under the Apache License 2.0, as [LICENSE](LICENSE) states.
