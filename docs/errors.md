# Errors

This page explains the shape of an error of `bell` and lists every error code with its HTTP status.

## The shape of an error

Every error carries three fields:

- `code`: a stable code from the table below.
- `message`: what went wrong.
- `fix`: a ready prompt with which an AI agent, or you, fixes the cause.

With `--json`, `bell` prints the outcome as one line of JSON on stdout, and a failed command exits with status 1. For an error, the outcome is `ok: false` with the error beside it:

```json
{
  "ok": false,
  "error": {
    "code": "invalid-package-name",
    "message": "The package name \"File_Path\" holds an upper-case letter.",
    "fix": "Use lower-case letters and digits in segments joined by single underscores, such as file_path. Write a scoped name as @scope/name, which is the crate scope__name."
  }
}
```

A command that succeeds prints `ok: true` with its result. The whole contract of `--json`, with the events and the exit status, is in [JSON output](/docs/json-output).

## Error codes

The status is the HTTP status the registry answers the code with. A code without a status is one only the CLI raises, such as `lockfile-frozen` or `compiler-not-found`.

<!-- bell:error-codes -->

## Confirmation errors

This code comes from a command that shows what a step does, and may ask a person, before it goes on:

- `confirmation-required`: nobody confirmed the step. The answer was not the one the question takes, which is `y` or `yes` for a change of the pin and the name of the package for `bell add --allow-failed-proof`, or `bell add --allow-failed-proof` ran without a person at a terminal, as in CI or with `--json`. The command changed nothing. The fix is to run the command again at a terminal and answer the question; an AI agent stops and leaves the answer to its user. The code also stands for a project that changed while the command ran, so that what the command showed may no longer hold: another pin in `rattlebell.json`, or, for a `bell toolchain install` that changes the pin, other packages in `rattlebell.lock`. The command then writes neither file, and the fix is to run it again.

## Platform check errors

This code comes from [Platform checks](/docs/platform-checks#what-an-install-takes):

- `version-not-accepted`: no version of the range is accepted by the platform for this project, as for a package proved only with another Rattle than the [pinned one](/docs/installing#the-rattle-that-counts) or one the registry does not check, or no graph holds only versions the platform accepted together, or a frozen install met a locked version the platform does not accept, accepted only with other versions, its registry does not list, or its owner unpublished. The message names the state of each version it held back, such as `(pending at the platform)`, `(not checked by its registry)`, `(proved with Rattle fedcba9, this project uses Rattle 0123456)`, or, for a locked version, `(not listed by its registry)` or `(unpublished)`. When no accepted graph exists, it names the package in the way and the versions it was accepted with, such as `The platform accepted a 1.0.0 only with b 1.0.0, which ^1.1.0 from the project app keeps out.`; [When no accepted graph exists](/docs/platform-checks#when-no-accepted-graph-exists) lists the ways out. For a range, the message says how to add the package anyway, with `bell add <name> --unsafe`, or with `bell add <name>@<version> --allow-failed-proof` where the platform refused every version it held back, or that nobody knows whether an entry helps, and the fix tells an AI agent to stop and ask its user, since only the user decides to build with a package the platform has not accepted. For a frozen install, the fix is `bell install --no-frozen-lockfile`, which moves each such package to an accepted version or names the command that adds it anyway, and a commit of the lockfile. Two more sources: `bell pack` and `bell publish` refuse a project while its `failedProofDependencies` holds an entry, and the fix is a version the platform accepted, or another package. And `bell add --allow-failed-proof` stops when it cannot show [what failed](/docs/platform-checks#a-version-whose-proof-failed), because the latest check of the version is not a refusal, where the fix is to try later, or because this `bell` does not know the reason, where the fix is a newer `bell`.

## Project folder errors

`bell` keeps folders of its own in a project: `.rattlebell/crates/`, `.rattlebell/build/`, `.rattlebell/check/`, and `.rattlebell/prove/`.

- `project-folder-linked`: a link or a file stands where one of these folders or `.rattlebell/` itself belongs. `bell` writes and deletes through no link of a project, since a project may be a clone that someone else wrote, and a link there would lead out of the project. The fix is to delete the link itself, not what it leads to, then run the command again.

## Store errors

These codes come from an install into the store under `RATTLEBELL_HOME`, of a package, a toolchain, or a proof kit:

- `disk-space-insufficient`: the file system of the store lacks room for the archive an install downloads, or for its unpacked tree. The fix is to free the room the message names on it, or to set `RATTLEBELL_HOME` to a folder on a disk with room, then run the command again.

## Toolchain errors

These codes come from [Toolchains](/docs/toolchains) and from how [bell build](/docs/building#how-bell-build-finds-the-compiler), [bell check](/docs/checking#the-machine), and [bell prove](/docs/proving) find the compiler and the place to run it:

- `toolchain-not-found`: the registry holds no verified toolchain of the commit named, or none at all yet.
- `proof-kit-not-found`: `bell toolchain install --proof-kit` names a toolchain the registry has built no proof kit for yet, or the registry no longer holds the archive the command asks for, such as that of a kit it just withdrew. The fix is to run the command again once `bell toolchain ls` shows a kit for the toolchain, or to set `RATTLE_HOME` to a checkout of your own.
- `proof-kit-unavailable`: the registry lists the proof kit, and its archive cannot be downloaded at the moment, because the registry does not serve it right now, or because GitHub, where the registry [sends the download on to](/docs/toolchains#proof-kits), refused it. Where the registry gave no reason of its own, the message names the address that refused and its status. The fix is to run the command again later, and to report the message to the maintainers of rattlebell when it keeps failing.
- `toolchain-not-pinned`: `rattlebell.json` names no `rattle`, and `RATTLE_HOME` is not set. The fix is `bell toolchain install`.
- `toolchain-not-installed`: the store lacks the toolchain the project pins. The fix is `bell toolchain install`.
- `host-unsupported`: the machine runs the compiler neither directly nor in Docker: it is x86-64 Linux without AVX2, or Windows. In [Docker](/docs/building#build-in-docker) it also stands for a fault of the x86-64 emulation: Docker runs no x86-64 program, or the emulated processor lacks AVX2.
- `docker-not-found`: the machine runs the compiler in Docker and finds no `docker` on the `PATH`. The fix is to install Docker Desktop, or Docker Engine on Linux.
- `docker-not-running`: the machine runs the compiler in Docker, and `docker version` reaches no engine. The fix is to start Docker Desktop or the engine; on Linux, a user outside the group `docker` may lack the right to reach it.

## Check errors

These codes come from how [bell check](/docs/checking) finds the Rattle tree and Bazel, and from a [check in Docker](/docs/checking#check-in-docker). [bell prove](/docs/proving) finds and runs both the same way, so it ends with these codes too. A refusal or an undecided package is a result of the check, not an error, and so is a goal or a mistake of `bell prove`; see [Checking](/docs/checking#the-three-states) and [Proving](/docs/proving#exit-status).

- `proof-kit-not-installed`: `RATTLE_HOME` is not set, and the store holds no proof kit of the toolchain the project pins. The fix is `bell toolchain install --proof-kit`, or `RATTLE_HOME` set to a checkout of your own.
- `rattle-tree-incomplete`: the Rattle tree lacks a path a verified build needs; the message names each one. For a checkout of `RATTLE_HOME` the fix is to build Rattle there and record its results; for a damaged proof kit of the store it is `bell toolchain install --proof-kit`, which installs the kit again. `bell toolchain install --proof-kit` raises it too, for a kit the registry served without such a path, and asks to report the kit to the maintainers of rattlebell.
- `bazel-not-found`: no `bazel` starts from the `PATH`. The fix is Bazelisk installed as `bazel`.
- `bazel-version-mismatch`: `bazel --version` prints another version than the `.bazelversion` of the Rattle tree names. The fix is Bazelisk installed as `bazel`. In a [check in Docker](/docs/checking#check-in-docker), check that a container of Docker reaches the network, since Bazelisk downloads Bazel on the first run. If it does, remove the [volume](/docs/checking#the-volume) of the check.
- `bazel-probe-timed-out`: `bazel --version` prints no version within `--timeout`, such as a Bazelisk still downloading its Bazel. The fix is one run of `bazel --version` in the workspace folder, or more seconds. In a [check in Docker](/docs/checking#check-in-docker), the fix is one `docker pull` of the checker image, or more seconds.
- `build-failed`: something stopped `bazel --version` before it answered, such as Ctrl-C, and the fix is to run the command again. `bell prove` also ends with it when its [preparation or its trial](/docs/proving#what-a-round-costs) gives no answer, where the output before the error names the cause, and when the script of the trial cannot start, where the message names the script and what the system or Docker answered. Such a script lies in the project, so a file system mounted `noexec` stops it.
- `check-path-unsupported`: the path of the Rattle tree holds a control character, or the root file of a crate lies outside `src/` or holds a character a Bazel label refuses, or the path of a source in a crate holds an equals sign. The fix for that last one is to rename the file or the folder.
- `docker-run-failed`: in a check in Docker, `docker run` started no container for Bazel, such as for an image it cannot download. What Docker printed stands before the error. The fix is to mend what it names.
- `docker-build-aborted`: in a check in Docker, a program was killed, or Bazel ran out of memory or ended abnormally. Most likely Docker has too little memory; a second `bell check` of the same project, which ends the container of the first, is the other cause.

Once the build runs, `docker-build-aborted` and the `host-unsupported` of an instruction the processor lacks are no error of the command: `bell check` reports what it knows of each package, and the fault beside it as [hostFault](/docs/checking#a-fault-of-the-machine).
