# Published programs

This page explains how `bell x` runs a program of a published package without a Rattle compiler, what bell checks before it starts, and what "proved" says about the program.

## bell x

```sh
bell x [--bin <program>] [--target <target>] [--yes] <name>[@<version>] [<argument>...]
```

`bell x` downloads the finished file of a program from the registry, checks it, and starts it in the current folder. It needs no project, no compiler, and no Docker:

```sh
bell x ratwc notes.txt
bell x --bin serve @acme/http@1.2.0 --port 80
```

The registry made that file itself: it is the one the [proof of the version](/docs/platform-checks#the-programs-of-an-accepted-version) ended with. Nobody uploads a program, so the file belongs to the source the platform checked.

### Arguments of the program

`bell` reads its own options up to the name of the package. Everything behind the name goes to the program as it stands, a `--` included, so `bell x ratwc --help` shows the help of `ratwc`, and `bell x --help` that of `bell x`. An option of `bell`, such as `--json`, stands before the name.

### Which version it takes

Without a version, `bell x` takes the one `bell install` would take in an empty project: the newest version the platform accepted that is not [yanked](/docs/unpublishing#yanking) and at least 72 hours old, together with the newest accepted versions of the packages below it. A program belongs to those versions, so a yank or a fix in a dependency changes which file runs.

`<name>@<version>` names one exact version, never a range. The same rules hold for it: a version that is yanked, too young, or not accepted ends the command with the code an install uses, such as `version-yanked`, `release-age-unmet`, or `version-not-accepted`. A prerelease is taken only this way, as in `bell x @acme/http@2.0.0-rc.1`. Where the platform accepted a version only together with versions of its dependencies that `bell` does not take now, such as a yanked one, the command ends with `resolution-conflict` and names them. No file of a project is read, so no `rattlebell.json` and no `minimumReleaseAgeHours` changes the choice.

### Which program it takes

A package can bring [several programs](/docs/manifest#programs). `--bin` names the one to run. Without it, `bell x` takes the only program, or among several the one named like the package without its scope, such as `http` of `@acme/http`. Where neither exists, it ends with `invalid-request` and lists the names. A program the registry [serves no file of](#when-there-is-no-file) counts here like every other.

`--target` names the machine the program is for. Left out, it is the one `bell` runs on.

### The question

`bell x` runs code of others with the rights of your user. So before it downloads the program of a version for the first time, it asks. It shows:

- the name, the version, and the owner of the package;
- whether the program is proved;
- its license, with a link to the license texts of everything the program is built from;
- a link to its source;
- the registry, where it is not `https://rattlebell.com`;
- the newest version it did not take, with the reason.

Only `y` or `yes` goes on; any other answer ends the command with `confirmation-required`, and nothing is downloaded. `bell` remembers a yes for that version of the package at that registry, so it asks once per version, for each of its programs.

Without a person at a terminal, as in a script, in CI, or with `--json`, nobody can answer: `bell x` then ends with `confirmation-required`, unless somebody said yes to the version before on this machine or the call holds `--yes`. `--yes` answers the question of its own run and is not remembered.

### Streams and the exit status

The program reads your stdin and writes your stdout and stderr itself, and `bell` writes its own lines to stderr alone. `bell x` exits with the status of the program, or with 128 plus the number of the signal that ended it. Where the program did not start, it exits with 1 and names the error. The program gets the variables of your shell, without those of `bell`. All this is as for [bell run](/docs/running#streams-signals-and-the-exit-status), with `--json` too.

## What "proved" says

A proved program has no undefined behaviour: it reads and writes no memory that is not its own, whatever its input is. The registry serves the files of proved programs alone.

It is no judgment of what the program does. A proved program can still crash, give a wrong result, or do something you do not want, such as delete your files or send them to someone. And a package written to deceive the tools of the proof could falsify its own check; see [What the container cannot rely on](/docs/platform-checker#what-the-container-cannot-rely-on). So look at who owns the package and at its source before you say yes.

## What bell checks

- The document of the package lists the size and the SHA-256 of each file. `bell` stops a download that grows past that size, compares the SHA-256 before the file can be executed, and moves it into place in one step. A file that differs ends the command with `integrity-mismatch` and leaves nothing behind.
- Before each start, `bell x` reads the stored file again and compares its SHA-256. A changed file is refused with `integrity-mismatch`, and the fix names the file to delete.
- The download carries no token, neither to the registry nor to another host the registry sends it on to.

The files stand in `<RATTLEBELL_HOME>/programs/`, by default `~/.rattlebell/programs/`, each in a folder named by its SHA-256, so a second run downloads nothing. No command removes them. You can delete the folder at any time; the next run downloads what it needs again.

## Where a program runs

The registry serves programs for `x86_64-linux`, which run on x86-64 Linux on a processor with AVX2. `bell x` never uses Docker.

- **On x86-64 Linux without AVX2, on Linux on any other processor, on a Mac with an Intel processor, and on Windows**, it ends with `host-unsupported` before the question and before any download of a file, and its fix links the source. A program [without a file for any target](#when-there-is-no-file) ends with that reason instead. To run the program there, [build it](/docs/building) from that source. Such a program is not the proved file.
- **On a Mac with Apple silicon**, `bell x` builds the program from its source with a [toolchain for a Mac](/docs/toolchains#toolchains-for-a-mac), and `--target aarch64-darwin` names the same. **Such a program is tested, not proved**, and `bell` says so in the question and on each run. It needs what [a native build](/docs/building#build-natively-on-a-mac) needs. Where no release has a toolchain for a Mac, it ends with `toolchain-not-found` before the question. It builds anew on each run.

## When there is no file

Only a program with a file can run. Otherwise `bell x` ends with `program-not-found` and says why:

- **The registry lists no program of the version.** It is a library, or it was proved before the registry kept programs. A later version, or a new check of this one, can bring them.
- **The license is not open.** The registry passes on a program only when the package and every package below it have [an open license](/docs/platform-checks#the-programs-of-an-accepted-version). The message names the package and its license.
- **A license text is missing.** The message names the package that carries none.
- **The registry took the file back.** The message says why. A Mac with Apple silicon does not build such a program either.
- **The registry does not hold the file**, such as one that was too large to keep.
- **This `bell` does not know the reason.** A newer registry can withhold a file for a cause this version of `bell` cannot name. The fix is a newer `bell`. A Mac with Apple silicon does not build such a program either.
- **There is no program for the target you named.** The message lists the targets that have one: those the registry serves a file for, and `aarch64-darwin` on a Mac that would build the program.
- **There is no program for this machine.** The machine could run a program for its target, and the version has none for it. The message lists the targets that have one, and the fix links the source.

Where no target has a program, `bell x` names the reason the registry gives, whatever `--target` says and whatever machine it runs on.

A file the registry lists and cannot send at the moment is `program-unavailable`: try again later.
