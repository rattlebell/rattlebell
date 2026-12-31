# Documenting

This page explains how `bell docs` shows what a package offers: each function with its signature, its contract, and its documentation comment, and what Rattle proved about it where that is known.

The contract is the part of the documentation the compiler checks. Each full entry shows it right below the signature. The comment stands beside it, in the words of its author.

## bell docs

```sh
bell docs
bell docs codec::decode
bell docs @acme/http
bell docs @acme/http@1.2.0 Request
```

Without an argument, `bell docs` shows the project itself. To show a package, name it, and to show only a part of it, name a path behind it. In a project, one argument that holds `::` is a path in the project, such as `codec::decode`, or `::decode` for a name alone.

It proves nothing, and it runs no code of a package.

To find a function when you do not know its package, search the contracts of every published package with [bell functions](/docs/finding-packages#bell-functions).

### Which version it shows

- In a project, a name stands for what the project has under it: its own name for the project itself, a path dependency for its folder, and a package of the registry for the version `rattlebell.lock` locks.
- For any other name, and outside a project, it is the newest version that the [platform](/docs/platform-checks) accepted, or the newest one while the platform accepted none.
- `<name>@<version>` is always the published version, also for the name of the project.

A version that is [yanked](/docs/unpublishing#yanking) or younger than the [minimum release age](/docs/dependencies#minimum-release-age) shows like any other, since reading it runs none of its code. [bell info](/docs/finding-packages#bell-info) says which ones are.

### Name a path

A path names a function, a type, or a module, by its whole path or by any part of it: `codec`, `codec::decode`, `DecodeError`, or `DecodeError::fmt`. `bell docs` then shows all that the path names, with everything below it. A path from its output works too.

A path that matches nothing ends the command with [function-not-found](/docs/errors#documenting-errors).

### List the paths

```sh
bell docs --list
bell docs --list @acme/shapes
bell docs @acme/shapes acme__shapes::Square::width
```

Use `--list` to find a path before reading its contracts. Each row gives the kind of entry and a path you can pass back to `bell docs`. A method stands below its type or trait. If several implementations share a path, the list shows it once and the path selects all of them.

You can narrow the list too, for example with `bell docs --list @acme/shapes Square`. The list includes the headings above the selected entries. A trait heading groups its functions, even though the compiler does not give the declaration of the trait.

A list uses the same [document](#where-the-document-comes-from) as the full page, so it can still need the compiler. It writes no file. Leave out `--format`, `--sarif` and `--overwrite`.

### Check contract coverage

```sh
bell docs --contract-coverage
bell docs --contract-coverage @acme/shapes Square
bell docs --contract-coverage --fail-on-missing --json
```

To find the public functions that still need a contract, use `--contract-coverage`. The report counts the functions in the selected document or path and lists the gaps with their declaration locations. Each function counts once, including methods that share a name.

- **With clauses** means the compiler could read the whole contract and found at least one clause. A clause inherited from a trait counts too.
- **No clauses** means the compiler could read the whole contract and found none. The marks `total` and `never_panics` by themselves leave this gap.
- **Incomplete** means the compiler could not read all the inherited clauses, even if it did find some. Check the trait before deciding what the method promises.

A declaration can be readable even when its function body fails to build. Run [bell build --check](/docs/building#check-the-sources-without-building-a-program) to check the sources. A clause can also be weak or taken on trust. Use [bell strength](/docs/contract-strength) to ask what a contract allows and [bell check](/docs/checking) for a proof verdict. The counts cover only what [the document lists](#what-it-does-not-list). They give no [package score](/docs/package-scores).

By default the report exits with `0`. Add `--fail-on-missing` to exit with `2` when a public function has no clauses. If none has that gap, an incomplete contract or a selection with no public functions gives `3`. Both statuses keep the [full result](/docs/json-output#what-a-package-offers). An error of the command gives `1`. Leave out `--list`, `--format` and `--output-dir` with a coverage report.

In VS Code, [show contract gaps in Problems](/docs/vscode#contract-coverage-in-problems) to jump to each declaration.

### Save a SARIF report

```sh
bell docs --contract-coverage --fail-on-missing --sarif reports/contracts.sarif
```

On GitHub Actions the text output adds an annotation for each gap. Use `--json` to leave the annotations out. With either output, `--sarif` saves the same findings to a SARIF 2.1.0 file. Bell creates the parent folders from the working directory. To replace a previous report, add `--overwrite`.

A function without clauses gets `missing-contract`. An unreadable part gets `incomplete-contract`. Both are warnings by default. With `--fail-on-missing` they are errors, and an empty selection gets the error `no-public-functions`. A report with no findings keeps the counts and exit status too.

For the project itself, a finding points to the declaration. Paths in the file start at the project folder (`SRCROOT`), even if you run Bell in a subfolder. A finding in another package has no local file location, even when Bell built the document here.

## Three forms

- **In the terminal**, without `--format`.
- **As Markdown**, with `--format markdown`, such as for an AI agent or a repository.
- **As HTML**, with `--format html`, to read and to search in a browser.

Both files take the crate name and the version, such as `acme__http-1.2.0.html`. They go into the current folder by default. With `--output-dir` you can collect them in another folder, which `bell` creates if missing. A relative path starts in the folder of the call.

```sh
bell docs --format html --output-dir ../artifacts
bell docs @acme/http --format markdown --output-dir ../artifacts
```

Use `--output-dir` only with `--format`. A file that stands in the chosen folder already ends the command with [docs-exists](/docs/errors#documenting-errors), unless the call holds `--overwrite`. Keep generated Markdown outside a project you publish unless you want it [in the package](/docs/publishing#what-a-package-carries).

The HTML is one file that loads nothing from the network, so you can open it from the disk or send it to someone. A stranger may have written the comments, so in both files a link in a comment stands as text, with its address, and HTML in a comment as the characters it is.

For a script, `--json` prints the document itself; see [What a package offers](/docs/json-output#what-a-package-offers).

## Where the document comes from

The first lines of the output say which of the two it is:

- **From the registry.** `bell docs` asks it first for each published version. Its [contracts document](/docs/contracts-document) also says what Rattle proved or refuted of each function. A claim without a finding is open: Rattle proved neither the claim nor its opposite.
- **Built on this machine**, for the project, for a path dependency, and for a version the registry holds no document of. Nobody was asked then what Rattle proved, so a missing finding means "not asked", not "not proved".

A build needs a machine that [runs the compiler](/docs/building#where-the-compiler-runs). It downloads the toolchain when the store lacks it, but no [proof kit](/docs/toolchains#proof-kits). The compiler then reads the sources of the package and of those below it, without a question before; [Security](/docs/security#reading-the-contracts-of-a-version) says what that means for a package you do not trust. A source the compiler rejects ends the command with [build-failed](/docs/errors#toolchain-errors).

### What a build takes

For the project, for a path dependency, and for the version of a package the project locks, a build takes the pinned toolchain and the installed packages, so it needs [a current install](/docs/building#a-current-install). In a project without a pin, a locked version is built like any other published version.

Any other published version is built as the platform accepted it: with the exact versions below it that a check accepted, also where one of them is yanked since, and with the toolchain of that check, or with the newest one where the registry does not list that toolchain. So a version that no check accepted, or none yet, cannot be built, and ends with [version-not-accepted](/docs/errors#documenting-errors).

## What it does not list

The document lists no constant, static, type alias, trait, or macro, because the compiler does not report them. A trait shows only as the heading above its functions. What an [internal crate](/docs/manifest#internal-crates) declares is not listed either, also where the main crate hands it on. [What the document leaves out](/docs/contracts-document#what-the-document-leaves-out) names the rest, such as a type that no signature names.

## Offline

With [--offline](/docs/offline), `bell docs` asks no registry, so it builds each document on this machine, and no function has a finding. That works for the project and what it has installed after a [bell fetch](/docs/offline#bell-fetch) and an install. Any other version needs its documents, its tarballs, and a toolchain in the store; what is missing, [not-stored](/docs/offline#when-something-is-missing) names.

## Where it keeps its files

For the project and what it has installed, `bell docs` keeps a folder for each package beside [that of bell build](/docs/building#where-it-keeps-its-files). A second `bell docs` of the same package of the project ends with [project-busy](/docs/errors#work-folder-errors). For any other version it works in a new folder, which goes with the run.
