# Running

This page explains how `bell run` builds and starts a program of the project, what the program gets, and how you reach it where it runs in Docker.

## bell run

```sh
bell run [--release] [--bin <program>] [--target <target>]
```

Run it in a project after `bell install`. `bell run` first builds the project as [bell build](/docs/building) does, then starts the program in the folder of the project. A build that fails starts nothing. A library without a program has nothing to run: `bell run` then ends with `invalid-request`.

When the project holds other packages than `rattlebell.lock` locks, `bell run` stops with `not-installed` before it builds; see [A current install](/docs/building#a-current-install).

With `--release` it builds and starts the optimized program, as [bell build --release](/docs/building#development-and-release) leaves it in `.rattlebell/release/`. Without the option it is the program for development, in `.rattlebell/build/`.

Like `bell build`, it proves nothing; [bell check](/docs/checking) gives the verdict.

To run a program of a published package without a project and without a compiler, take [bell x](/docs/published-programs).

## Several programs

A package can bring [programs below `bins/`](/docs/manifest#programs). `--bin` names the one to run:

```sh
bell run --bin serve -- --port 8000
```

Without `--bin`, `bell run` starts the only program, or among several the one named like the package without its scope, such as `http` of `@acme/http`. Where neither exists, it ends with `invalid-request` and lists the names. It builds every program each time, whichever one it starts.

## Arguments of the program

Everything after `--` goes to the program as it stands, also what `bell` would else read for an option of its own:

```sh
bell run -- --port 8000 --help
```

So `--release` stands before the `--`, as in `bell run --release -- --port 8000`; behind it, it is an argument of the program. An argument before the `--` that is no option of `bell` ends the command with `invalid-request`.

## Streams, signals, and the exit status

The program reads your stdin and writes your stdout and stderr itself. `bell` writes its own lines to stderr alone, so you can pipe the output of the program.

Ctrl+C reaches the program, and `bell` waits until it ended, so a server can shut down in order.

`bell run` exits with the status of the program, or with 128 plus the number of the signal that ended it, such as 130 after Ctrl+C. Where the program did not start, it exits with 1 and names the error. A program can exit with 1 as well, so a script that has to tell the two apart takes `--json`.

With `--json`, the stdin of the program is closed, each of its lines is an event of the kind [program-output](/docs/json-output#program-output), and the outcome holds [its exit status](/docs/json-output#what-a-run-leaves).

## Variables of the program

The program gets the environment of your shell, without the variables of `bell`, whose names start with `RATTLEBELL_`. So a token of the registry never reaches it.

## Where the program runs

The program is one for x86-64 Linux. On such a machine it runs directly, with the rights of your user, also where [the compiler runs in Docker](/docs/building#where-the-compiler-runs) for want of a Python. On macOS and on Linux on any other processor, it runs in Docker, in the image that also runs the compiler.

On a Mac with Apple silicon, `bell run --target aarch64-darwin` builds the program for the Mac, with `--release` the optimized one, and starts it there without Docker, with the rights of your user. Such a program is tested, not proved; see [Build natively on a Mac](/docs/building#build-natively-on-a-mac) for what the Mac needs.

In Docker, the program differs from one on your machine in this:

- It sees the folder of the project, at the path it has on your machine, and can write to it. Beside that it can write to `/tmp` alone, which is empty at the start and gone at the end. `HOME` is `/tmp`.
- It runs as your user and group, without any further right, and the image holds no shell and few programs.
- It gets the variables of your shell but those that describe your machine: `PATH`, `HOME`, `TMPDIR`, `SHELL`, `PWD`, `OLDPWD`, `SHLVL`, `USER`, `LOGNAME`, `_`, and all that start with `SSH_`, `DOCKER_`, `XPC_`, or `__CF`.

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
