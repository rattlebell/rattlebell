# Toolchains

This page explains the prebuilt toolchains of the registry: what one holds, how the registry builds and verifies it, and how `bell toolchain` installs and pins it.

Rattle compiles on x86-64 Linux only, and bootstrapping its compiler takes four to six hours on a large machine. A toolchain saves that: the registry bootstraps the compiler once per commit of the [Rattle repository](https://github.com/anthropics/rattle) and serves the result, so `bell build` can run without a checkout of your own.

## What a toolchain is

A toolchain is one gzip tar archive per commit of the Rattle repository, built for the target `x86_64-linux`, the only target Rattle has. It is named by that commit, 40 lower-case hex digits, since Rattle has no versions yet. The archive holds the layout of `RATTLE_HOME`:

- `build/rattle`: the compiler, one static executable.
- `library/`: the source of the library crates of Rattle.
- `LICENSE` and `NOTICE` of the Rattle repository.

## How the registry builds and verifies it

The registry follows the newest commit of the branch `main` of the Rattle repository. For each commit, two independent builds bootstrap the compiler from scratch, each on its own machine. The registry publishes the archive only once both builds produced the same bytes, the same SHA-256. Until then it is not listed and cannot be installed. The registry can withdraw a toolchain it finds defective and build its commit again; the integrity a lockfile pins for that commit then no longer matches.

The page [Toolchains](/toolchains) lists every verified toolchain with its integrity and its two builds as the evidence, and shows how to check an archive yourself.

## Proof kits

A verified build of a project needs more than the toolchain: the Bazel module of Rattle with its rules, and the recorded results of the proofs of Rattle's own logic and library. Without those records, every verified build first proves Rattle itself. A proof kit carries them, one per toolchain, built by the registry after the toolchain is verified, so a listed toolchain can stand without a kit.

The archive of a kit is a tar compressed with zstd, several gigabytes. It holds the folder `rattle` of the Rattle repository at the commit of its toolchain, whole, with the recorded results of `bazel build --define checked=record` under `build/checked/`. It holds files and folders alone, no links, and under `build/` nothing but `checked/`. It leaves out the compiler `build/rattle`: that comes from the installed toolchain, whose two equal builds verified it, and is placed at `build/rattle` of the kit when it is installed.

The registry lists a kit as the entry `proofKit` of its toolchain, absent while the toolchain has none, with the integrity and the size of its archive and the one build that produced it as the evidence. Recorded proofs may not come out byte for byte the same in two builds, so the registry builds a kit once and promises no second, equal build of it, as it does for a toolchain. The archive stands at `/registry/proof-kits/<target>/<rattle>/<sha256>.tar.zst`, with `<sha256>` the SHA-256 of the kit archive in hex, not that of its toolchain archive: a kit built again takes a new path, and the bytes behind a path never change.

## bell toolchain install

```sh
bell toolchain install [<rattle>]
```

`bell toolchain install` installs a toolchain into the store. It takes the commit you name; without one, the pin of `rattlebell.json`; without a pin, the newest verified toolchain. It downloads the archive, checks its SHA-256 against the integrity the registry lists, and only then unpacks it. While it downloads, it says so; see [Commands](/docs/commands#output) for how a terminal shows it.

It writes the pin into `rattlebell.json` when the project has none or the argument names another commit, and the entry `toolchain` into `rattlebell.lock`, as `bell add` writes a dependency. With a frozen lockfile it changes neither file and installs what the lockfile names. It works on every host, also where the compiler cannot run.

## bell toolchain ls

```sh
bell toolchain ls
```

`bell toolchain ls` lists the verified toolchains of the registry, the newest first, and marks the one that is installed and the one the project pins.

## The pin

The key `rattle` of [rattlebell.json](/docs/manifest#rattle) names the commit whose toolchain builds the project, and the entry `toolchain` of [rattlebell.lock](/docs/lockfile#toolchain) records the integrity of its archive. Commit both. The pin belongs to the project alone: a published `rattlebell.json` never carries it, and only the pin of the root project counts, never one of a dependency.

## The store

An installed toolchain lives in the store under `RATTLEBELL_HOME`, by default `~/.rattlebell`, in the folder `<RATTLEBELL_HOME>/toolchains/<target>/<rattle>/<sha256>/`, with `<sha256>` the SHA-256 of the toolchain archive in hex, such as `~/.rattlebell/toolchains/x86_64-linux/<rattle>/<sha256>/`. It is fetched once for every project on the machine that pins it. `bell build` uses it as described in [Building](/docs/building).

Beside it, `bell check` looks for the proof kit of the same toolchain, a whole Rattle tree with the recorded results of a verified build, in `<RATTLEBELL_HOME>/proof-kits/<target>/<rattle>/<sha256>/`; the registry serves none yet. See [Checking](/docs/checking#the-proof-kit).

## Nothing runs

Installing a toolchain executes nothing: `bell toolchain install` downloads, verifies, and unpacks the archive, and runs none of its files. The compiler first runs when `bell build` calls it.
