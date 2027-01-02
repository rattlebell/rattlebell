# Platform checks

This page explains how the platform checks published versions itself and when, which states a check takes, which versions `bell install` and `bell add` take because of it, why that is an older version at times, what to do when no accepted versions fit together, and how a project builds with a package the platform has not accepted.

## What the platform checks

The platform proves a published version of a package itself, with a compiler release of the Rattle Foundation and the tool `cargo-rattle` that release carries. The proof covers the version with each of its [programs](/docs/manifest#programs) and [internal crates](/docs/manifest#internal-crates), every version below it, and a program above them. For a library that no program of the version uses the checker generates that one, since only a program gets the full verdict of the tool. For a version below, the proof can take the files an accepted check of that version built, in place of proving it once more; see [Crates from an earlier proof](/docs/platform-checker#crates-from-an-earlier-proof). How the registry runs that proof, and what isolates it, is on [Platform checker](/docs/platform-checker).

The platform checks:

- each version right after its publish;
- after a new release of the compiler, the newest version of each package with the versions it depends on;
- an older version without a check with that compiler when somebody asks.

A check is `pending` until its answer is there. A version has at most one check per compiler, which is one release for one target; the retry after a run that gave no answer, and a run with newer versions of the packages below, are the same check.

The document of a package lists each check of a version with its compiler and its state. The check itself, which the registry answers for one version and one compiler, adds the cause of the answer and what it was made with: the integrities of the compiler, of the build archive, and of the [proof kit](/docs/toolchains#proof-kits), the version of `bell` in the source of the checker, the image of the checker, and the proof system with the version of its method. That version rises only when what `accepted` means changes: the version 2 proves the programs below `bins/` too, which the version 1 left out, and the version 3 the internal crates below `crates/` as well.

The check reads apart from the `proof` of [rattlebell.json](/docs/manifest#proof). The publisher declares `proof`, and nobody verifies it; the platform check is a proof the platform made.

## The states

A check has one of five states:

- `pending`: the check is queued or running.
- `accepted`: every goal of the version and of every version below it is proved, those of the version in one project with a program above it, and those of a version below in the same project or in an accepted check of its own. For the version itself, that is its main crate, each of its programs, and each of its internal crates, also one that nothing uses. The answer names each function of another language these packages declare, since the proof takes its contract on trust.
- `refused`: a goal stayed open, the compiler rejects a file of the version, its `crates/` or `bins/` [holds what may not stand there](/docs/platform-checker#the-answers), or a version below it is refused. The answer lists the first open goals with their places and counts all of them, or names the error or the package.
- `uncheckable`: the tool cannot judge the version, which is no fault found in it. Its manifest declares axioms or unproved modules, its code uses a feature of the language the proofs of the compiler do not support yet or calls a function of another language, or a version below it is uncheckable. [The answers](/docs/platform-checker#the-answers) lists every cause.
- `undecided`: the check gave no answer, and neither did its retry: it outlasted its timeout, the run ended at another package before it decided this one, or it ended for another reason that says nothing about the version.

A version without any check is `not-checked`, such as an older one [nobody asked a check of](#what-the-platform-checks).

A version can have one check per compiler, so one state counts for it: the answer of the compiler the project pins, else the answer of the newest release; see [The Rattle that counts](/docs/installing#the-rattle-that-counts). Only `accepted`, `refused`, and `uncheckable` are answers, so `pending` and `undecided` let another answer stand. An answer of another compiler than the pinned one accepts nothing: a version refused or uncheckable there counts as that, and a version accepted there as `accepted-elsewhere`, a state only `bell` gives and the registry never serves. Only checks with a compiler of the same distribution count, for a project without a pin those of the Rattle Foundation, and `bell` passes over a check of a target it does not know. A version with checks but no answer is `pending` while one of them is pending, and `undecided` otherwise.

What holds a version back decides how you can take it anyway:

| State                | What `bell` says                                                       | What takes it          |
| -------------------- | ---------------------------------------------------------------------- | ---------------------- |
| `pending`            | its check at the platform still runs                                   | `--unsafe`             |
| `not-checked`        | the platform has not checked it, and checks it only when somebody asks | `--unsafe`             |
| `undecided`          | undecided at the platform                                              | `--unsafe`             |
| `accepted-elsewhere` | proved with another compiler, with the names of both                   | `--unsafe`             |
| `uncheckable`        | the platform cannot check it, which is no fault found in it            | `--unsafe`             |
| `refused`            | the platform refused its proof                                         | `--allow-failed-proof` |

## The programs of an accepted version

A proof ends with the finished file of each [program](/docs/manifest#programs) of the version. The registry keeps each of these files it could save. The document of the package lists every program below the check, once for each combination of versions it was proved with, and names the target, the size, and the SHA-256 of each file it serves.

The registry serves a file only when it may pass it on:

- The license of the package and of every package below it is open: `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, or `ISC`. Of a choice, such as `MIT OR GPL-3.0-only`, one open license is enough.
- Each of these packages carries the text of its license in a file at its root, such as `LICENSE` or `LICENSE.md`. The registry serves these texts beside the program, with those of the Rattle library.

For any other program the document names the reason instead of an address. The version stays accepted, since this says nothing about its proof. The registry can also take back the files of one program, which yanks no version.

[bell x](/docs/published-programs) downloads such a file and runs it, and [bell add -g](/docs/published-programs#keep-a-program-as-a-command) keeps it as a command.

## What an install takes

A range resolves only to a version the platform accepted, with [the Rattle that counts](/docs/installing#the-rattle-that-counts) for the project. `bell install`, `bell add`, `bell remove`, and `bell update` take the newest accepted version of the range that is not [yanked](/docs/unpublishing#yanking) and old enough for the [minimum release age](/docs/dependencies#minimum-release-age), or [the fix of a security advisory](/docs/dependencies#the-fix-of-a-security-advisory), and that the platform accepted together with the other versions of the graph; see [Versions accepted together](#versions-accepted-together). A version without a check is no exception; see [Until the registry checks a package](#until-the-registry-checks-a-package). Each install names the newer versions it passed over for each package it added or moved, with the reason, such as `(its check at the platform still runs)`.

When no version of the range is accepted, the install fails with `version-not-accepted`. Its message lists the versions it held back with their states, such as `1.3.0 (its check at the platform still runs)`, and says how to add the package anyway, such as `bell add foo@^1.2.0 --unsafe`, or, where the platform refused every one of them, `bell add foo@1.3.0 --allow-failed-proof`. Its fix tells an AI agent to stop and ask its user: only the user decides to build with a package the platform has not accepted.

For a package outside `unsafeDependencies` and `failedProofDependencies`, a version the lockfile holds stays only while the platform accepts it, together with the versions locked below it. It then stays also when a newer accepted graph exists. The lockfile keeps a yanked version, but not one the platform refuses later, since a refusal is a fact about the proofs of the code. So a later `bell install` moves the package off a locked version the platform does not accept, to the newest accepted version of its range, says that it passed the locked version over and why, and writes `rattlebell.lock`; when its range holds no accepted version, it fails with `version-not-accepted` instead. A frozen install resolves nothing: it fails with `version-not-accepted` before it writes anything, and its fix is `bell install --no-frozen-lockfile`, which moves each such package or names the command that adds it anyway, and a commit of the lockfile. A locked version its registry does not list fails it the same way, as `(not listed by its registry)`, and so does one that was [unpublished](/docs/unpublishing), as `(unpublished)`.

When the document of a locked package does not load, `bell` cannot tell whether the platform accepted the version, so a frozen install fails with the error of that load before it writes anything, also when the store holds the package. A package of `unsafeDependencies` or `failedProofDependencies` does not fail it: the install names the package as one it could not check. `bell` never takes an older document in place of the one that did not load, unless you say so with [--offline](/docs/offline#bell-never-goes-offline-by-itself).

## Versions accepted together

A proof of a package holds for the versions of its dependencies it was proved with. So the platform accepts a version together with exact versions of every package below it: one accepted combination, or several. `bell install`, `bell add`, `bell remove`, `bell update`, and `bell outdated` take a version only in a graph that agrees with one of its combinations, and they take the newest such graph.

- The combinations of a version are those of the one check that counts for it; see [The states](#the-states). A combination proved with one compiler says nothing about another, so a project that pins a compiler goes by those of the pinned one alone, and without a pin those of an older release count only until a newer one gives its answer.
- An accepted version that declares dependencies, and whose registry does not list with which ones it was accepted, is held back as `(accepted at the platform, but its registry does not list with which dependencies)`. A version that declares no dependency needs no such list.
- The project itself and its path dependencies have no platform check, so no combination binds them. Their dependencies from the registry are bound like any other.
- A package in `unsafeDependencies` or `failedProofDependencies` is bound by its ranges alone; see [Unsafe dependencies](#unsafe-dependencies).

A frozen install holds the locked graph against the combinations too, and [fails](#what-an-install-takes) when a locked version stands in none of its own, such as in a lockfile edited or merged by hand, or when the registry does not list the combination any more.

## Why an install takes an older version

The newest version of a dependency can be accepted by itself, but not together with the package above it. The install then takes the older version that is accepted with that package, and names the newer one as passed over with the reason: `(the platform accepted http 1.0.0 only with json 1.0.0)`, or, with several combinations, `(the platform accepted http 1.0.0 only with json 1.0.0 and x 1.0.0, or json 1.1.0 and x 2.0.0)`.

There is nothing to repair. Once the platform has accepted the newer version together with the package above it, `bell update` takes it. A plain `bell install` keeps the locked version while its graph is an accepted one.

## When no accepted graph exists

When versions satisfy every range, but the platform accepted no graph of them, the command fails with `version-not-accepted`. Its message names the package in the way with its version, the versions of the disputed dependency the platform accepted it with, and who requires another one, for at most three packages:

```text
The platform accepted a 1.0.0 only with b 1.0.0, which ^1.1.0 from the project app keeps out.
```

You have four ways out:

- Change the range that is in the way, here `^1.1.0` on `b`. When more than one is in the way, the fix of the error names each one to change.
- Take another version of the package, here of `a`.
- Wait until the platform has checked the two versions together.
- Waive the package with `bell add <name> --unsafe`, here `a`. You then build with versions whose proofs the platform has not accepted together. When the search for a graph without the accepted combinations gave up, the message says so and names no command, because nobody knows whether the waiver helps.

The fix of the error tells an AI agent to stop and ask its user before it waives anything.

## Unsafe dependencies

To build with a package the platform has not accepted, add it anyway:

```sh
bell add foo --unsafe
bell add foo@^1.2.0 --unsafe
```

`--unsafe` writes the package into `unsafeDependencies` of [rattlebell.json](/docs/manifest#unsafedependencies) and takes it out of `dependencies`; `bell add` without the flag moves it back. A name stands in one list only: `dependencies`, `unsafeDependencies`, or `failedProofDependencies`. `bell remove` removes a name from each of them.

It is also the only way to a version that is `uncheckable`. An entry never reaches a version the platform refused; for one, see [A version whose proof failed](#a-version-whose-proof-failed). A project whose entry took a refused version before this rule fails its install with `version-not-accepted`, unless the range holds another version. The fix is the command the error names.

An unsafe package orders the versions of its range by their state: the newest accepted version when there is one, else the newest one accepted only with another compiler than the pinned one, else the newest of the others (`pending`, `undecided`, `not-checked`, or `uncheckable`). The lockfile keeps its locked version, and yanked versions come last, as for any package. Each install names the newer versions it passed over, with their states.

Only the `unsafeDependencies` of your project waive the rule, as only its [overrides](/docs/dependencies#overrides) count. The `unsafeDependencies` of a path dependency are its dependencies, required like any other, and waive nothing; your project names such a package in its own list.

A package below an unsafe one does not come in under it: every package of the build that the platform has not accepted needs an entry of its own. So the list names each unchecked crate the build holds, a later version of an unsafe package cannot bring in a new unchecked package unnoticed, and one rule holds for every package that requires another. The error of such a package names the package that requires it and the command that waives it.

A waiver also lifts the [combinations](#versions-accepted-together) of the package it names, and of no package above it. A package above that the platform accepted only with another version of the waived one needs an entry of its own.

An entry of `unsafeDependencies` is a direct dependency of your project, also for a package that only another package requires. So once you waive such a package:

- your crate can name it, which does no harm, since a crate may leave a dependency unused;
- `bell tree`, `bell why`, `bell outdated`, and `bell ls` show it as direct;
- its range is one more requirement on the name; the command the error names carries a range that every current requirement satisfies, so it adds no conflict;
- it stays when the package that needed it leaves the graph, as any dependency does, until `bell remove` takes it out.

A path dependency names no version of the registry, so the platform rule does not apply to it; its own dependencies of the registry are required like any other. `unsafeDependencies` holds ranges only, never a path. An override changes the range of a name, never its waiver: the platform rule, its combinations included, applies inside the overridden range, and an overridden unsafe package orders its versions as above.

## A version whose proof failed

To build with a version the platform refused, name that one version:

```sh
bell add foo@1.2.0 --allow-failed-proof
```

The command shows what failed, such as each unproved goal with its place in the source, and names the compiler of the check when it is not the one the project pins. Then it asks you to type the name of the package as shown, and only that name goes on. Any other answer ends it with `confirmation-required`, and so does a run without a person at a terminal, as in CI or with `--json`; nothing is written then. No flag answers the question, and an AI agent leaves it to its user. When the command cannot show what failed, it stops before the question and says why.

The version then stands in `failedProofDependencies` of [rattlebell.json](/docs/manifest#failedproofdependencies), and its package leaves the list it stood in. The question guards the command, not the file: an entry you write into `rattlebell.json` by hand counts the same, and is your own decision.

- An entry covers its own package at that one version, also while the platform checks it anew, and no package above or below it. Only a version that reads as `uncheckable` later needs an entry in `unsafeDependencies` instead. As with an unsafe package, no [combination](#versions-accepted-together) binds it, and only the entries of your project count.
- Every install names the entry with its state.
- `bell update` never moves it. `bell add foo` puts the package back into `dependencies`, at a version the platform accepted, and `bell remove foo` takes it out.
- `bell pack` and `bell publish` refuse the project while an entry stands; see [Publishing with unsafe dependencies](#publishing-with-unsafe-dependencies).

A version the platform did not refuse needs no such entry: the command then writes nothing and names the one that fits, `bell add foo@1.2.0` or `bell add foo@1.2.0 --unsafe`.

## What an install reports

Below its summary, each install says what the platform checks mean for the project: the state of each package of `unsafeDependencies` and `failedProofDependencies`, or that the platform accepts it now and it no longer needs its entry, or that the platform accepted it only with other versions than the locked ones; and the newer versions passed over for each package the install added or moved. See [What an install reports](/docs/installing#what-an-install-reports), and [bell update](/docs/installing#bell-update) for the packages an update could not move.

## Publishing with unsafe dependencies

A published `rattlebell.json` carries no `unsafeDependencies`: `bell pack` and `bell publish` move each entry into `dependencies`, and print a notice that names them. A waiver is a decision of the project that builds, so a project that installs the package needs a version the platform accepted of each of them, together with the rest of its graph, or its own entry in `unsafeDependencies`. See [Publishing](/docs/publishing#what-a-package-carries).

An entry of `failedProofDependencies` moves nowhere: `bell pack` and `bell publish` refuse the project with `version-not-accepted` while one stands. A version whose proof failed is a risk you take for your own build, and a published package would hand it on to every project that installs it.

## Until the registry checks a package

Until a version has [its check](#what-the-platform-checks) and the answer is there, `bell` holds it back, and a range without another accepted version fails with `version-not-accepted`. Right after a publish, wait for the answer. To build with the version anyway, add the package to `unsafeDependencies`, as above.

A local or development registry is no exception. To install from one without `--unsafe`, its package documents must list an accepted check for each version, with the versions of its dependencies it was accepted with when it declares any; otherwise the project names the packages in `unsafeDependencies`.
