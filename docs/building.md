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
2. Otherwise the machine must be x86-64 Linux with AVX2, the only host Rattle runs on. On any other machine `bell build` ends with the error `host-unsupported`. A local build in a container is planned next, and a remote build may follow.
3. On such a machine, the toolchain that [rattlebell.json](/docs/manifest#rattle) pins, from the store. Without a pin it ends with `toolchain-not-pinned`, and with a pin the store does not hold, with `toolchain-not-installed`. The fix of both is `bell toolchain install`.

`bell build` never downloads a compiler on its own: only `bell toolchain install` does.

While the compiler works, `bell build` says which crate it compiles and passes on each line the compiler prints. See [Commands](/docs/commands#output) for how a terminal shows it.

## Nothing of a package runs

`bell build` runs the Rattle compiler and nothing else. Rattle has no build scripts and no procedural macros, so a package brings no program that runs while it is built. What the compiler computes at compile time, such as a constant that calls a `const fn` of a dependency, the compiler evaluates itself. `bell` never evaluates the `BUILD.bazel` a package may carry.

## Print the commands

```sh
bell build --print
```

With `--print`, `bell build` prints the `rattle build` commands and runs none. Use it to see what a build would do, or to run the compiler yourself.
