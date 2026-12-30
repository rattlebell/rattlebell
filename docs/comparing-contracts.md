# Comparing contracts

This page explains how `bell diff` compares two versions of a package by the contracts of their functions, how to read what it prints, and what it cannot tell.

A caller relies on the contract of a function, and its own proof rests on it. When a new version promises less, or asks for more, that proof can fail although the code still compiles. `bell diff` shows such changes before you take a version, or before you publish one. [bell update](/docs/installing#contracts-that-got-weaker) makes the same comparison for each package it moves, and warns.

## bell diff

```sh
bell diff [--fail-on-weaker] [--sarif <file> [--overwrite]] [--against <folder> | --against-version <version> | <name>@<version> [<name>@<version>]]
```

- With two versions of one package, it compares them. The earlier one stands first.
- With one version, it compares it with the newest one that is published and not yanked, the one [bell info](/docs/finding-packages#bell-info) shows.
- With `--against <folder>`, it compares [two local checkouts](#compare-two-checkouts) of one package.
- With `--against-version <version>`, it compares the project with [a specific release](#compare-with-a-specific-release).
- Without a version or a folder, in a project, it compares the project as its files stand with its newest published version. Run it before a [publish](/docs/publishing).

The comparison leaves `rattlebell.json`, `rattlebell.lock` and the installed packages alone. It takes [yanked versions and versions younger than the minimum release age](/docs/security#reading-the-contracts-of-a-version) too.

A project needs what `bell build` needs, [a current install](/docs/building#a-current-install) and a pin. For a private project or one that nobody published, `bell diff` without a base reports that it found no published version and ends with 0.

## Compare with a specific release

If a branch still supports `1.4.0` after `2.0.0` ships, check what callers of `1.4.0` would lose.

```sh
bell diff --against-version 1.4.0 --fail-on-weaker
```

The published version you name comes first. The files on disk come second, even if the manifest still says `1.4.0`. Use a version alone, without the package name or a range. You can compare with a yanked release. If `bell` cannot read that version, the command fails.

This comparison makes no suggestion for the next version number. Run `bell diff` without arguments for that. For a private project use [two checkouts](#compare-two-checkouts) so the package name stays off the registry.

## Compare two checkouts

To see what a branch changes before either version is published, keep a second checkout at the revision you started from. Run `bell install` in each checkout. From the branch you are working on, run:

```sh
bell diff --against ../base
bell diff --against ../base --fail-on-weaker
```

Name the folder that holds the other `rattlebell.json`, relative to the folder you are in or by its absolute path. It must name the same package. The other checkout is the earlier side, even if the version numbers are equal. Both projects can be private.

Each side uses its own files, lockfile and pinned compiler. The comparison needs no published package or proof kit. With both compilers on hand you can add `--offline`. The usual [exit statuses](#exit-status) apply. The report suggests no release number because it has no published base.

## Read the output

This project gives `put` a new demand and adds a function:

```text
  ✗ Promises less, or asks for more: 1 change
    src/lib.rt:12:8 acme__slots::put: new clause requires
      now: slot < 8

  ✓ New, or promises more: 1 change
    --verbose lists them

  ✗ The project promises less than @acme/slots 1.0.0, or asks for more
    Unchanged: 11 functions, 1 type

  This compares texts and proves nothing: whether a new clause implies the old one stays unknown
  Not compared: constants, statics, type aliases, traits, macros, what another crate declares, and
  the definitions a clause names

  The next version takes a major raise, to 2.0.0

  Next   bell version 2.0.0   a major raise
```

The changes stand in up to five groups, what a caller can no longer rely on first:

1. **Breaks callers**: a caller no longer compiles.
2. **Promises less, or asks for more**: a caller still compiles, and what it relied on is gone, or it has more to show.
3. **Unknown**: the texts differ, and they do not tell what that means for a caller.
4. **Promises as much, or asks for less**: no caller loses anything by this change.
5. **New, or promises more**: a caller can rely on more than before.

When the later version is the project, a change starts with the file, line and column of its declaration in the project. A removed declaration has no current location. [The JSON result](#the-json-result) gives its previous one.

A terminal shows the first three with their texts and counts the last two; `--verbose` lists those too. Everywhere else, each change is listed.

`was` is the text of the earlier version, and `now` that of the later one. Below the groups, one line sums up the worst of them, and another counts the functions and the types that did not change.

### What counts as what

| Change                                                                                          | Group                              |
| ----------------------------------------------------------------------------------------------- | ---------------------------------- |
| A public function is gone, or takes another number of arguments.                                | Breaks callers                     |
| A struct became an enum or the other way round, or lost a public field; an enum lost a variant. | Breaks callers                     |
| A `requires` is new, or an `ensures` is gone.                                                   | Promises less, or asks for more    |
| A function no longer ends always, or can panic now.                                             | Promises less, or asks for more    |
| A function without a system call can do some IO now, or one whose clauses limit its IO, any.    | Promises less, or asks for more    |
| The contract of a function rests on trust now, since its body is of another language.           | Promises less, or asks for more    |
| A bound of a type parameter is new, or an invariant of a type is gone.                          | Promises less, or asks for more    |
| The text of a clause or a signature changed.                                                    | Unknown                            |
| A type is no longer listed, or its model, its parameters, or the type of a field changed.       | Unknown                            |
| An enum has a new variant, or a struct a caller can build has a new field or a new invariant.   | Unknown                            |
| A `requires` or a bound is gone, or a type parameter has another name.                          | Promises as much, or asks for less |
| A function, a type, or an `ensures` is new, or a function now always ends or never panics.      | New, or promises more              |

The order of the parts of a clause that `×` joins, their layout, and a comment in it change nothing. A clause of several such parts is compared part by part, so one new part shows alone. In a signature the layout changes nothing either, but a comment or another name of a lifetime does, and counts as unknown.

A premise more, as in `P → A` after `A`, weakens an `ensures` and eases a `requires`. A premise that names a value the clause uses, such as `(n : ℕ) → P n`, makes it a claim about every such value. Where one comes or goes, the change counts as unknown.

A `requires io` is a demand on the caller, and is compared like any other `requires`. A function that has no other `io` clause promises nothing about its IO, so it counts as one that can do any. Where a function no longer does IO, the `ensures io` or `always io` that went counts as unknown, since a caller can have relied on a call it named.

For a function a trait declares, a change that suits a caller can burden whoever implements the trait. So it counts as unknown, and so does a new function of a trait.

A renamed type parameter of an `impl` changes the path of each function in it. `bell diff` recognizes such a function and shows it once, with its path before.

## What it cannot tell

`bell diff` compares texts and proves nothing.

- **Whether a new clause implies the old one.** `result > 0` promises more than `result ≥ 0`, and `bell diff` calls that change unknown all the same. An unknown change is not a safe one: read both texts.
- **What the compiler does not list**: constants, statics, type aliases, traits, macros, and what a `cfg` leaves out on x86-64 Linux. A change of one of them does not show.
- **The definitions a clause names.** A clause can name a definition below `specs/`. When only that definition changes, the text of the clause stays the same, and no change shows.
- **Where a function went.** One that moved to another module shows as gone and as new, also where a `pub use` keeps the old path alive.
- **What another crate declares.** What the main crate hands on by a `pub use`, of an [internal crate](/docs/manifest#internal-crates) or of a dependency, stands in no list. A change of its contract does not show, and a function that moved to an internal crate shows as gone.
- **A package that is a program alone.** It offers no function to a caller, so its list is empty.

So an empty list says that no contract changed its text, not that an update is without risk. [bell check](/docs/checking) proves your project with the new version. When it refuses the project after several packages moved, [bell bisect](/docs/finding-a-broken-update) finds the version that broke it.

## The version a change asks for

When `bell diff` chooses the newest published version for a project, it also says which part of the version number the changes ask for, counted from that version. It follows the [range](/docs/dependencies) `bell add` writes, such as `^1.2.0`:

- A change of the first two groups asks for a version outside that range: a `major` raise from `1.0.0` on, a `minor` one at `0.x`, and a `patch` at `0.0.x`. No project then gets it from `bell update` without a change of its own range.
- Something new or stronger asks for the largest raise that stays inside it.
- Everything else, also no change at all, asks for a `patch`.

An unknown change can break a caller or not. Where that decides the version, the text names both, and the choice is yours. When the version in `rattlebell.json` is high enough already, the text says so.

## Where the contracts come from

`bell diff` asks the registry first for the [contracts document](/docs/contracts-document) of each published version. The project, and a version the registry holds no document of, it builds on this machine from the source, and with [--offline](/docs/offline) every version. For a build it needs a machine that [runs the compiler](/docs/building#where-the-compiler-runs), directly or in Docker, and downloads what the store lacks: the version, the packages below it, and the [toolchain](/docs/toolchains), without its proof kit. It proves nothing, and it starts no program of a package. With all of that in the store, comparing two versions of a small package takes about two seconds.

In a build, the compiler that proved a version also reads it, and the pinned one reads the project. Where the registry no longer lists that compiler, the newest one takes its place. So two compilers can read the two versions. They can print the same source in different ways, so the output then names both, and marks each change that no text of the source shows as one that can stem from the compiler alone.

A version the [platform](/docs/platform-checks) has not accepted cannot be built: the command ends with `version-not-accepted`. That holds for a version whose check still runs too. In a project, run `bell diff` again once the platform accepted the newest version; until then, name two published versions to compare those.

## Exit status

| Status | Outcome                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------- |
| `0`    | The comparison ended, whatever it found. With `--fail-on-weaker`: no change breaks callers, is weaker, or is unknown. |
| `1`    | The command ends with an error.                                                                                       |
| `2`    | With `--fail-on-weaker`: a change breaks callers, or a contract promises less or asks for more.                       |
| `3`    | With `--fail-on-weaker`: none of that, but a change is unknown.                                                       |

## In CI

This step fails a pull request that weakens a contract, and lets an unknown change pass:

```yaml
- name: Compare the contracts
  run: bell diff --fail-on-weaker || test $? -eq 3
```

By default the comparison uses the newest published version. Use [`--against-version`](#compare-with-a-specific-release) to keep the same base as new versions come out. To compare with the target branch of the pull request instead, check it out in another folder and use [`--against`](#compare-two-checkouts). Leave the step out of a branch that prepares a breaking release, or without `--fail-on-weaker`, where it reports and never fails for what it finds.

In a job on GitHub Actions, `bell diff` annotates changes that break callers, weaken a contract or need review because their effect is unknown. A declaration in the current project gets an annotation at its place. A removal or a comparison between published versions gets one on the step. The annotations are warnings by default and errors with `--fail-on-weaker`. They go to stderr with the text output. The command writes none with `--json`.

## Save a SARIF report

```sh
bell diff --against ../base --fail-on-weaker --sarif reports/contracts.sarif
```

With `--sarif`, a completed comparison writes a SARIF 2.1.0 report, including when it exits with 2 or 3. It includes the same breaking, weaker and unknown changes as the workflow annotations. Each is a warning, or an error with `--fail-on-weaker`. The location points to the declaration in the current project. A removed declaration or a comparison between two published versions has no location in the checkout.

The run properties give the exit status and the number of changes across all five groups. With no published version to compare against, the report has no findings and `compared` is `false`. A comparison of identical contracts has no findings either, with `compared` set to `true`.

A relative path starts in the folder of the call. The command creates missing parent folders. Use `--overwrite` to replace an earlier report. A failed comparison, such as a compiler error, leaves the earlier report alone.

## The JSON result

With `--json`, the result holds every change of all five groups, both versions with the compiler that read each, and the version the changes ask for when `bell diff` chose the newest release as the base. [JSON output](/docs/json-output#what-a-comparison-of-contracts-finds) lists the fields. `ok` is `true` also when a contract got weaker; it is `false` only for an error of the command.

## Where it keeps its files

For a project, `bell diff` works outside of it, in a [folder it keeps](/docs/building#where-it-keeps-its-files) at `<RATTLEBELL_HOME>/store/.work/<sha256>/contracts/`. Only one `bell diff` at a time works on a project; a second one ends with [project-busy](/docs/errors#work-folder-errors). For a published version, it works in a new folder of the store, and removes it at the end.
