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

The compiler of the Rattle repository runs on x86-64 Linux with AVX2 only. Where the compiler runs depends on the machine:

- On x86-64 Linux with AVX2, `bell build` runs the compiler directly.
- On macOS and on Linux on any other processor, it runs the compiler in Docker; see [Build in Docker](#build-in-docker).
- On x86-64 Linux without AVX2, and on Windows, it ends with `host-unsupported`. A container shares the processor of the machine, so it brings no AVX2.

On an Apple silicon Mac you can choose a native build instead; see [Build natively on an Apple silicon Mac](#build-natively-on-an-apple-silicon-mac).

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

## Build natively on an Apple silicon Mac

```sh
bell toolchain install --target aarch64-darwin
bell build --target aarch64-darwin
```

With `--target aarch64-darwin`, `bell build` runs without Docker on an Apple silicon Mac and builds a program that this Mac runs. It takes a [tested toolchain](/docs/toolchains#tested-toolchains), which comes from a port of Rattle and not from the Rattle repository.

**The program is tested, not proved.** No proof covers the arm64 executable, and it never counts as accepted by the platform. Each such build says so when it ends, and with `--json` its result carries `"assurance": "tested-not-proved"`. For a program with a proof, use x86-64 Linux; see [Checking](/docs/checking).

**No run on a Mac has shown this yet.** The tests of `bell` run on Linux, with a machine that only claims to be a Mac and a compiler that is a small script. No real port has built a program through `bell`.

It is never the default:

- Without `--target`, `bell build` on a Mac builds in Docker, also when a tested toolchain is installed.
- `rattlebell.json` has no key for it, so a project cannot choose it for the people who clone it. The toolchain is locked in `rattlebell.lock`, and each build asks for it with the option.
- When the toolchain is not installed, the build ends with `toolchain-not-installed`. It does not go on in Docker, since that would leave a program for another machine.

What differs from a build without `--target`:

- The program is written to `.rattlebell/build/aarch64-darwin/`, beside the program for x86-64 Linux and never in its place.
- The compiler comes from the tested toolchain that `rattlebell.lock` locks. `RATTLE_HOME` is not read, and `bell build` says so when it is set.
- On every other machine it ends with `host-unsupported`. A Node.js for x86-64 under Rosetta counts as another machine, so `bell` needs a Node.js for arm64.
- A port may need more on the Mac, such as the command line tools of Xcode for clang. The port says what it needs, and `bell` checks none of it.
- The compiler runs directly on your Mac as your user, not in a container: it has your network and your files.

A port may support less than Rattle on x86-64 Linux, such as fewer system calls, so a program can build and still fail when it runs.

### The license of the port

A port can put code of its own into every program it builds, such as its runtime. The license of that code then binds you when you give the program to others. `bell build` names it when it ends. With a runtime under the GPL, for example, the program you pass on has to be under the GPL too.

## Nothing of a package runs

`bell build` runs the Rattle compiler and nothing of a package. The compiler of a [tested toolchain](/docs/toolchains#tested-toolchains) can start more programs, those of its port and of your Mac, such as clang. Rattle has no build scripts and no procedural macros, so a package brings no program that runs while it is built. What the compiler computes at compile time, such as a constant that calls a `const fn` of a dependency, the compiler evaluates itself. `bell` never evaluates the `BUILD.bazel` a package may carry.

## Print the commands

```sh
bell build --print
```

With `--print`, `bell build` prints the `rattle build` commands and runs none. Use it to see what a build would do, or to run the compiler yourself. On a machine that builds in Docker, it prints the command the container runs. With `--target aarch64-darwin` it prints the command of the tested toolchain on every machine, once that toolchain is installed.
