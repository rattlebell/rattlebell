# Building

This page explains how `bell build` builds the project and its dependencies with the Rattle compiler.

To build without bootstrapping the compiler yourself, install a prebuilt toolchain of the registry first; see [Toolchains](/docs/toolchains).

## bell build

```sh
bell build
```

`bell build` derives the arguments from the project and its installed dependencies and runs `rattle build` with them.

## How bell build finds the compiler

`bell build` takes the Rattle compiler and the library crates of Rattle from the first of these that applies:

1. `RATTLE_HOME`, when it is set: the folder of a Rattle checkout whose compiler you bootstrapped. It stands before any pinned toolchain.
2. Otherwise the toolchain that [rattlebell.json](/docs/manifest#rattle) pins, from the store. Without a pin it ends with `toolchain-not-pinned`, and with a pin the store does not hold, with `toolchain-not-installed`. The fix of both is `bell toolchain install`, which works on every machine.

`bell build` never downloads a compiler on its own: only `bell toolchain install` does.

Rattle runs on x86-64 Linux with AVX2 only. Where the compiler runs depends on the machine:

- On x86-64 Linux with AVX2, `bell build` runs the compiler directly.
- On macOS and on Linux on any other processor, it runs the compiler in Docker; see [Build in Docker](#build-in-docker).
- On x86-64 Linux without AVX2, and on Windows, it ends with `host-unsupported`. A container shares the processor of the machine, so it brings no AVX2.

While the compiler works, `bell build` says which crate it compiles and passes on each line the compiler prints. See [Commands](/docs/commands#output) for how a terminal shows it.

## Build in Docker

On macOS and on Linux on a processor other than x86-64, `bell build` runs the same compiler with the same arguments in a Docker container, so it leaves the same output as on x86-64 Linux. [bell check](/docs/checking#check-in-docker) and [bell prove](/docs/proving) run Bazel in Docker on the same machines. For all three commands:

- They need Docker, such as Docker Desktop, with its engine running: without `docker` on the `PATH` they end with `docker-not-found`, and when the engine does not answer, with `docker-not-running`.
- The container runs as `linux/amd64`, so on Apple silicon and on Arm Linux its programs run under the x86-64 emulation of Docker. `bell build` and `bell check` have run on a Mac with Apple silicon; no run has shown `bell prove` on a Mac, or any of the three on Arm Linux.
- Each folder of your machine is mounted at the path it has there, so every message names the paths you know.
- The container runs as your user and group, so the files it writes into the project belong to you.
- No variable of your shell reaches the container, so no variable of `bell` does, such as `RATTLEBELL_TOKEN`.

The build needs no image of its own. The container is the public image `gcr.io/distroless/static-debian13`, pinned by the digest of its `linux/amd64` image, which holds no shell and no package manager, and the compiler is mounted into it. It has no network, and it mounts only what the build reads, each read-only: the folder of the compiler, the project, and the crates the project links in `.rattlebell/crates`; and the one folder it writes, `.rattlebell/build`.

The program it builds is a program for x86-64 Linux, which the machine that built it does not run, and `bell build` says so when it ends.

### Faults of the emulation

Two faults of the emulation carry the code `host-unsupported`, in each of the three commands:

- Docker runs no x86-64 program at all, and nothing starts: the container reports `exec format error`. On Linux, register the amd64 emulation with `docker run --privileged --rm tonistiigi/binfmt --install amd64`. On macOS, turn on Rosetta for x86-64/amd64 emulation in the settings of Docker Desktop.
- A program stops on an instruction the emulated processor lacks, most likely AVX2. On macOS, use Rosetta in Docker Desktop on macOS 15 or later. On Linux, renew the amd64 emulation with the command above, since QEMU emulates AVX2 from version 7.2 on. Otherwise use an x86-64 Linux machine with AVX2.

## Nothing of a package runs

`bell build` runs the Rattle compiler and nothing else. Rattle has no build scripts and no procedural macros, so a package brings no program that runs while it is built. What the compiler computes at compile time, such as a constant that calls a `const fn` of a dependency, the compiler evaluates itself. `bell` never evaluates the `BUILD.bazel` a package may carry.

## Print the commands

```sh
bell build --print
```

With `--print`, `bell build` prints the `rattle build` commands and runs none. Use it to see what a build would do, or to run the compiler yourself. On a machine that builds in Docker, it prints the command the container runs.
