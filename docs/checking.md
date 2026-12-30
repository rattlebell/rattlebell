# Checking

This page explains how `bell check` proves the project and its dependencies, what it answers for each package, and what it needs on the machine.

`bell build` compiles. `bell check` proves: that each function keeps its contract, for the project and for every package it depends on. It is the one command that gives a verdict. The verdict is about the contracts as they stand, so a contract that promises nothing is accepted too; [bell lint](/docs/linting) finds such a contract. It runs no test; [bell test](/docs/testing) does, and says beside its count what an earlier proof of the same sources showed.

## bell check

```sh
bell check [--timeout <seconds>]
```

Run it in a project after `bell install`. `bell check`:

1. Loads the project, its `rattlebell.lock`, and the manifest of each installed package, as `bell build` does.
2. Finds [where the compiler runs](/docs/building#where-the-compiler-runs) on this machine.
3. Takes the pinned toolchain and its [proof kit](/docs/toolchains#proof-kits) from the store, and downloads first what the store lacks. With [--offline](/docs/offline) it ends with `not-stored` instead.
4. Copies the sources of each package into a new, empty folder of [the store](/docs/installing#the-store), and runs the proof there.
5. Answers for each package, and removes the folder.

When the project holds other packages than `rattlebell.lock` locks, `bell check` stops in the first step with `not-installed`, so a verdict speaks of the locked packages alone; see [A current install](/docs/building#a-current-install).

The folder is new on each run, so nothing an earlier run left can change an answer, and every check does the whole work. A `bell check` that something killed can leave its folder behind, `<RATTLEBELL_HOME>/store/.check-` and more characters; the next `bell check` removes it, or, where the killed one ran on another machine or in another container, the first `bell check` after 7 days.

Any number of checks of one project can run side by side, also beside another command that runs the compiler, and you can go on to edit while one runs: it judges the sources it copied.

## The four answers

Each package gets one answer, each after the packages it depends on, the project itself last. The library of Rattle belongs to the toolchain and gets none.

- `accepted`: every function of the package is proved, those of its programs and of its [internal crates](/docs/manifest#internal-crates) included. Where a proof rests on trust in the contract of a function of another language, the answer names that function.
- `refused`: the proof found a fault, and will find it on each run:
  - goals stay unproved. The answer names each goal with its place, its function, and what it says, up to a limit, and how many there are;
  - the compiler rejects a source of the package; see [A rejected source](#a-rejected-source);
  - a package it depends on is refused.
- `undecided`: the proof did not come to an answer, which says nothing about the package. The timeout of `--timeout` stopped it, the run ended at what it found in another package before it decided this one, or the proof system ended without a verdict, such as for lack of memory or of disk space. So a refused project can leave its dependencies `undecided`.
- `uncheckable`: the proof system cannot judge the package, which is no fault found in it. The package uses something the proof system does not check, such as an axiom or an included file, which the answer [names](#the-json-result); or it calls functions of another language where no proof reaches them; or a package it depends on is uncheckable.

When every package is accepted, `bell check` says so, and on a terminal rings its bell once:

```text
  ◆ Every contract holds

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    36 of 36 packages proved

  bell check runs no test, bell test does
```

Otherwise it counts the packages by their answer and names each one that is not accepted, with its cause and a line for each goal:

```text
  ✗ 2 of 2 packages are not proved

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    ■ refused      1    50 %
    ■ undecided    1    50 %

  ✗ app 1.0.0   refused, with 1 unproved goal
    src/main.rt:4:5 in add_one: overflow_add-result : (args.count + 1) < (2 ^ 8)

  The proof ended there, before it decided 1 package

  bell check runs no test, bell test does

  Next   bell prove   work on the open goals
```

What an accepted package takes on trust stands below, in both cases. `--verbose` names the accepted packages too, and the [plain form](/docs/commands#output) has a line for every package. A goal starts with its name, here `overflow_add-result`; see [Read the output](/docs/proving#read-the-output).

When a project that was accepted is refused after an update of its dependencies, [bell bisect](/docs/finding-a-broken-update) finds the package and the version that broke it.

## A rejected source

A misspelled name in `specs/`, a syntax error in `proofs/`, or a type error in `src/` is a mistake the compiler finds at a place in the package, and finds again on each run. `bell check` refuses the package for it, and each package above it, which builds on it:

```text
✗ geometry 1.0.0   refused, since the compiler rejects its source at src/lib.rt:4:5: expected `u8`, found `bool`
✗ app 1.0.0        refused, since its dependency geometry 1.0.0 is refused
```

## Find the source

In [VS Code](/docs/vscode#proofs-in-problems), run **rattlebell: Check contracts and show results in Problems (bell check)**. Choose a goal or a rejected source in Problems to open the file at the reported line.

On GitHub Actions, [annotations](/docs/ci#checking-the-proofs) point to the lines of open goals and rejected sources in the project.

## The verdict of a library

What a package rests on shows only in a program that links it. So where the project itself is a library without a program, the proof puts a small program above it that does nothing but link it. The answer for the library is then as strong as one for a package below a program. The same program links each [internal crate](/docs/manifest#internal-crates) of the project that no program of it uses, so one that nothing uses is proved too.

## The programs of the project

One check proves the project with every [program below `bins/`](/docs/manifest#programs), and gives one answer for all of it. So the project is `accepted` only when each of its programs is proved, and a goal that stays open in one of them refuses the project, at a place such as `bins/serve/src/main.rt`. The same holds for an internal crate, at a place such as `crates/codec/src/lib.rt`.

## Exit status

| Status | Outcome                                                                       |
| ------ | ----------------------------------------------------------------------------- |
| `0`    | Every package is accepted.                                                    |
| `1`    | An error, such as `toolchain-not-pinned`, and no answer about any package.    |
| `2`    | A package is refused, also for a [rejected source](#a-rejected-source) alone. |
| `3`    | No package is refused, and at least one package is undecided or uncheckable.  |

## --timeout

```sh
bell check --timeout 3600
```

`--timeout` bounds the proof to that many seconds, a whole number from 1. It does not bound the download of a toolchain before it. When the time runs out, every package is `undecided` with the cause `timed-out`, also one with an open goal the proof had already reported: the lines on stderr are all that is left of it. Without `--timeout` the proof runs until it ends.

Ctrl-C stops the proof as well.

## The JSON result

With `--json`, the outcome says what the check was made with, and holds one entry per package:

```json
{
  "ok": true,
  "result": {
    "projectFolder": "/work/app",
    "compiler": {
      "distribution": "rattle-foundation",
      "version": "0.1.0-preview.3",
      "commit": "5e4eded2ac5599c3f13a62d70219694c4853e85e",
      "target": "x86_64-linux"
    },
    "provenance": {
      "compilerIntegrity": "sha256-M1Jbpl23hklOGxNb0G1pN9/n0iJnJH5o9sCZgKZnbMU=",
      "buildIntegrity": "sha256-9S3dTIS9zMB+1hBepQjG5SikPk34H1w4z7Q9X0aIsJc=",
      "proofKitIntegrity": "sha256-w24Aw9R6IVdFM230dJjmN1JP8h0mWZQG1hwmKQZ0rUQ=",
      "proofSystem": { "name": "cargo-rattle", "methodVersion": 3 },
      "bellVersion": "0.16.0"
    },
    "packages": [
      {
        "name": "geometry",
        "version": "1.0.0",
        "answer": {
          "state": "undecided",
          "cause": { "kind": "not-reached" }
        }
      },
      {
        "name": "app",
        "version": "1.0.0",
        "answer": {
          "state": "refused",
          "cause": {
            "kind": "goals-unproved",
            "goals": [
              {
                "place": { "path": "src/main.rt", "line": 4, "column": 5 },
                "functionName": "add_one",
                "message": "overflow_add-result : (args.count + 1) < (2 ^ 8)"
              }
            ],
            "goalCount": 1
          }
        }
      }
    ]
  }
}
```

- `compiler` names the release of Rattle the proof was made with.
- `truncatedErrors` appears when the compiler reports more errors than it listed. For example, `{"found":120,"listed":100}` means it left 20 errors out. These counts cover the steps whose lists were cut, across the run. `listed` is `null` if the compiler gave only the total. One error can hold several goals, so the number of missing goals is unknown.
- `provenance` holds the integrity of the compiler itself and of the two archives of the toolchain, the proof system with the version of its method, and the version of `bell`. The version of the method rises only when what `accepted` means changes; see [What the platform checks](/docs/platform-checks#what-the-platform-checks), which proves published versions the same way.
- Each `answer` has a `state` and a `cause` with a `kind`:

| State         | Kind                     | Further fields                                                                             |
| ------------- | ------------------------ | ------------------------------------------------------------------------------------------ |
| `accepted`    | `proved`                 | `assumed`, with the `functionNames` taken on trust, and `isComplete`, false for maybe more |
| `refused`     | `goals-unproved`         | `goals`, the first ones, and `goalCount`, how many the compiler reported for this package  |
| `refused`     | `source-rejected`        | `message`, and `place`, `null` for an error of the whole package                           |
| `refused`     | `dependency-refused`     | `name` and `version` of the dependency                                                     |
| `undecided`   | `timed-out`              | `timeoutSeconds`                                                                           |
| `undecided`   | `not-reached`            | none: the run ended at another package before it decided this one                          |
| `undecided`   | `no-verdict`             | `message`, with what the proof system said last                                            |
| `uncheckable` | `setting-unsupported`    | `settings`, the names below of what the package uses                                       |
| `uncheckable` | `foreign-call`           | `functionNames`, empty where the proof system does not name them                           |
| `uncheckable` | `dependency-uncheckable` | `name` and `version` of the dependency                                                     |

The names in `settings`, for what the proof system does not check:

- `axioms` and `unproved`: the manifest [declares](#what-the-proof-declaration-does) an axiom or an unproved module.
- `root`: the [root file](/docs/manifest#root) has another path than the four Rattle takes.
- `include`: the code takes in a file with `include_str!` or `include_bytes!`.
- `language-feature`: the code is valid, but the proofs of the compiler do not support a part of it yet.
- `global-allocator`: a library sets an allocator of its own.

The lines of the proof system come as events of the kind `compiler-output`; see [JSON output](/docs/json-output).

## The machine

`bell check` runs where `bell build` does; see [Where the compiler runs](/docs/building#where-the-compiler-runs). It takes no `--target`: on every machine its answers are about x86-64 Linux, and say nothing of a program [built for a Mac](/docs/building#build-natively-on-a-mac).

A toolchain with its proof kit takes about 3.3 GB of disk, once for all projects. On an x86-64 Linux machine with 4 CPUs, the check of a small program with two dependencies took 15 to 19 s.

## Check in Docker

[Build in Docker](/docs/building#build-in-docker) says what holds for every container `bell` starts, and how a fault of the emulation shows.

Docker Desktop gives its containers a part of the memory of the machine, set under Settings, Resources. A proof that runs out of it leaves packages `undecided`.

## What the proof declaration does

The `proof` of `rattlebell.json` is what a publisher says about the package; see [Manifest](/docs/manifest#proof). `bell check` takes no claim of it as proved. A package that declares an axiom or an unproved module there gets the answer `uncheckable`, since the proof system does not check either.

## What runs on the machine

`bell check` runs the tool, the compiler, and the prover of the pinned toolchain, and no program of a package. They read copies of the sources of each package, and a link among those is never followed.

The compiler and the prover read those sources with the rights they have, which on x86-64 Linux are those of your user. See [Security](/docs/security#building-and-proving-a-package) for what that means and what to do with a package you do not trust.
