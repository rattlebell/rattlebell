# Running

This page explains how `bell run` starts a script of `rattlebell.json` or builds and starts a program of the project or of a dependency, what each of them gets, and how you reach a program that runs in Docker.

## bell run

```sh
bell run [--release] [--bin <program>] [--package <package>] [--target <target>] [--compiler <folder>] [<name> [<argument>...] | -- <argument>...]
bell run --list [--package <package>]
```

With a name, `bell run` starts the [script](#scripts) of that name, or else the [program of the project](#a-program-by-its-name), or else the [program of a dependency](#a-program-of-a-dependency). Without one, it starts [a program of the project](#several-programs).

To run a program, call it in a project after `bell install`. `bell run` builds the chosen program and the crates it needs, then starts it in the folder of the project. A build that fails starts nothing. A library without a program has nothing to run. In that case, `bell run` without a name ends with `invalid-request`.

When the project holds other packages than `rattlebell.lock` locks, `bell run` stops with `not-installed` before it builds; see [A current install](/docs/building#a-current-install).

With `--release` it builds and starts the optimized program, as [bell build --release](/docs/building#development-and-release) leaves it in `.rattlebell/release/`. Without the option it is the program for development, in `.rattlebell/build/`.

Like `bell build`, it proves nothing; [bell check](/docs/checking) gives the verdict.

To run a program of a published package without a project and without a compiler, take [bell x](/docs/published-programs).

## Listing scripts and programs

```sh
bell run --list
bell run --list --package @acme/http
```

`bell run --list` shows how to start each script and program of the project. It reads the manifest and the folders below `bins/`, so you can use it before `bell install`. It shows script names and leaves out their shell commands. Where both a script and a program are called `serve`, you get both calls, `bell run serve` for the script and `bell run --bin serve` for the program.

The list also shows how to ask for the programs of each direct dependency. With `--package @acme/http` you need a [current install](/docs/building#a-current-install). Each program of that dependency gets a call of its own, such as `bell run --package @acme/http serve`. A dependency brings no scripts.

Neither list downloads a toolchain, builds a program or starts anything. Leave out build options, `--bin`, names and program arguments. In `bell run serve --list`, the name comes first, so `serve` starts and gets the argument `--list`.

## Scripts

A script is a shell command of the project with a name. The key [scripts](/docs/manifest#scripts) of `rattlebell.json` holds them:

```json
{
  "scripts": {
    "dev": "bell run --bin serve -- --port 8000",
    "release": "bell check && bell publish"
  }
}
```

```sh
bell run dev
```

- **Where it runs.** `bell` hands the command to `/bin/sh -c`, or to [a shell on Windows](#scripts-on-windows), in the folder of the project. It runs on your machine with the rights of your user, also where a program of the project runs in Docker.
- **What it needs.** `rattlebell.json` alone: no install, no toolchain, and no Docker, unless a command in the script needs them.
- **Its arguments.** `bell` quotes each argument and appends it to the command, so spaces, `$`, and `;` arrive as you typed them, but a word that starts with a `/` may change on Windows, see [Scripts on Windows](#scripts-on-windows). In a chain, the last command alone gets them: `bell run release --dry-run` runs `bell check && bell publish --dry-run`. So end a command where an argument can follow: behind a comment, the arguments are lost, and behind a `;` or an `&`, the shell takes the first one for a command.
- **Programs of the project in it.** The `PATH` is the one of your shell and holds no program of the project. A script starts one with `bell run <name>`, or with `bell run --bin <program>` where a script has the same name.
- **When it runs.** Only when you call it. `bell` knows no script that runs before or after another, and no other command starts one.

When a script is named, any of `--release`, `--target`, or `--compiler` makes `bell run` end with `invalid-request` before the script starts. It ends the same way for a script that calls itself, directly or through others, and names the chain, such as `dev → serve → dev`.

### Scripts on Windows

A script is a line of a POSIX shell on every system, so one script means the same everywhere except for one difference on Windows, which is described below. On Windows, `bell` takes the `sh.exe` of [Git for Windows](https://git-scm.com). It goes through the folders of the `PATH` in order and takes the first shell it finds: a `sh.exe` in the folder, or the one of Git where the folder holds its `git.exe`. A relative entry of the `PATH` never counts. Without a shell, `bell run` ends with `host-unsupported`, and the fix is to install Git for Windows.

The shell of Git for Windows differs in one respect. When it starts a program that is not part of Git, it turns a word that starts with a `/`, or that has one right behind its first `=`, into a Windows path. With `"dev": "node server.js"`, `bell run dev --base /api` gives `node` the argument `C:/Program Files/Git/api`. To turn the conversion off, put `MSYS_NO_PATHCONV=1` in front of the command in the script, as in `MSYS_NO_PATHCONV=1 node server.js`; other systems ignore the variable. The price is that a path the shell writes, such as `$PWD`, then stays `/c/work`, which a program of Windows does not find.

The command with its arguments can have 32,766 characters there. A longer one ends with `invalid-request` before anything starts.

### Variables of a script

A script gets all variables of your shell, those of `bell` included, so that a `bell publish` in it finds its token and its registry. The price is that everything a script starts, and what that starts in turn, can read `RATTLEBELL_TOKEN` and `RATTLEBELL_READ_TOKEN`. That holds in a project you cloned from a stranger too, so read its scripts before you run one.

A program started through `bell run` never gets the variables of `bell`, also from inside a script; see [Variables of the program](#variables-of-the-program).

A `--registry` of the call reaches the script as [RATTLEBELL_REGISTRY](/docs/environment-variables#rattlebell_registry), and an `--offline` as [RATTLEBELL_OFFLINE](/docs/environment-variables#rattlebell_offline).

## A program by its name

```sh
bell run serve --port 8000
```

`bell run <name>` looks for a script first, then for a program of the project: one [below `bins/`](/docs/manifest#programs) by the name of its folder, and the one of the root file by the name of the package without its scope. Where a script has the name of a program, `--bin` still reaches the program. Where neither has the name, it looks for a [program of a dependency](#a-program-of-a-dependency).

A call by name downloads nothing:

- Where the store lacks the toolchain, it ends with `toolchain-not-installed` and names `bell toolchain install`.
- Where the compiler runs in Docker and its image is not on the machine, it ends with `docker-run-failed` and names `bell build`, which brings the image.

`bell run` without a name downloads both when they are missing. With [--offline](/docs/offline), both forms end with `not-stored` instead, which names what is missing.

A name that nothing has ends with `program-not-found` and the exit status 1. The error lists the scripts and the programs there are, those of a dependency with their package, and names `bell x <name>` as the way to run a [published program](/docs/published-programs). `bell` does not ask the registry whether such a package exists. Where something below `bins/` of the project is broken, the command ends with that fault instead and looks into no dependency, since the broken folder may be the program you meant.

## A program of a dependency

A library can bring [programs below `bins/`](/docs/manifest#programs), such as a `serve` of `@acme/http`. In a project that depends on it, `bell run` starts one by its name:

```sh
bell run serve --port 8000
bell run --package @acme/http serve --port 8000
```

`bell run` looks in the packages the project itself lists, in `dependencies`, `unsafeDependencies`, and `failedProofDependencies`, path dependencies included. A package further down does not count.

`--package` asks that one dependency alone. Take it where a script or a program of the project has the same name, or where two dependencies have a program of that name: without it, `bell run` then ends with `invalid-request` and names both calls. It needs a name behind it and takes no `--bin`.

`bell` builds the program on your machine, from the installed source at the version `rattlebell.lock` locks, or from the folder of a path dependency as it is. It takes the toolchain of the project, and `--release` and `--target` as for a program of the project. So the program is not the file the registry proved, and each run says so in one line on stderr:

```text
serve is a program of @acme/http 1.2.0, built on this machine from its installed source. It is not the file the registry proved.
```

It then runs like a program of the project: in the folder of the project, with [the same variables](#variables-of-the-program), and [in Docker](#where-the-program-runs) where that one does. [Where the program stands](/docs/building#programs-of-a-dependency) is on Building, and what its code can reach on [Security](/docs/security#building-and-proving-a-package).

Before it looks into the dependencies, `bell run` compares them with `rattlebell.lock`. Where a package is missing or has another version, any name that is no script and no program of the project ends with `not-installed`, and the fix is `bell install`.

A package whose root file is a program can be no dependency. Run its program with [bell x](/docs/published-programs), or keep it as a command with `bell add -g`.

## Several programs

A package can bring [programs below `bins/`](/docs/manifest#programs). `--bin` names the one to run, always a program of the project and never a script:

```sh
bell run --bin serve -- --port 8000
```

`--bin` takes no name beside it: `bell run --bin serve foo` ends with `invalid-request`.

Without `--bin` and without a name, `bell run` starts the only program, or among several the one named like the package without its scope, such as `http` of `@acme/http`. Where neither exists, it ends with `invalid-request` and lists the names.

Running one program leaves the other programs in the output folder as they were. To build every program of the project, run [bell build](/docs/building).

## Arguments of the program

Everything behind the name goes to the script or the program as it stands, a `--` included, and also what `bell` would else read for an option of its own. Without a name, the same holds for everything after the first `--`:

```sh
bell run serve --port 8000 --help
bell run -- --port 8000 --help
```

So an option of `bell` stands before the name or the `--`, as in `bell run --release serve --port 8000`; behind it, it is an argument of the program.

The first word before a `--` that is no option of `bell` is the name. `bell run serve` starts the script or the program `serve`, while `bell run -- serve` starts the program `bell run` takes without a name, with `serve` as its argument.

## Streams, signals, and the exit status

All of this holds for a script as for a program.

The program reads your stdin and writes your stdout and stderr itself. `bell` writes its own lines to stderr alone, so you can pipe the output of the program.

Ctrl+C reaches the program, and `bell` waits until it ended, so a server can shut down in order. A SIGTERM sent to `bell` alone reaches the program too, but of a script only its shell, and not what the shell started. Windows has no such signal: there Ctrl+C reaches a script and all it started, and a program [in Docker](#where-the-program-runs), whose container goes with it.

`bell run` exits with the status of the program, or with 128 plus the number of the signal that ended it, such as 130 after Ctrl+C. Where the program did not start, it exits with 1 and names the error. A program can exit with 1 as well, so a caller that has to tell the two apart takes `--json`.

With `--json`, the stdin of the program is closed, each of its lines is an event of the kind [program-output](/docs/json-output#program-output), and the outcome holds [its exit status](/docs/json-output#what-a-run-leaves).

## Variables of the program

The program gets the environment of your shell, without the variables of `bell`, whose names start with `RATTLEBELL_`, so `RATTLEBELL_TOKEN` is not among them. A script gets more; see [Variables of a script](#variables-of-a-script).

This keeps the token from a program that prints or sends its environment, and is no barrier to one that looks for it: a program that runs directly on your machine has the rights of your user, so it can read the variables of the `bell` that started it, and the token of a `bell login`. For code you do not trust, see [Building and proving a package](/docs/security#building-and-proving-a-package).

## Where the program runs

The program is one for x86-64 Linux. On such a machine it runs directly, with the rights of your user, also where [the compiler runs in Docker](/docs/building#where-the-compiler-runs) for want of a Python. On macOS, on Linux on any other processor, and on Windows on x86-64, it runs in Docker, in the image that also runs the compiler.

On a Mac with Apple silicon, you can [choose a local compiler](/docs/building#with-a-compiler-from-a-folder) with `--compiler <folder>`. The command `bell run --target aarch64-darwin` builds the program for the Mac, with `--release` the optimized one, and starts it there without Docker, with the rights of your user. Such a program is tested, not proved; see [Build natively on a Mac](/docs/building#build-natively-on-a-mac) for what the Mac needs.

In Docker, the program differs from one on your machine in this:

- It sees the folder of the project, on a Mac and on Linux at the path it has on your machine, and can write to it. Beside that it can write to `/tmp` alone, which is empty at the start and gone at the end, unless the folder of the run is `/tmp` itself. `HOME` is `/tmp`.
- On Windows, whose paths name nothing in a container, it sees the project at `/rattlebell/project` and its own file at `/rattlebell/program/<name>`. So hand it a path relative to the project, with `/` between the folders, such as `data/notes.txt`.
- Its own file is read-only, although it stands in the folder of the project.
- It runs as your user and group, on Windows as the user [`nonroot`](/docs/building#on-windows), without any further right, and the image holds no shell and few programs.
- It gets the variables of your shell but those that describe your machine: `PATH`, `HOME`, `TMPDIR`, `SHELL`, `PWD`, `OLDPWD`, `SHLVL`, `USER`, `LOGNAME`, `_`, and all that start with `SSH_`, `DOCKER_`, `XPC_`, or `__CF`. On Windows, those that describe it stay out too, such as `USERPROFILE`, `APPDATA`, `TEMP`, and `SystemRoot`.

### Ports of the program

The address the program knows works on your machine too. `bell run` watches which TCP ports the program listens on, opens each on `127.0.0.1` of your machine, and writes a line for it:

```text
hello listens on http://127.0.0.1:8000
```

That holds for a program that listens on `127.0.0.1` alone as well, and no port has to be named beforehand. Where another program on your machine holds the port, `bell run` takes the next free one and says so:

```text
hello listens on http://127.0.0.1:8001, since the port 8000 is taken on this machine
```

The line says `http` for every port, since `bell` cannot know what the program speaks. The port 49152 is taken in the container, by the relay of `bell`. UDP ports are not opened.

### Services on your machine

Inside the container, `127.0.0.1` is the container itself. A service on your machine, such as a database, is `host.docker.internal` there:

```sh
DATABASE_URL=postgres://host.docker.internal:5432/app bell run
```

On Linux, the service has to listen on the address of the Docker network as well, not on `127.0.0.1` alone.
