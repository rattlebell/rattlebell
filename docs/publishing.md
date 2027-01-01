# Publishing

This page explains what `bell publish` packs, how you publish a private package and who can read it, the limits of a package, and the checks a publish must pass.

## bell publish

```sh
bell publish
```

`bell publish` packs the project and publishes it to the registry. You need to be [logged in](/docs/logging-in), or to publish from a job of GitHub Actions through a [trusted publisher](/docs/ci#publishing-without-a-stored-token) of the package, and the name must be yours: see [Package names](/docs/package-names).

### Wait for the platform check

```sh
bell publish --wait
```

Use `--wait` in a release job that needs the [platform check](/docs/platform-checks#the-states) to accept this version. Once the registry confirms publication, `bell` prints a notice and reads the package document every ten seconds for up to ten minutes. It looks for the version and archive it just published and uses the same check as `bell info` without a compiler pin.

An accepted version gives exit status 0. **Exit status 2 means publication succeeded but acceptance could not be confirmed.** This includes a refusal, a timeout and an error reading the check. Run the suggested [`bell info <name>@<version>`](/docs/finding-packages#the-check-of-one-version) command to see the latest check. A second publish cannot reuse the version number.

With `--json`, the [publication result](/docs/json-output#the-result-of-bell-publish) keeps its receipt in either case. Without `--wait`, the command ends as soon as the registry confirms publication. A dry run always skips the wait.

To wait for a [private package](#private-packages), the call needs a [token that reads its scope](/docs/logging-in#tokens-that-read-private-packages). Without one it ends with `not-logged-in` before the upload.

## Publish a command

Start with a program that prints `Twice 21 is 42.`. Replace `acme` with [your scope](/docs/package-names#who-owns-a-name) throughout. The package `@acme/hello_bell` goes in the folder `acme__hello_bell`. Its command is called `hello_bell`.

```sh
bell new --bin @acme/hello_bell
cd acme__hello_bell
bell run
```

In `src/main.rt`, `double` has a contract that says what it returns. The function `main` prints the result. It carries `#[unconfined]`, so check the printed line yourself. See [Starting a project](/docs/starting-a-project) for the other files.

Set the description and license in `rattlebell.json` and put the full text of that license in `LICENSE` beside it. The registry needs the license text to [serve the program](/docs/platform-checks#the-programs-of-an-accepted-version), even for a package that passes its check.

```sh
bell check
bell publish --dry-run
```

Look for `@acme/hello_bell 0.1.0: accepted` from the check. Review the file list from the dry run. It should include `LICENSE`, `proofs/Lib.antt`, `rattlebell.json` and `src/main.rt`. No login is needed so far.

When you are ready to make those files public, run `bell login` and `bell publish`. The registry checks the package and builds the program itself. Follow the [platform check](/docs/platform-checks) with `bell info @acme/hello_bell`.

Once the version is accepted, has a program file and is at least 72 hours old, try it from outside the project.

```sh
cd ..
bell x @acme/hello_bell@0.1.0
```

For a fresh version you trust, [`--allow-young`](/docs/published-programs#a-version-younger-than-72-hours) goes before the package name. On x86-64 Linux with AVX2, `bell x` runs the proved file directly. On a Mac it runs that file in Docker by default. See [Where a program runs](/docs/published-programs#where-a-program-runs) for the native Mac build and other systems.

## Private packages

Only the members of its scope can find, read, and install a private package: the owners of the scope, its readers, and its read tokens. Private packages are a beta by invitation: the registry switches them on for a scope.

This has nothing to do with `"private": true` in `rattlebell.json`. That [key](/docs/manifest#private) keeps a project out of the registry altogether, so remove it before you publish the project as a private package.

### Publish a private package

```sh
bell publish --private
```

The name needs a scope, such as `@acme/billing`. A flat name is always public.

In a scope that is switched on, the first publish of a new name says who can read the package: `--private` for the members of the scope, `--public` for everybody. If you name neither at a terminal and your login reads the scope, `bell` asks. Without a person to answer, such as in CI, name the option.

Every later version keeps the visibility of the package, so it needs neither option. If you name one that differs from what the registry would do, `bell publish` ends with an error and uploads nothing. So you can leave `--private` in a script as a safeguard.

A public package cannot depend on a private one: the registry refuses it with `dependency-unsatisfied`.

### Who may do what

| Who                                                                                    | Reads and installs                 | Publishes | Manages readers and read tokens |
| -------------------------------------------------------------------------------------- | ---------------------------------- | --------- | ------------------------------- |
| An [owner](/docs/package-names#who-owns-a-name) of the scope                           | Every private package of the scope | Yes       | Yes, on the website             |
| A reader                                                                               | Every private package of the scope | No        | No                              |
| A read token                                                                           | Every private package of its scope | No        | No                              |
| A [CI token](/docs/ci#the-ci-token) or a [trusted publisher](/docs/trusted-publishing) | No private package                 | Yes       | No                              |

An owner adds a reader by the GitHub login. There is no right to a single package: whoever reads one private package of a scope reads them all.

A read token is for a machine, such as a CI job. It belongs to one scope, lives from 1 to 365 days, and is shown once, when an owner creates it. [Installing](/docs/installing#private-packages) explains how a reader and a machine install, and [CI](/docs/ci#private-packages) shows the jobs.

For the scope of an organization, adding a reader, creating a read token, and making a package public need a current [check of your organizations](/docs/package-names#the-scope-of-an-organization). Removing a reader and revoking a read token do not wait for one.

### Make a private package public

An owner makes a private package public on the website. This holds for every version of it, once and for good. Nothing makes a public package private, so look through the files of the older versions first.

### What others can see

Whoever has no right to a private package gets the same `not-found` as for a name that does not exist. These things can still give it away:

- The name of a scope is public, and so is every public package in it.
- `rattlebell.json` and `rattlebell.lock` name the private packages a project uses, so a public repository shows their names.
- The log of a CI job can name a package and its files.

A private package has no [downloads](/docs/downloads), no [likes](/docs/finding-packages#the-likes-of-a-package), and no [advisories](/docs/advisories#private-packages).

### Limits of the beta

A scope holds at most 50 private packages, 50 readers, and 20 read tokens, and publishes at most 30 private versions a day. A publish over the daily limit fails with `rate-limited`.

## Raise the version

```sh
bell version patch
```

A version number is published once, so each publish of a change starts with a new version. `bell version` raises `version` in [rattlebell.json](/docs/manifest) and prints the old and the new version:

- `bell version patch` raises `1.2.3` to `1.2.4`, for a fix;
- `bell version minor` raises `1.2.3` to `1.3.0`, for a new feature;
- `bell version major` raises `1.2.3` to `2.0.0`, for a breaking change;
- `bell version 2.0.0-rc.1` sets the version you name, which must be greater than the current one.

A prerelease raises to its release: `bell version minor` raises `1.3.0-rc.1` to `1.3.0`. `bell version` changes only rattlebell.json; it creates no git commit and no tag.

For a library, `bell diff` compares the contracts of the project with those of its newest published version, and says [which raise the changes ask for](/docs/comparing-contracts#the-version-a-change-asks-for).

## Check before you publish

```sh
bell publish --dry-run
```

With `--dry-run`, `bell publish` packs and checks the package and publishes nothing. It prints the files the package would carry.

## Pack the package into a file

```sh
bell pack
```

`bell pack` writes the package into the current folder as `<name>-<version>.tgz`, named by the crate name, such as `acme__file_path-1.2.0.tgz`. The file holds the same bytes `bell publish` would send and passes the same checks. `bell pack` needs no login and sends nothing. It prints the name, the size, the integrity, and the files of the package.

To collect the archive in another folder, run `bell pack --output-dir ../artifacts`. A relative path starts in the folder of the call, even when the manifest is further up. The option changes only the destination. Once the package passes its checks, `bell` creates any missing folders along the path.

If the file already exists, `bell pack` refuses and leaves it as it is. Add `--overwrite` to the same call to replace that file, as in `bell pack --output-dir ../artifacts --overwrite`.

A later `bell pack` or `bell publish` never carries the `.tgz` file, because the allowlist takes no `.tgz` file.

### Compare a saved tarball

```sh
bell pack --verify ../artifacts/acme__file_path-1.2.0.tgz
```

This packs the current project in memory and compares the integrity of the compressed bytes with that of the named file. It runs the usual checks for publication. It reads the saved file as it stands, without unpacking it, writing a file or contacting the registry.

Use an existing regular file. A relative path starts in the folder of the call. Leave out `--output-dir` and `--overwrite`. The command exits with 0 for a match, 2 for a difference and 1 if it cannot complete the comparison.

A difference can come from the compression library even when the files inside the archive agree. Use the same build of `bell` and the same Node.js and zlib versions when you need identical archives. A match tells you what this checkout would publish now. It says nothing about who made the saved file.

## What a package carries

A published package carries only the files the allowlist takes:

- Rattle and Rust sources: `.rt` and `.rs` files;
- `.antt` files;
- Markdown files: `.md`;
- license and notice files;
- `rattlebell.json`, `antt-project.json`, and `BUILD.bazel`.

Its [programs](/docs/manifest#programs) below `bins/` and its internal crates below `crates/` travel as sources, like the rest. It carries no binary, no script, and no symlink, and no `Rattle.json`.

The allowlist applies in subfolders too, even to files Git ignores. For example, a package with `target/` in `.gitignore` still carries `target/debug/generated.rs`. `bell pack` and `bell publish` name examples of the files they pack from `node_modules/` or `target/` at the package root, and of those Git ignores and does not track, such as private notes. For the latter they ask `git`, where it is installed and the package stands in a repository. The notice does not stop a publish. Check the full list with `bell publish --dry-run` and move any files you want to leave out before you publish.

A folder with a `rattlebell.json` of its own is another package, at any depth. The package carries nothing of it, and `bell pack` and `bell publish` name each such folder they left out. Publish it from its own folder. A build and a proof on your machine still read one below `src/`, `specs/`, `lemmas/`, or `proofs/`, so keep it out of these folders: the published version lacks its files. Where one of these files is the root file of the package, of a program, or of an internal crate, both commands refuse the package. A folder right below `bins/` or `crates/` with a `rattlebell.json` of its own is no program and no internal crate of this package.

`rattlebell.json` is packed without `overrides`, which only your project reads: a project that depends on the package resolves the ranges the package declares. See [Dependencies](/docs/dependencies). It is packed without the pin [rattle](/docs/manifest#rattle) too, since the project that installs the package picks the compiler, and without the [scripts](/docs/manifest#scripts), which only your project runs.

The pack moves `unsafeDependencies` into `dependencies`, so a project that installs the package needs a version of each of them that the platform accepted, or its own entry in `unsafeDependencies`. See [Platform checks](/docs/platform-checks#publishing-with-unsafe-dependencies).

## Limits

A package is at most 50 MB compressed, at most 250 MB unpacked, and holds at most 20,000 files and folders together. The path of a file has at most 64 names, its own included, and `rattlebell.json` has at most 256 kB. For private packages, the [limits of the beta](#limits-of-the-beta) count too.

## Checks

- Choose a [crate name the compiler takes](/docs/package-names#reserved-names). In `specs/`, `lemmas/` and `proofs/`, no part of the path of an `.antt` file may start with `-` or `@`. This applies to programs below `bins/` and to internal crates below `crates/` too.
- A project with an entry in `failedProofDependencies` is refused with `version-not-accepted`; see [Platform checks](/docs/platform-checks#publishing-with-unsafe-dependencies).
- A manifest with `"private": true` is refused: the key marks a project that is never published, not a [private package](#private-packages). One with `"private": false` publishes, and the packed `rattlebell.json` leaves the key out. See [Manifest](/docs/manifest#private).
- A `readme` that names a file the package does not carry, or one that is no Markdown file, is refused with `invalid-manifest`. See [Manifest](/docs/manifest#readme).
- A path dependency without a range is refused. One that names a range, such as `{ "path": "../strings", "version": "^2.1.0" }`, is published as that range, once its folder holds a version the range takes; see [Dependencies](/docs/dependencies). `--dry-run` packs the same bytes a publish sends.
- A fault in the folder of the package is refused with `invalid-package-folder`; see [The folder of the package](#the-folder-of-the-package).
- Each dependency must have a published version that satisfies its range and is not [yanked](/docs/unpublishing#yanking). For a public package, that version must be public too.
- A version number is never used again, even after the version was [unpublished](/docs/unpublishing). To publish a change, raise `version` in [rattlebell.json](/docs/manifest) with `bell version`.

### The folder of the package

`bell pack` and `bell publish` read `crates/` and `bins/` before they pack, without a compiler, and refuse with `invalid-package-folder` what a published package may not hold, before a version number is spent:

- anything in `crates/` that [is no internal crate](/docs/manifest#what-is-no-internal-crate), anything in `bins/` that is no [program](/docs/manifest#programs), and a package over the limits of [internal crates](/docs/manifest#internal-crates) or of programs;
- a package that would lack the root file of the package itself, of a program, or of an internal crate;
- a [root](/docs/manifest#root) spelled otherwise than the package spells the path of the file, such as `./src/lib.rt`, which the tools of Rattle do not take.

The message names every fault found. These checks prove nothing: run [bell prove](/docs/proving) before you publish.
