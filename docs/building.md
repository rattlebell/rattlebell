# Building

This page explains how `bell build` builds the project and its dependencies with the Rattle compiler, and where the compiler runs.

## bell build

```sh
bell build
bell build --release
```

Run it in a project after `bell install`. `bell build` compiles the project and every package it depends on with the toolchain the project pins, and puts each program of the project into `.rattlebell/build/`. With `--release` it optimizes them all and puts the programs into `.rattlebell/release/`; see [Development and release](#development-and-release). In both folders, a program has the same name:

- the program of a root file such as `src/main.rt` under the name of the package, such as `acme__http`;
- each [program below `bins/`](/docs/manifest#programs) under its own name, such as `serve`.

A library without a program leaves none: `bell build` then says that it compiled.

A whole build also compiles every [internal crate](/docs/manifest#internal-crates) of the project, one that nothing uses included. An error in one belongs to its package, at a place such as `crates/codec/src/lib.rt:4:5`.

For a program of the project, [bell run](/docs/running) builds in the same way and then starts it, on a machine that does not run it itself in Docker.

It proves nothing. [bell test](/docs/testing) tries your code on the inputs your tests name, [bell prove](/docs/proving) shows the goals that stay open while you write, and [bell check](/docs/checking) gives the verdict.

When the compiler rejects a source, `bell build` ends with `build-failed` and names every error with its package and its place:

```text
The compiler rejects the sources of the project:
  geometry src/lib.rt:9:13: expected `u8`, found `bool`
```

While the compiler works, `bell build` passes on what it prints, such as a warning, or a note on a function a release build did not optimize, but for the lines that only name its steps. `--verbose` shows those too, and a build that something outside the sources stopped prints them before its error. See [Commands](/docs/commands#output) for how a terminal shows it.

A build ends with how many functions have a proof, a contract that no proof of this build covers, or no contract. `bell build` proves nothing, so its first count is 0, also after a `bell check` that accepted every package.

## Build one program

```sh
bell build --bin serve
bell build --release --bin serve
```

With `--bin`, `bell build` asks the compiler for one program and what it needs. It leaves the files of other programs as they are. Omit `--bin` for a check of the whole build, including other programs and unused internal crates. Both forms still need a valid project layout.

Use [`bell run --list`](/docs/running#listing-scripts-and-programs) to see the names. The name after `--bin` selects a project program even when a script has the same name. To build the root program of `@acme/http`, use `bell build --bin http`. Its file keeps the full name `acme__http`. To start it, run `bell run --bin http`.

## Check the sources without building a program

```sh
bell build --check
bell build --check --bin serve
```

Ask the compiler to check the sources and their types while you edit. As for a build, pass `--bin` for one program or leave it out for the whole project. This needs the compiler alone and also works [offline](/docs/offline) with a stored build.

The command leaves earlier programs in place, even on a failed check. Build again before using one of those files. A successful check tells you nothing about linking a program or running it. For a proof of the contracts run [bell check](/docs/checking).

## A current install

`bell build` works with the packages that `rattlebell.lock` locks. When the project holds others, such as after a pull without `bell install`, it ends with `not-installed` before it downloads or compiles anything, and names the packages that differ. Run `bell install`, then build again; `bell build` never installs a package by itself. [Install errors](/docs/errors#install-errors) lists every cause and shows the message.

Each other command that [runs the compiler](#where-the-compiler-runs) for the project stops in the same way, `bell docs` also for a package the project has installed.

## Development and release

Take `bell build` while you write, since it compiles faster. Take `bell build --release` for a program that has to run fast: a program for production is built with it.

| Build                  | Mode          | Program                      |
| ---------------------- | ------------- | ---------------------------- |
| `bell build`           | `development` | `.rattlebell/build/<name>`   |
| `bell build --release` | `release`     | `.rattlebell/release/<name>` |

`<name>` is the name of the file [as above](#bell-build): that of the package for its root file, and that of the program for one below `bins/`. Both paths are fixed, so a script can rely on them, and the output names the mode of each build. A build replaces the programs of its own mode alone, so those of both stand side by side. You can change between the modes at any time: each keeps its own last build, so it compiles nothing again while the sources stay the same. After a change, it compiles each program that uses the changed package anew, as a whole.

What a release build costs and gains depends on the program. Measured on an x86-64 Linux machine with 4 CPUs, with Rattle Foundation 0.1.0-preview.3 and nothing compiled before:

- A small program that computes was built in 0.4 s for development and in 0.6 s for release, and ran for 2.3 s and for 1.4 s.
- A program of 13,196 functions was built in 29 s for development and in 185 s for release.

The optimizer asks for 9 GiB of address space, of which it uses little. On a machine that limits the address space to less, such as with `ulimit -v`, a release build ends with `build-failed` and names the limit, while `bell build` still builds for development.

### Programs of a dependency

`bell build` leaves the programs of a dependency out. [bell run](/docs/running#a-program-of-a-dependency) builds them when you start one by its name, and puts them into a folder of their own, where they replace no program of the project:

| Build                       | Program                                                    |
| --------------------------- | ---------------------------------------------------------- |
| `bell run <name>`           | `.rattlebell/build/dependency-programs/<package>/<name>`   |
| `bell run --release <name>` | `.rattlebell/release/dependency-programs/<package>/<name>` |

`<package>` is the name of the crate, such as `acme__http`. With `--target aarch64-darwin`, `dependency-programs/` stands in the [folder of that target](#build-natively-on-a-mac).

### What a release build means for proofs

No program `bell build` leaves is a verified one, in either mode. The Rattle compiler has a theorem that carries what is proved of the sources down to the program, at both levels of optimization. It covers a program that the compiler builds from its proof, unless that program calls foreign code. `bell build` compiles without a proof, with `--release` and without it, so the theorem covers neither program, also after a `bell check` that accepted every package. For a program built so, the authors of the compiler give no guarantee: they say that even safe code can corrupt memory.

In both modes, a program checks each index, sum, division, and shift of your packages while it runs, and stops where one fails. The code of the standard library is not checked so.

`bell check` and `bell prove` take no `--release`: they judge the sources, which are the same for both builds.

## The toolchain

`bell build` takes the toolchain that [rattlebell.json](/docs/manifest#rattle) pins and `rattlebell.lock` locks, from the store. When the store lacks it, `bell build` downloads it first and checks it against the integrity of the lockfile. [bell fetch](/docs/offline) downloads it ahead of time, for a build with `--offline`.

Without a pin it ends with `toolchain-not-pinned`, whose fix is `bell toolchain install`, and with a pin the lockfile does not lock, with `toolchain-not-installed`, whose fix is `bell install`. See [Toolchains](/docs/toolchains).

## Where the compiler runs

The Rattle compiler is a program for x86-64 Linux with AVX2, and the tool that drives it needs Python 3.11 or later. So the machine decides where they run, in the same way for every command that runs the toolchain of a project: `bell build`, `bell run`, `bell test`, `bell check`, `bell prove`, `bell lint`, `bell mutate`, [bell bisect](/docs/finding-a-broken-update), [bell capabilities](/docs/capabilities), [bell diff](/docs/comparing-contracts#where-the-contracts-come-from) and [bell docs](/docs/documenting#where-the-document-comes-from) where they build a document, and [bell fmt](/docs/formatting), which runs its formatters:

- On x86-64 Linux with AVX2 and Python 3.11 or later on the `PATH`, they run directly, with the rights of your user.
- On x86-64 Linux with AVX2 and without such a Python, they run in Docker, and a line says so. Where Docker does not answer either, the command ends with `host-unsupported` and names both ways.
- On macOS, on Linux on any other processor, and on Windows on x86-64, they run in Docker; see [On Windows](#on-windows) for what differs there.
- On x86-64 Linux without AVX2, the command ends with `host-unsupported`. A container shares the processor of the machine, so it brings no AVX2.
- On Windows on ARM, the command ends with `host-unsupported` too. Linux in WSL2 may run it, but nobody has tested that yet. The commands that manage packages need no compiler and work there all the same, all but `bell capabilities`, and `bell diff` and `bell docs` where they build a document.

For a native build, `bell` tries `python3` first. If it is missing or too old, `bell` looks for `python3.15` through `python3.11` in descending order on the same `PATH`. It checks the version each interpreter reports. You can keep an older system Python as your default.

On a Mac with Apple silicon, `bell build` and `bell run` can take a compiler for the Mac instead. See [Build natively on a Mac](#build-natively-on-a-mac).

`bell add`, `bell update`, and `bell audit --fix` run the compiler in the same places to [read what the changed packages may do](/docs/capabilities#the-warning-of-a-gained-capability). They download no toolchain and no image for it, and where the compiler cannot run, they say so and go on.

`bell` itself always runs on your machine, on every route.

On either route the tool gets a fixed set of variables, never the environment of your shell. Directly on your machine, `PATH` is the one value it takes from there. So no variable of `bell` reaches it, such as `RATTLEBELL_TOKEN`.

## Build in Docker

For each of the [commands that run the toolchain](#where-the-compiler-runs), in Docker:

- It needs Docker with its engine running. Without `docker` on the `PATH` it ends with `docker-not-found`, and when the engine does not answer, with `docker-not-running`. On a Mac it can [offer to start the engine](#start-an-engine-on-a-mac). If Docker cannot start a container, `bell build` ends with `build-failed` and the other commands with `docker-run-failed`. What Docker printed stands before the error.
- The container is a public image with Python on Debian, pinned by its digest. It holds no shell, and Docker downloads it on the first run, but never for `bell run` with [the name of a program](/docs/running#a-program-by-its-name) and never with [--offline](/docs/offline).
- The image has no C compiler. If the program calls foreign code and linking needs a C compiler, build directly on x86-64 Linux with AVX2, Python 3.11 or later and `cc`, `gcc` or `clang` on the `PATH`. Installing a C compiler on the host leaves the image unchanged.
- The container has no network and no capability, its own files are read-only, and it runs as your user and group, so the files it writes belong to you.
- It sees two folders: the toolchain at `/rattlebell/toolchain`, read-only, and at `/rattlebell/work` the [work folder of the command](#where-it-keeps-its-files), to which `bell` copied the sources. Both are mounted from your machine, but for the toolchain [on Windows](#on-windows). It sees nothing else of the project, of the store, or of your home folder.

The container runs as `linux/amd64`, so on Apple silicon and on Arm Linux the compiler runs under the x86-64 emulation of Docker. The toolchain has built, proved, and refused in this image on x86-64 Linux; no run has shown it under emulation.

Without `--target`, a program `bell build` leaves is one for x86-64 Linux on every machine. Where the machine does not run it, `bell build` says so, and [bell run](/docs/running#where-the-program-runs) runs it in a container of its own, which has a network.

### Rootless Podman on Linux

If `docker` runs Podman and Python reports `Permission denied` opening `/rattlebell/toolchain/cargo-rattle`, check the [user mapping of Podman](https://docs.podman.io/en/latest/markdown/podman-run.1.html#userns-mode). With rootless Podman, the user ID you have on the host can belong to a different user inside the container. The user that `bell` names with `--user` needs to read the mounted toolchain and write to the work folder.

Use an engine that maps that user to the owner of the two folders. On x86-64 Linux with AVX2, you can also put Python 3.11 or later on the `PATH` as `python3` and [run the compiler directly](#where-the-compiler-runs).

### Start an engine on a Mac

When `docker version` reaches no engine, `bell` checks which engine your Docker client uses. A [Docker context](https://docs.docker.com/engine/manage-resources/contexts/) selected with [`DOCKER_CONTEXT`](https://docs.docker.com/reference/cli/docker/) takes precedence over `DOCKER_HOST`.

At a terminal, press Enter to start the engine in the offer. Where it recognizes the local socket, `bell` can open Docker Desktop, start an existing [Colima profile](https://www.colima.run/docs/profiles/), start [OrbStack](https://docs.orbstack.dev/headless) or start the selected [Podman machine](https://docs.podman.io/en/latest/markdown/podman-machine-start.1.html). The command continues once the engine answers. It waits up to two minutes.

With a remote engine or an unrecognized socket, check `docker context show` and `DOCKER_HOST`. Start that engine yourself and run the command again when `docker version` shows a Server. [bell doctor](/docs/install-the-cli#look-for-problems-with-bell-doctor) gives advice without starting anything.

### On Windows

On Windows on x86-64, `bell` needs Docker Desktop with its WSL2 engine, set to Linux containers. An engine for Windows containers ends the command with `docker-not-running`, and the fix names the switch. Without Docker, take a `bell` in Linux on the same machine, as [Windows](/docs/windows#the-compiler-in-wsl2) shows.

What was run: the commands of a new project, `bell prove`, `bell lint`, `bell mutate`, `bell run`, also with a program that listens on a port, and `bell x`, on Windows Server with a Linux engine of Docker in WSL2. What was not run: Docker Desktop itself, `bell diff`, `bell docs`, `bell bisect`, `bell capabilities`, a program at an interactive terminal, a path of more than 260 characters, and a link in the project folder.

- **The user.** The container runs as `nonroot`, the user 65532 of the image. The files it writes belong to you all the same.
- **The toolchain.** `bell` copies it into a volume of Docker before its first use, since a folder of Windows is slow for the many small files of a toolchain: with both folders mounted from Windows, a proof took more than ten times as long. The build part and the whole toolchain with its proof kit, about 3.3 GB, [stand in a folder each](/docs/toolchains#the-store), and each folder is copied once, or anew after it was deleted from the store and installed again.
- **Paths.** A project can stand on any drive of the machine. `bell` hands a UNC path, such as one below `\\wsl.localhost\`, to Docker as it is, which was not run.
- **Letter case.** Docker opens a file of Windows also by a name that differs in case alone. So a module whose file has another case compiles on Windows and fails on the platform.
- **Line ends.** The compiler takes a `.rt` file with the line ends of Windows (CRLF), and the prover refuses an `.antt` file with them. `bell new` writes a `.gitattributes` that keeps every text at LF. To turn an older project to LF, write the line `* text=auto eol=lf` into its `.gitattributes`, run `git add .gitattributes` and `git add --renormalize .`, and commit. The files in your folder stay as they are until Git writes them again: delete the `.antt` files and bring them back with `git checkout -- "*.antt"`.

The volumes hold the public archives of the toolchain and nothing of yours. Each is called `rattlebell-toolchain-<digest>`, with an empty one beside it, `rattlebell-toolchain-<digest>-whole`, which marks the copy as whole. No command of `bell` removes them. This one of Docker does, in PowerShell:

```powershell
docker volume rm $(docker volume ls --quiet --filter label=com.rattlebell.toolchain)
```

The next command that needs the toolchain copies it again.

### When a proof in Docker is killed

If a proof step ends with SIGKILL or its container exits with 137, `bell` reports the total memory the engine names, where available. Other processes and container limits can leave less for the proof. Memory pressure is one possible cause. A person or a time limit can also stop the process.

Check the memory available to the engine and to the container before you retry. On Docker Desktop, check how much memory the Linux virtual machine can use. An ordinary refusal of a proof needs no such check.

### Faults of the emulation

On Apple silicon and other machines that emulate x86-64, `bell` checks the emulation before it downloads a missing Linux toolchain or proof kit for a run or for [bell fetch](/docs/offline). It starts the loader in the compiler image with no folders mounted. If the loader cannot start or reports that AVX2 is unavailable, the command stops before it asks for the archives.

The check can download the image itself. It skips a run with [--offline](/docs/offline), a run that already has the archives it needs, and a [native Mac build](#build-natively-on-a-mac). If the loader gives no information about AVX2, the compiler runs as usual.

Two faults of the emulation carry the code `host-unsupported`. The second one is a notice where a program of `bell run` or `bell x` stops so, and the command exits with the status of the program:

- Docker runs no x86-64 program at all, and nothing starts, neither the compiler nor a program of `bell run` or `bell x`. On Linux, register the amd64 emulation with `docker run --privileged --rm tonistiigi/binfmt --install amd64`. On macOS, turn on Rosetta for x86-64/amd64 emulation in the settings of Docker Desktop.
- A program stops on an instruction the emulated processor lacks, most likely AVX2. On macOS, use Rosetta in Docker Desktop on macOS 15 or later. On Linux, renew the amd64 emulation with the command above, since QEMU emulates AVX2 from version 7.2 on. Otherwise use an x86-64 Linux machine with AVX2.

## Build natively on a Mac

```sh
bell toolchain install --target aarch64-darwin
bell build --target aarch64-darwin
```

On a Mac with Apple silicon, `bell build --target aarch64-darwin` compiles without Docker and leaves programs this Mac runs itself. [bell run](/docs/running#where-the-program-runs) takes the same option, and both take [--release](#development-and-release) beside it. Both use the [toolchain for a Mac](/docs/toolchains#toolchains-for-a-mac) of the pinned release, which the first command above installs and locks. Not every release has one.

If the project already locks a Mac build, [bell fetch --target aarch64-darwin](/docs/offline#prepare-a-native-mac-build) prepares the project for offline use without Docker.

**A program for a Mac is tested, not proved.** No proof covers it, and the platform never counts it as accepted. `bell build` says so when it ends, and with `--json` the result holds `"assurance": "tested-not-proved"`. [bell check](/docs/checking), [bell prove](/docs/proving), and [bell test](/docs/testing) take no `--target`: on every machine they speak of the project on x86-64 Linux.

The Mac needs:

- Apple silicon with macOS 15 or later;
- Python 3.11 or later on the `PATH`, for example `python3.13`;
- a Node.js for arm64 that runs `bell`, since one for Intel processors tells `bell` that the machine has such a processor.

On another machine, and without such a Python, the command ends with `host-unsupported`. It never goes on in Docker, since that would leave a program for x86-64 Linux.

What differs from a build without the option:

- The programs stand in `.rattlebell/build/aarch64-darwin/`, and with `--release` in `.rattlebell/release/aarch64-darwin/`, beside those for x86-64 Linux and never in their place.
- The compiler runs in no container, but directly on the Mac with the rights of your user; see [Security](/docs/security#building-and-proving-a-package).
- After a build of several programs, `bell build` names no count of functions.

### With a compiler from a folder

If the registry has no toolchain for your Mac, you can use an unpacked `rattle-aarch64-macos` compiler from the Rattle Foundation. The `antt-aarch64-macos` archive contains only the proof checker.

```sh
bell doctor --target aarch64-darwin --compiler ~/rattle-aarch64-macos
bell install
bell build --check --target aarch64-darwin --compiler ~/rattle-aarch64-macos
bell build --target aarch64-darwin --compiler ~/rattle-aarch64-macos
bell run --target aarch64-darwin --compiler ~/rattle-aarch64-macos
```

To [check the sources](#check-the-sources-without-building-a-program) of just one program, add `--bin <name>` to the command with `--check`. The Mac compiler can build a temporary program to check the sources. Bell runs none of it and leaves earlier programs in place.

A relative path starts in the folder where you run the command. The project still needs a current install. It needs no compiler pin for this build. The option overrides a locked Mac compiler for one command and leaves both project files unchanged. If the folder is incomplete, the command fails without trying another compiler.

**Use a compiler you trust.** The compiler and its driver run with your user rights. Check the archive against the digest from the source you trust before unpacking it. `bell` checks the layout, reads the version and commit from `VERSION`, and reports the folder it used. It cannot verify those claims against a registry record. A preview compiler may build a program that fails at startup.

The first command checks the host and the folder separately. It reads the layout, the program header and `VERSION` without starting the compiler. On Unix it also checks whether you have permission to execute `rattle`. If a copy lost that permission, unpack the trusted archive again with its file permissions intact. A successful folder check does not tell you whether the compiler will run or where it came from.

Add `--project` to check the package files for an offline install too. With a local compiler, this needs only [package documents and tarballs](/docs/offline#prepare-an-offline-install). It requires neither a locked Mac build nor the registry's toolchain list.

Use `--compiler <folder>` with `--target aarch64-darwin` for `bell doctor`, `bell build`, `bell run` and [bell x](/docs/published-programs#build-it-for-a-mac). With `bell run` and `bell x`, put both options before the name.

For [commands you keep](/docs/published-programs#kept-commands-need-no-docker), `bell add -g`, `bell update -g` and `bell outdated -g` take `--compiler <folder>` without `--target`. The choice of a local compiler has no effect on the compiler that proves a project.

## Nothing of a package runs

Rattle has no build scripts and no procedural macros, so a package brings no program that runs while it is built. What the compiler computes at compile time, such as a constant that calls a `const fn` of a dependency, the compiler evaluates itself.

The compiler still reads the source of every package. What that means for a package you do not trust is on [Security](/docs/security#building-and-proving-a-package).

## Where it keeps its files

The project holds the programs alone, in `.rattlebell/build/` and `.rattlebell/release/`. `bell build` works outside the project, in a folder it keeps for it at `<RATTLEBELL_HOME>/store/.work/<sha256>/build/`, with `<sha256>` the SHA-256 of the path of the project, so a later build compiles nothing again that stayed the same, where a program counts as one with every package it uses. A clone or a pull can therefore not bring files into it. You can remove `.work/` while no command runs the compiler; the next one then starts anew. With it goes what `bell` remembers of [an earlier proof](/docs/testing#read-the-output). [bell store prune](/docs/installing#the-store) removes the folders of a project that is gone.

With `--target aarch64-darwin`, it works in `build-aarch64-darwin/` beside that folder, so a build for each target can run at the same time. The build of a [program of a dependency](#programs-of-a-dependency) has a folder for each dependency and target there too, so it holds up no `bell build` of the project.

[bell run](/docs/running) shares these folders, since it builds as `bell build` does. [bell prove](/docs/proving#where-it-keeps-its-files), [bell lint](/docs/linting#where-it-keeps-its-files), [bell mutate](/docs/mutating#where-it-keeps-its-files), [bell diff](/docs/comparing-contracts#where-it-keeps-its-files), and [bell test](/docs/testing#where-a-test-runs) each keep a folder of their own beside it, [bell docs](/docs/documenting#where-it-keeps-its-files) one for each package it builds the document of, and [bell check](/docs/checking#bell-check) and [bell bisect](/docs/finding-a-broken-update#where-it-keeps-its-files) each work in a new one of the store on each run. So these run beside a build and beside one another. Only one build of `bell build` or `bell run` for a target at a time works on a project, with `--release` or without it: a second one ends with [project-busy](/docs/errors#work-folder-errors) and leaves the work of the first alone.

On an x86-64 Linux machine with 4 CPUs, the first build of a small program with two dependencies took about 0.4 s, and one with nothing changed about 0.1 s.
