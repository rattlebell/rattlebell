# Checking

This page explains how `bell check` proves the project and its dependencies in a verified build of Rattle, what it reports for each package, and what it needs on the machine.

`bell build` compiles. `bell check` runs the whole verified build of Rattle through Bazel: the contracts, the theorem, and the typing of each crate, and the verdict of each program. The registry runs the same command on every published version; [Platform checker](/docs/platform-checker) describes the container it runs it in.

## What no run has proven yet

The platform checker runs `bell check` on each published version, with real Bazel and the proof kit of the registry: it has accepted packages, and it has met a goal that no proof answers. One part no run has seen work:

- No run has shown how Rattle prints a goal whose proof fails. `bell check` reads a refusal as Rattle `3237c14` prints a goal that no proof answers: a line `--> <path>:<line>:<column>` that places the function, and below it a line `goal <name>, line <n> : <statement>`. It takes the first goal of the text, with the place above it. A refusal in any other form reads as `undecided` with the text Rattle printed, never as `accepted`.

## bell check

```sh
bell check [--timeout <seconds>]
```

Run it in a project after `bell install`. `bell check`:

1. Loads the project, its `rattlebell.lock`, and the manifest of each installed package, as `bell build` does.
2. Finds the Rattle tree and checks that it holds what a verified build needs.
3. Writes a Bazel workspace under `.rattlebell/check/workspace/` of the project, anew on each run, and copies the sources of each package into it.
4. Checks that `bazel --version` prints the version the `.bazelversion` of the tree names.
5. Runs `bazel build --keep_going` over every crate of the project, and passes on each line Bazel prints.
6. Reads the build events Bazel wrote to `.rattlebell/check/build-events.json` and reports one result per package.

## The three states

Each package of the graph gets one result, the root project last, each after the packages it depends on. The library crates of Rattle are proved by the recorded results of the tree and get none.

- `accepted`: Bazel built the crate with every proof.
- `refused`: Rattle said no. A refusal carries either the step, `contracts`, `theorem`, `typing`, or `verdict`, with the failed goal and its place in the package, or the dependency that is refused, since a crate is never accepted while one below it is refused.
- `undecided`: the build did not decide. Its cause says why: a proving step failed in a text `bell check` cannot read, another step failed (a compiling step, a crash or a kill of the prover), a dependency is undecided, the timeout stopped the build, or Bazel ended on its own.

For a person, `bell check` prints one line per package and a count:

```text
geometry 1.0.0: accepted
app 1.0.0: refused in the theorem step, goal overflow_add-result, line 4 : (count.result + 1) < (2 ^ 8) at src/main.rt:3:1
2 packages: 1 accepted, 1 refused, 0 undecided.
```

## Exit status

| Status | Outcome                                               |
| ------ | ----------------------------------------------------- |
| `0`    | Every package is accepted.                            |
| `1`    | An error before the build, such as `bazel-not-found`. |
| `2`    | A package is refused.                                 |
| `3`    | No package is refused, and a package is undecided.    |

## --timeout

```sh
bell check --timeout 3600
```

`--timeout` bounds each run of Bazel to that many seconds, a whole number from 1: the probe of `bazel --version`, and then the build. On the timeout, `bell check` asks Bazel to stop with SIGINT, so it cancels its actions and closes its files, and ends it with SIGKILL 10 seconds later. Both signals reach every process Bazel started, such as the Bazel a Bazelisk runs. What the build decided before stays decided; every other package is `undecided` with the cause `timed-out`. A probe that outlasts the timeout, such as a Bazelisk that is still downloading its Bazel, ends `bell check` with `bazel-probe-timed-out` before the build. Without `--timeout` Bazel runs until it ends.

Ctrl-C reaches Bazel the same way: `bell check` passes the SIGINT on to Bazel and its processes, and reports what Bazel decided before it stopped.

## The JSON result

With `--json`, the outcome is `{ "ok": true, "result": { "packages": [...] } }`, one entry per package:

```json
{
  "ok": true,
  "result": {
    "packages": [
      { "name": "geometry", "version": "1.0.0", "state": "accepted" },
      {
        "name": "app",
        "version": "1.0.0",
        "state": "refused",
        "refusal": {
          "kind": "goal-failed",
          "step": "theorem",
          "goal": "overflow_add-result, line 4 : (count.result + 1) < (2 ^ 8)",
          "place": { "path": "src/main.rt", "line": 3, "column": 1 }
        }
      }
    ]
  }
}
```

A refusal by a dependency is `{ "kind": "dependency-refused", "name": ..., "version": ... }`. An undecided entry carries a `cause` with a `kind` of `refusal-unread`, `step-failed`, `dependency-undecided`, `timed-out`, or `bazel-ended`; a failed step keeps the text the action printed, at most 16,000 characters, as `diagnostic`. The lines of Bazel come as events of the kind `compiler-output`; see [JSON output](/docs/json-output).

## The Rattle tree

A verified build needs a whole Rattle tree, not just the compiler. `bell check` takes it from the first of these that applies:

1. `RATTLE_HOME`, when it is set: the folder `rattle` of a checkout of the [Rattle repository](https://github.com/anthropics/rattle) in which you bootstrapped the compiler and recorded the results with `bazel build --define checked=record`. It stands before any pinned toolchain, and a relative path counts from the folder you run `bell` in.
2. Otherwise the machine must be x86-64 Linux with AVX2, as for [bell build](/docs/building#how-bell-build-finds-the-compiler), and the tree is the proof kit of the toolchain the project pins, from the store. Without a pin `bell check` ends with `toolchain-not-pinned`, with a pin the lockfile does not lock with `toolchain-not-installed`, and without the kit in the store with `proof-kit-not-installed`, whose fix is `bell toolchain install --proof-kit`. `bell check` itself installs nothing.

Either tree must hold these paths, or `bell check` ends with `rattle-tree-incomplete` and names each one missing:

- `MODULE.bazel`
- `.bazelversion`
- `bazel/rules.bzl`
- `build/rattle`, an executable file
- `build/checked/`, a folder

## The proof kit

A proof kit is the Rattle tree of one toolchain, prepared for a verified build: the folder `rattle` of the Rattle repository at the commit of the toolchain, with the compiler of the toolchain at `build/rattle` and the recorded results of the logic and the library in `build/checked/`. With them Bazel takes the proofs of the library as recorded instead of checking them again.

It lives read-only in the store, keyed exactly as its toolchain. It is a whole tree, apart from the toolchain, because Bazel takes one tree for the module `rattle` and takes the recorded results only beside the compiler that recorded them. A kit that lacks a path of [the list above](#the-rattle-tree) is damaged, and `bell check` ends with `rattle-tree-incomplete`, whose fix installs it again.

`bell toolchain install --proof-kit` installs it; where it stands in the store and how an install replaces it, see [Toolchains](/docs/toolchains#the-store).

## Bazel

`bell check` runs `bazel` from the `PATH`. Install [Bazelisk](https://bazel.build/install/bazelisk) as `bazel`, as the README of Rattle asks: it runs the version the `.bazelversion` of the workspace names, which `bell check` copies from the tree. Without a `bazel`, `bell check` ends with `bazel-not-found`; with one that prints another version, with `bazel-version-mismatch`.

The build runs with `--define=checked=take`, `--sandbox_default_allow_network=false`, and `--incompatible_strict_action_env`, so no action reaches the network and none reads the variables of your shell. No variable of `bell` itself, such as `RATTLEBELL_TOKEN`, reaches Bazel.

## The machine

A check runs where Rattle runs: x86-64 Linux with AVX2. The first run of a workspace needs the network: Bazel fetches the Bazel modules Rattle depends on, as named in the `MODULE.bazel` of the tree, and keeps them in its cache for later runs.

The cost: the README of Rattle asks for 16 GiB of memory and about 10 GB of disk for a verified build. A proof kit takes about 4 GB of disk: 3 GB of recorded results, and the library, which the kit holds a second time beside the toolchain. How much room its install needs at once, and when its compiler takes room of its own, is in [Toolchains](/docs/toolchains#the-store).

The owner of rattlebell measured the Bazel build `bell check` runs by hand, on an x86-64 Linux machine with 16 vCPUs and 64 GB of memory, with Bazel 9.3.1 and Rattle at commit `3237c1496bb7566637d2bacf51c67d8c984d4e56`. The platform checker, on a task of 8 vCPUs and 32 GB, checks a small package in two to three minutes: 40 to 55 s for the install of the toolchain and the proof kit, and 40 to 100 s for the build.

- Recording the results of the logic and the library of Rattle once, with `bazel build --define checked=record`, took 307 s with a peak of 15.3 GB of memory, and left 30 tar files of 3.0 GB.
- The Rattle tree takes 1.1 GB of disk, and the output base of Bazel 4.9 GB.
- A tiny package checked in about 59 s cold and about 5 s warm, on 6 CPUs.

## The proof declaration does not count

`bell check` proves each crate whole. It ignores the `proof` of `rattlebell.json`, its `unprovedModules` and its `axioms`, which the registry shows as declared and nothing verifies; see [Manifest](/docs/manifest#proof). A crate whose proofs need an axiom it does not declare, or leave a module unproved, is refused where they do.

## What runs on the machine

- `bell` writes every `BUILD.bazel` of the workspace itself, and copies only the sources the rules of Rattle read: the `.rt` and `.rs` files under `src/`, and the `.antt` files under `specs/`, `lemmas/`, and `proofs/`. A `BUILD.bazel` a package carries never enters the workspace, so no build file of a package runs.
- Bazel runs the rules of the Rattle tree, with no network for an action.
- Rattle reads the source and the proofs of every package. Upstream states that a check does not defend against hostile source, dependencies, or build files, nor against a forged or shared Bazel cache. Check a package you do not trust on a machine you can throw away, and share Bazel's cache with no one you do not trust.
