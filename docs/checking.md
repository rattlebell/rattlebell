# Checking

This page explains how `bell check` proves the project and its dependencies in a verified build of Rattle, what it reports for each package, and what it needs on the machine.

`bell build` compiles. `bell check` runs the whole verified build of Rattle through Bazel: the contracts, the theorem, and the typing of each crate, and the verdict of a program that links it. The registry runs the same command on every published version; [Platform checker](/docs/platform-checker) describes the container it runs it in.

## What no run has proven yet

The platform checker runs `bell check` on each published version, with real Bazel and the proof kit of the registry: it has accepted packages, and it has met a goal that no proof answers. Two parts no run has seen work:

- No run has shown `bell check` on an Arm machine other than a Mac with Apple silicon, such as one with Arm Linux. The [check in Docker](#check-in-docker) has run on a Mac with Apple silicon, on an Intel Mac, whose times stand in [Memory and time](#memory-and-time), and on one x86-64 Linux machine, made to take the Docker route: there it accepted an example of the repository of rattlebell, and refused a changed copy of it with its goal and place. No check in Docker has used a `RATTLE_HOME` checkout that was built from source. The one run with `RATTLE_HOME` took a tree made from the proof kit.
- No run has shown a [native build on an Apple silicon Mac](/docs/building#build-natively-on-an-apple-silicon-mac), and such a build would prove nothing: `bell build --target aarch64-darwin` leaves a program that is tested, not proved. `bell check` has no such option. It checks for x86-64 Linux on every machine, and the platform accepts nothing else.

## bell check

```sh
bell check [--timeout <seconds>]
```

Run it in a project after `bell install`. `bell check`:

1. Loads the project, its `rattlebell.lock`, and the manifest of each installed package, as `bell build` does.
2. Finds the Rattle tree and checks that it holds what a verified build needs.
3. Writes a Bazel workspace under `.rattlebell/check/workspace/` of the project, anew on each run, copies the sources of each package into it, and adds a generated program for each library; see [The verdict of a library](#the-verdict-of-a-library). It also writes there what spares Bazel downloads; see [What Bazel downloads](#what-bazel-downloads).
4. Checks that `bazel --version` prints the version the `.bazelversion` of the tree names.
5. Runs `bazel build --keep_going` over every crate of the project and every generated program, passes on each line Bazel prints, and says how long Bazel took to start, for its fetches, for the analysis, and for the actions.
6. Reads the build events Bazel wrote to `.rattlebell/check/build-events.json`, and in what Rattle built of each library the declarations nothing proves, and reports one result per package.

On macOS and on Linux on a processor other than x86-64, the steps 4 and 5 run in a container; see [Check in Docker](#check-in-docker). The results, the exit status, and the output of `--json` have the same form on either route.

## The three states

Each package of the graph gets one result, the root project last, each after the packages it depends on. The library crates of Rattle are proved by the recorded results of the tree and get none.

- `accepted`: Bazel built the crate with every proof, its verdict passed, and nothing it rests on stands open.
- `refused`: Rattle said no. A refusal carries one of four things:
  - the step, `contracts`, `theorem`, `typing`, or `verdict`, with every failed goal and the place of its function in the package;
  - the message of Rattle and its place, where Rattle rejects a file of the package; see [A rejected source](#a-rejected-source);
  - the dependency that is refused itself, since the crate builds on it;
  - the open assumptions, each by its name: what the crate rests on and nobody proved; see [Open assumptions](#open-assumptions).
- `undecided`: the build did not decide. Its cause says why: a proving step failed in a text `bell check` cannot read, another step failed without an error in a file of the package (a compiling step, a crash or a kill of the prover), a dependency did not build and is undecided, `bell check` cannot read the declarations of the library, the timeout stopped the build, or Bazel ended on its own.

`bell check` reads the errors of Rattle in the form Rattle `3237c14` prints them, which nobody documents: a line `error: <message>`, below it a line `--> <path>:<line>:<column>` that places the error, and for a function with open goals one line `goal <name>, line <n> : <statement>` per goal. A text in any other form reads as `undecided` with the text Rattle printed, never as `accepted`.

For a person, `bell check` prints one line per package, below a refused one a line for each further goal, and a count:

```text
geometry 1.0.0: accepted
app 1.0.0: refused in the theorem step, goal overflow_add-result, line 4 : (count.result + 1) < (2 ^ 8) at src/main.rt:3:1
  goal overflow_mul-result, line 9 : (args.a * 2) < (2 ^ 8) at src/main.rt:8:1
2 packages: 1 accepted, 1 refused, 0 undecided.
```

It names the goals of the step that failed, up to the limit of [The JSON result](#the-json-result) per package.

## A rejected source

A misspelled name in `specs/`, a syntax error in `proofs/`, a type error in `src/`, or a hole left in a proof is a mistake Rattle finds at a place in the package, and finds again on each run. `bell check` refuses the package for it, whichever step found it, and names the first one:

```text
app 1.0.0: refused, since Rattle rejects its source: `lbt` is not in scope at specs/Lib.antt:7:20
```

Where the same step also names goals, the refusal names the goals. An error Rattle calls a compiler bug or an internal error, and one without a place in the package, leaves the package `undecided`.

A rejected source refuses its own package and each package above it, which builds on it:

```text
geometry 1.0.0: refused, since Rattle rejects its source: expected `u8`, found `bool` at src/lib.rt:9:13
app 1.0.0: refused, since its dependency geometry 1.0.0 is refused
2 packages: 0 accepted, 2 refused, 0 undecided.
```

The [platform checker](/docs/platform-checker#what-the-checker-does) answers `undecided` for a version that is refused only this way, since the registry does not know a rejected source as a refusal.

## The verdict of a library

Rattle gives a verdict to a program alone: it says whether anything the program links still rests on something nobody proved. A library by itself gets none, so its own build passes also when its proofs rest on a declaration without a proof. `bell check` therefore writes a small program for each library, which links the library and does nothing else, and takes the verdict of that program as the verdict of the library.

The verdict names a declaration only where something uses it. So `bell check` also reads the declarations from what Rattle built of the library, and refuses the library for each one, used or not.

A crate waits only for the own build of the crates below it, not for their verdicts, and its own verdict decides it. So a crate that defines a function a library below it only declares is accepted, though the library alone is refused. A crate that uses such a library and defines nothing is refused, by the same name.

## Open assumptions

A refusal of the kind `assumption-open` lists at most 50 items, each with what it is:

- `extern-item`: an item of an `extern "Rattle"` block. The library declares it with its contract, and leaves the proof to a crate above. To be accepted, the library must hold the item itself, with its proof, in place of the declaration. A crate above can define it with `#[unsafe(defines(geometry::claimed_area))]`; that crate is then accepted, the library is not.
- `foreign`: a function of another language, such as one of an `extern "C"` block. No proof of Rattle reaches it. To be accepted, the crate must do without the declaration, also where it calls the function nowhere.
- `unproved-module`: an item that its crate leaves out of its theorem, such as one of the library of Rattle. To be accepted, the crate must not use it.

```text
geometry 1.0.0: refused, since nothing proves geometry::claimed_area (an extern "Rattle" declaration)
```

What Rattle writes of a library has no documented form. When `bell check` cannot read the declarations in it, or finds none in the part of the library of Rattle that is known to hold some, it never takes that for a library without declarations: the library stays `undecided` with the cause `declarations-unread`. What the verdict refused stays refused. A library whose text literals spell such a declaration, such as `"geometry::extern-area"` in the crate `geometry`, reads the same way.

## Exit status

| Status | Outcome                                                                       |
| ------ | ----------------------------------------------------------------------------- |
| `0`    | Every package is accepted.                                                    |
| `1`    | An error, such as `bazel-not-found`, and no result about any package.         |
| `2`    | A package is refused, also for a [rejected source](#a-rejected-source) alone. |
| `3`    | No package is refused, and a package is undecided.                            |

## --timeout

```sh
bell check --timeout 3600
```

`--timeout` bounds the probe of `bazel --version`, and then the build, to that many seconds each, a whole number from 1. A [second build](#what-bazel-downloads) gets the time the first one left. On the timeout, `bell check` asks Bazel to stop with SIGINT, so it cancels its actions and closes its files, and ends it with SIGKILL 10 seconds later. Both signals reach every process Bazel started, such as the Bazel a Bazelisk runs. What the build decided before stays decided; every other package is `undecided` with the cause `timed-out`. Where the timeout stops a second build and the results of the first one stand, the cause is that of the first, and a line on stderr names the timeout. A probe that outlasts the timeout, such as a Bazelisk that is still downloading its Bazel, or a Docker that is still downloading the image, ends `bell check` with `bazel-probe-timed-out` before the build. Without `--timeout` Bazel runs until it ends.

Ctrl-C reaches Bazel the same way: `bell check` passes the SIGINT on to Bazel and its processes, and reports what Bazel decided before it stopped. In Docker, both end the build inside the container, and `bell check` removes a container that outlives its client.

## The JSON result

With `--json`, the outcome says what the check was made with, and holds one entry per package:

```json
{
  "ok": true,
  "result": {
    "target": "x86_64-linux",
    "provenance": {
      "checkRule": 2,
      "toolchainIntegrity": "sha256-9S3dTIS9zMB+1hBepQjG5SikPk34H1w4z7Q9X0aIsJc=",
      "proofKitIntegrity": "sha256-w24Aw9R6IVdFM230dJjmN1JP8h0mWZQG1hwmKQZ0rUQ=",
      "bellVersion": "0.4.0"
    },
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
        },
        "goals": [
          {
            "goal": "overflow_add-result, line 4 : (count.result + 1) < (2 ^ 8)",
            "place": { "path": "src/main.rt", "line": 3, "column": 1 }
          },
          {
            "goal": "overflow_mul-result, line 9 : (args.a * 2) < (2 ^ 8)",
            "place": { "path": "src/main.rt", "line": 8, "column": 1 }
          }
        ]
      }
    ]
  }
}
```

- `target` is the target every crate was built for.
- `provenance` names the rule of the check, the integrities of the archives the toolchain and its proof kit were installed from, and the version of `bell`. The rule is a number that rises whenever `accepted` comes to mean more; see [What the platform checks](/docs/platform-checks#what-the-platform-checks). Both integrities are `null` for the tree of `RATTLE_HOME`, which no archive gave, and that of the proof kit also where the store holds no record of it.

`goals` stands beside a refusal of the kind `goal-failed` and holds every goal of the failed step, at most 100, the one of the `refusal` first.

A [rejected source](#a-rejected-source) is `{ "kind": "source-rejected", "message": ..., "place": { "path": ..., "line": ..., "column": ... } }`. A refusal by a dependency is `{ "kind": "dependency-refused", "name": ..., "version": ... }`, one for open assumptions `{ "kind": "assumption-open", "assumptions": [{ "kind": "extern-item", "name": "geometry::claimed_area" }] }`. An undecided entry carries a `cause` with a `kind` of `refusal-unread`, `step-failed`, `dependency-undecided`, `declarations-unread`, `timed-out`, or `bazel-ended`; a failed step keeps the text the action printed, at most 16,000 characters, as `diagnostic`. The lines of Bazel come as events of the kind `compiler-output`, and how long Bazel took as one of the kind `notice`; see [JSON output](/docs/json-output).

`result` also holds `hostFault` when a fault of the machine ended a step of a check in Docker; see [A fault of the machine](#a-fault-of-the-machine).

## The Rattle tree

A verified build needs a whole Rattle tree, not just the compiler. `bell check` takes it from the first of these that applies:

1. `RATTLE_HOME`, when it is set: the folder `rattle` of a checkout of the [Rattle repository](https://github.com/anthropics/rattle) in which you bootstrapped the compiler and recorded the results with `bazel build --define checked=record`. It stands before any pinned toolchain, and a relative path counts from the folder you run `bell` in. Its compiler is a program for x86-64 Linux, also in a checkout that lies on another machine.
2. Otherwise the proof kit of the toolchain the project pins, from the store. Without a pin `bell check` ends with `toolchain-not-pinned`, with a pin the lockfile does not lock with `toolchain-not-installed`, and without the kit in the store with `proof-kit-not-installed`, whose fix is `bell toolchain install --proof-kit`. `bell check` itself installs nothing.

Either tree must hold these paths, or `bell check` ends with `rattle-tree-incomplete` and names each one missing:

- `MODULE.bazel`
- `.bazelversion`
- `bazel/rules.bzl`
- `build/rattle`, an executable file
- `build/checked/`, a folder

## The proof kit

A proof kit is the Rattle tree of one toolchain, prepared for a verified build: the folder `rattle` of the Rattle repository at the commit of the toolchain, with the compiler of the toolchain at `build/rattle` and the recorded results of the logic and the library in `build/checked/`. With them Bazel takes the proofs of the library as recorded instead of checking them again.

It lives read-only in the store, keyed exactly as its toolchain. It is a whole tree, apart from the toolchain, because Bazel takes one tree for the module `rattle` and takes the recorded results only beside the compiler that recorded them. A kit that lacks a path of [the list above](#the-rattle-tree) is damaged, and `bell check` ends with `rattle-tree-incomplete`, whose fix installs it again.

A kit may also carry the downloads of Bazel, in `offline/MODULE.bazel.lock` and `offline/repository-cache/`; see [What Bazel downloads](#what-bazel-downloads). A kit without them, or with one of the two alone, works all the same.

`bell toolchain install --proof-kit` installs it; where it stands in the store and how an install replaces it, see [Toolchains](/docs/toolchains#the-store).

## Bazel

On x86-64 Linux, `bell check` runs `bazel` from the `PATH`. Install [Bazelisk](https://bazel.build/install/bazelisk) as `bazel`, as the README of Rattle asks: it runs the version the `.bazelversion` of the workspace names, which `bell check` copies from the tree. Without a `bazel`, `bell check` ends with `bazel-not-found`; with one that prints another version, with `bazel-version-mismatch`. In Docker, `bell check` runs the Bazelisk of the image, so your machine needs no `bazel`.

The build runs with `--define=checked=take`, `--sandbox_default_allow_network=false`, and `--incompatible_strict_action_env`, so no action reads the variables of your shell, and none reaches the network where Bazel takes its linux-sandbox. Bazel takes that sandbox only where it can create a user namespace, which a container without privileges cannot; see [What runs on the machine](#what-runs-on-the-machine). No variable of `bell` itself, such as `RATTLEBELL_TOKEN`, reaches Bazel.

### What Bazel downloads

Bazel downloads the Bazel modules Rattle depends on, as named in the `MODULE.bazel` of the tree, and keeps them in its cache for later runs. `bell check` spares it the downloads no result depends on:

- The workspace gets the `MODULE.bazel.lock` of the Rattle tree, which names each module file by its hash. Bazel then finds them in its cache, so a second check of a project downloads nothing.
- Rattle builds its prover `antt` from source, with a Rust toolchain. No step of a check runs the prover, since the check takes the recorded results. `bell check` puts a stand-in in its place, so Bazel downloads neither the toolchain nor the crates of the prover. The stand-in always fails, so it can never pass for a proof.
- Where the [proof kit](#the-proof-kit) carries the downloads of Bazel, the build takes them from there, and needs no network. Only Bazelisk still downloads its Bazel once.

The lockfile comes from the tree on each run, and `bell check` keeps none between runs, since code that a package gets to run in a step could change a kept one.

When this build ends with a crate still open and no failed step of a package to explain it, such as for a damaged lockfile, `bell check` says so, writes the workspace anew, and builds once more without any of this. The results of the second build count, unless it decides fewer packages than the first one did, such as on the timeout or without a network; then those of the first one stand. `bell check` never mixes the packages of the two, so a fault in what spares the downloads costs time and changes no result. A [fault of the machine](#a-fault-of-the-machine) stands beside the results whichever of the two builds it ended, as long as a package is still open. A timeout, an interrupt, and a kill start no second build.

## The machine

Rattle runs on x86-64 Linux with AVX2 only. Where a check runs depends on the machine:

- On x86-64 Linux, `bell check` runs Bazel directly. Without AVX2 it ends with `host-unsupported`, unless `RATTLE_HOME` is set, whose compiler it starts without that question.
- On macOS and on Linux on any other processor, it runs Bazel in Docker; see [Check in Docker](#check-in-docker).
- On Windows, it ends with `host-unsupported`.

The first run needs the network, unless the proof kit carries the downloads of Bazel; see [What Bazel downloads](#what-bazel-downloads). A later run of the same project needs none.

The cost: the README of Rattle asks for 16 GiB of memory and about 10 GB of disk for a verified build. A proof kit takes about 4 GB of disk: 3 GB of recorded results, and the library, which the kit holds a second time beside the toolchain. How much room its install needs at once, and when its compiler takes room of its own, is in [Toolchains](/docs/toolchains#the-store).

The owner of rattlebell measured the Bazel build `bell check` runs by hand, on an x86-64 Linux machine with 16 vCPUs and 64 GB of memory, with Bazel 9.3.1 and Rattle at commit `3237c1496bb7566637d2bacf51c67d8c984d4e56`. The platform checker, on a task of 8 vCPUs and 32 GB, checked a small package in two to three minutes: 40 to 55 s for the install of the toolchain and the proof kit, and 40 to 100 s for the build, which at that time still downloaded a Rust toolchain.

- Recording the results of the logic and the library of Rattle once, with `bazel build --define checked=record`, took 307 s with a peak of 15.3 GB of memory, and left 30 tar files of 3.0 GB.
- The Rattle tree takes 1.1 GB of disk, and the output base of Bazel 4.9 GB.

On an x86-64 Linux machine with 4 CPUs and 15 GB of memory, with the proof kit of the same commit, `bell check` itself took, for the three examples of the repository of rattlebell:

| Example                 | Crates | First check | Second check, with nothing changed |
| ----------------------- | ------ | ----------- | ---------------------------------- |
| `bell_example_greeting` | 1      | 35 s        | 13 s                               |
| `bell_example_shout`    | 2      | 43 s        | 11 s                               |
| `bell_example_app`      | 3      | 42 s        | 11 s                               |

Of a first check, about 5 s are downloads, and 24 to 32 s the actions, most of them for the library of Rattle: Bazel unpacks its recorded results and compiles it. A second check spends its time on the start of Bazel and on the analysis.

## Check in Docker

On macOS and on Linux on a processor other than x86-64, `bell check` runs Bazel in a container. `bell` itself stays on your machine: it writes the workspace, starts the container, and forms the results from the build events. [Build in Docker](/docs/building#build-in-docker) says what holds for every container `bell` starts: the need for Docker, the emulation, the paths, and the user.

The container of a check:

- is the public image `ghcr.io/rattlebell/checker`, pinned by the digest of its `linux/amd64` image, the image the registry checks with; [What the image holds](/docs/platform-checker#what-the-image-holds) lists its content. Docker downloads about 260 MB on the first run and keeps about 900 MB;
- mounts the Rattle tree read-only, and `.rattlebell/check/` of the project to write into. For a checkout in `RATTLE_HOME` it also mounts, read-only, the folders `antt` and `x86-model` beside the tree, which the tree links into. It mounts nothing else of your machine, not even the rest of the project;
- has the network, which the first run needs: Bazelisk downloads its Bazel into the volume, and Bazel [its modules](#what-bazel-downloads), unless the proof kit carries them. `bell` passes no proxy on: a proxy for containers comes from the configuration of Docker. It passes `X86_MODEL` of your shell on neither;
- ends with the build, and with it the Bazel server.

A container that Docker cannot start, such as for an image it cannot download, ends `bell check` with `docker-run-failed`. What Docker printed stands before the error.

### The volume

Bazel keeps its output base and its downloads in a Docker volume, `rattlebell-check-<your user ID>`, so a second check of a project is warm. One volume serves every project you check. It takes about 4 GB after the first project and about 3 GB more for each further one, and nothing shrinks it. Remove it to get the room back, or after a check of a package you do not trust; the next check then starts cold:

```sh
docker volume rm rattlebell-check-$(id -u)
```

### Memory and time

Docker Desktop gives its containers a part of the memory of the machine, set under Settings, Resources. The README of Rattle asks for 16 GiB for a verified build.

One example of the repository of rattlebell, a package of one function, was checked in Docker with the proof kit on an x86-64 Linux machine with 4 CPUs and 15 GB of memory: 38 s cold, with the image, Bazel, and its modules already there, and 11 s warm. It was accepted with the container held to 2 GiB too. With 520 MiB, Bazel was killed and the package stayed `undecided`.

On an Intel Mac, the first check in Docker took about 21 minutes, and a later one about 8 minutes, both while `bell check` still had Bazel download a Rust toolchain on the first run and the module files on each. Nobody has measured a check under emulation, on Apple silicon or on Arm Linux.

### A fault of the machine

An instruction the emulated processor lacks, or a kill for lack of memory, ends a step of the build, or Bazel itself, and says nothing about a package. `bell check` never reports it as `refused`: the packages it leaves open are `undecided`, the exit status follows [Exit status](#exit-status), and the cause stands beside the results. For a person it follows the count, with its fix; with `--json` it is `result.hostFault`, an object with `code`, `message`, and `fix` like an error:

- `host-unsupported`: a program stopped on an instruction the processor lacks; see [Faults of the emulation](/docs/building#faults-of-the-emulation).
- `docker-build-aborted`: a program of the build was killed, or Bazel ran out of memory or ended abnormally. Most likely Docker has too little memory. The other cause is a second `bell check` of the same project: it ends the container of the first, since two builds cannot share one workspace. Checks of two projects run side by side.

The field is absent when no such fault showed. When one of them shows before the build, at the probe of `bazel --version`, it is an error with the exit status `1`.

Once the build runs, `ok` stays `true`, since the packages the build decided keep their results. The result then holds `hostFault` beside its other fields. This example leaves out `target` and `provenance`, which stand in every result:

```json
{
  "ok": true,
  "result": {
    "packages": [
      {
        "name": "app",
        "version": "1.0.0",
        "state": "undecided",
        "cause": { "kind": "bazel-ended", "end": { "kind": "exited", "exitCode": 37 } }
      }
    ],
    "hostFault": {
      "code": "docker-build-aborted",
      "message": "In the container, Bazel ended abnormally.",
      "fix": "Most likely Docker has too little memory; [...]"
    }
  }
}
```

## The proof declaration does not count

`bell check` proves each crate whole. It ignores the `proof` of `rattlebell.json`, its `unprovedModules` and its `axioms`, which the registry shows as declared and nothing verifies; see [Manifest](/docs/manifest#proof). A crate whose proofs need an axiom it does not declare, or leave a module unproved, is refused where they do. So is a library that rests on [open assumptions](#open-assumptions), whether its `proof` names them or not.

## What runs on the machine

- `bell` writes every `BUILD.bazel` of the workspace itself, and copies only the sources the rules of Rattle read: the `.rt` and `.rs` files under `src/`, and the `.antt` files under `specs/`, `lemmas/`, and `proofs/`. A `BUILD.bazel` a package carries never enters the workspace, so no build file of a package runs.
- Bazel runs the rules of the Rattle tree. Under its linux-sandbox an action has no network.
- Rattle reads the source and the proofs of every package. Upstream states that a check does not defend against hostile source, dependencies, or build files, nor against a forged or shared Bazel cache. Check a package you do not trust on a machine you can throw away, and share Bazel's cache with no one you do not trust.
- In Docker, the container keeps a step of the build from the files of your machine it does not mount. It does not keep the steps from each other or from the network: Bazel falls back to its processwrapper-sandbox there, which hides no file and blocks no network; see [What the container cannot rely on](/docs/platform-checker#what-the-container-cannot-rely-on). Code that a package gets to run in a step can change what `bell check` reports, and, since one [volume](#the-volume) serves every project, what a later check of another project reports. So remove the volume after a check of a package you do not trust.
