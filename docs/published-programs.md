# Published programs

This page explains how `bell x` runs a program of a published package, how `bell add -g` keeps such programs as commands, what bell checks, and what "proved" says about a program.

## bell x

```sh
bell x [--allow-young] [--bin <program>] [--target <target> [--compiler <folder>]] [--yes] <name>[@<version>] [<argument>...]
```

By default, `bell x` downloads the finished file of a program from the registry, checks it, and starts it in the current folder. It needs no project and no compiler. On x86-64 Linux it needs no Docker either; on a Mac, on Linux on another processor, and on Windows on x86-64, it runs the same file [in Docker](#in-docker):

```sh
bell x ratwc notes.txt
bell x --bin serve @acme/http@1.2.0 --port 80
```

The registry made that file itself: it is the one the [proof of the version](/docs/platform-checks#the-programs-of-an-accepted-version) ended with. Nobody uploads a program, so the file belongs to the source the platform checked.

### Arguments of the program

`bell` reads its own options up to the name of the package. Everything behind the name goes to the program as it stands, a `--` included, so `bell x ratwc --help` shows the help of `ratwc`, and `bell x --help` that of `bell x`. An option of `bell`, such as `--json`, stands before the name.

### Which version it takes

Without a version, `bell x` takes the one `bell install` would take in an empty project: the newest version the platform accepted that is not [yanked](/docs/unpublishing#yanking) and at least 72 hours old, or [the fix of an advisory](#the-fix-of-an-advisory), together with the newest accepted versions of the packages below it. A program belongs to those versions, so a yank or a fix in a dependency changes which file runs.

`<name>@<version>` names one exact version, never a range. The same rules hold for it: a version that is yanked, too young, or not accepted ends the command with the code an install uses, such as `version-yanked`, `release-age-unmet`, or `version-not-accepted`. A prerelease is taken only this way, as in `bell x @acme/http@2.0.0-rc.1`. Where the platform accepted a version only together with versions of its dependencies that `bell` does not take now, such as a yanked one, the command ends with `resolution-conflict` and names them. No file of a project is read, so no `rattlebell.json` and no `minimumReleaseAgeHours` changes the choice.

### A version younger than 72 hours

`--allow-young` lifts the age for one call, for the version and for the packages below it:

```sh
bell x --allow-young ratwc notes.txt
```

Without a version, `bell x` then takes the newest accepted one, whatever its age. [The question](#the-question) says how old it is and names each package below it that is young too.

- **It lifts the age alone.** A version that is yanked, refused, or not accepted stays out.
- **It is not remembered.** The next call of that version without the option ends with `release-age-unmet` again while the version is young and closes no advisory, also where you said yes to it before: a yes says that the code may run, not which version is taken. The error names the time to wait for and the whole call with `--allow-young`.
- **`--yes` does not imply it.** Apart from [the fix of an advisory](#the-fix-of-an-advisory), a script takes a young version only where the call names the option.
- **It writes no file**, so it changes nothing for a project. There, [bell add --allow-young](/docs/dependencies#take-a-young-version-now) is the way.

### The fix of an advisory

The version that closes a security advisory needs no `--allow-young`: `bell x`, `bell add -g`, and `bell update -g` take it however young it is, for the package and for each one below it, by [the rule of an install](/docs/dependencies#the-fix-of-a-security-advisory). Once the affected versions are yanked, `bell x` and a first `bell add -g` would take none of them, so the fix waits for its age there. `bell update -g` still takes it at once in place of an affected version this machine keeps. A notice on stderr names each such version with its age and the id and the severity of the advisory, and so does [the question](#the-question). Where `bell` asks nothing, as with `--yes`, the notice stands alone.

A fix that needs a young version of another package waits for it, and the command takes an affected version until then. The notice names what the fix waits for, and until when. [bell x --allow-young](#a-version-younger-than-72-hours) takes it now for one run. For a command this machine keeps, name the version of its package too, as in `bell add -g --allow-young <name>@<version>`: without one, the package [stays at the version it is kept at](#bell-add--g).

### Which program it takes

A package can bring [several programs](/docs/manifest#programs). `--bin` names the one to run. Without it, `bell x` takes the only program, or among several the one named like the package without its scope, such as `http` of `@acme/http`. Where neither exists, it ends with `invalid-request` and lists the names. A program the registry [serves no file of](#when-there-is-no-file) counts here like every other.

`--target` names the target of the file to run. Left out, it is `x86_64-linux`, the one the registry serves proved files for. `aarch64-darwin` [builds the program](#build-it-for-a-mac) on a Mac with Apple silicon.

### The question

`bell x` runs code of others. On x86-64 Linux and for a [native Mac build](#build-it-for-a-mac) the program runs with your user rights. The other runs use [Docker](#in-docker). So before it downloads the program of a version for the first time, it asks, and it asks again when the [files of that version change](#when-the-files-of-a-version-change). It shows:

- the name, the version, and the owner of the package;
- whether the program is proved, and whether it runs in Docker;
- when the version was published, and which packages below it are younger than 72 hours;
- each [fix of an advisory](#the-fix-of-an-advisory) that skips the 72 hours, and each one that waits for them;
- its license, with a link to the license texts of everything the program is built from; for a [private package](/docs/installing#private-packages) the link is left out, since it opens only with a signature;
- a link to its source;
- the registry, where it is not `https://rattlebell.com`;
- the newest version it did not take, with the reason;
- what the program reaches, where it runs in Docker.

Only `y` or `yes` goes on; any other answer ends the command with `confirmation-required`, and nothing is downloaded. `bell` remembers a yes for that version of the package at that registry, together with the files it covers, so it asks once per version, for each of its programs, while those files stay the same. A yes to a run in Docker counts for runs in Docker alone, since a program that runs outside of it reaches more; a yes to a run outside of it counts for both.

Without a person at a terminal, as in a script, in CI, or with `--json`, nobody can answer: `bell x` then ends with `confirmation-required`, unless somebody said yes to the version and its files before on this machine or the call holds `--yes`. `--yes` answers the question of its own run and is not remembered.

#### When the files of a version change

A version does not have one program file for all time. The registry lists the files of a version per combination of the versions below it, each with its SHA-256, and `bell x` takes those of the combination an install would take now. So once a package below the version publishes a new version and the registry proves the combination with it, the same version runs another file.

A yes therefore counts for the files it was given for: the SHA-256 of every program file the registry listed for the version at that moment, and the SHA-256 of the source of the version and of each version below it, which is what a [build on a Mac](#build-it-for-a-mac) takes. Before each run, `bell` compares the file it is about to run, or the sources it is about to build from, with those. When they differ, it asks again, and the question says that the program files of this version changed since you agreed. Without a person at a terminal the call ends with `confirmation-required`, as for a version nobody agreed to. A yes to the new files is kept beside the earlier one, so both stay agreed to.

A yes that a `bell` before this rule kept names no file. `bell` reads it as a yes to no particular file: it asks once more, says so, and then keeps the yes with its files.

### Streams and the exit status

The program reads your stdin and writes your stdout and stderr itself, and `bell` writes its own lines to stderr alone. `bell x` exits with the status of the program, or with 128 plus the number of the signal that ended it. Where the program did not start, it exits with 1 and names the error. The program gets the variables of your shell, without those of `bell`. All this is as for [bell run](/docs/running#streams-signals-and-the-exit-status), with `--json` too.

## Keep a program as a command

`bell add -g` keeps the programs of a published package as commands of your user, which you then call by their names in any folder:

```sh
bell add -g ratwc
ratwc notes.txt
```

Five commands work on what is kept. They read and change no project:

```sh
bell add -g [--allow-young] [--bin <program>] [--compiler <folder>] [--yes] <name>[@<version>]
bell add -g [--allow-young] [--compiler <folder>] [--yes] --from <file>
bell outdated -g [--compiler <folder>] [<name>...]
bell update -g [--compiler <folder>] [--dry-run] [--yes] [<name>...]
bell remove -g <name>...
bell ls -g [--export]
```

`--global` is the long form of `-g`, and `bell install -g` is the same command as `bell add -g`.

### bell add -g

`bell add -g` takes one package and keeps every program of it, each as a command with the name of the program. `--bin` keeps one program alone:

```sh
bell add -g --bin serve @acme/http
```

Without `--bin`, one program [without a file](#when-there-is-no-file) stops the whole call, and the error names the programs `--bin` can keep.

The [version](#which-version-it-takes) follows the rules of `bell x`, with [--allow-young](#a-version-younger-than-72-hours) too, and so does [the question](#the-question): a yes to a version counts for both commands, but for one to a run in Docker. A program that is kept already at the version is not asked about again while its file is the one that is kept, but one you add to it later is, where nobody said yes to the version and its files before. Where the registry lists [another file](#when-the-files-of-a-version-change) for a kept program of the same version, `bell add -g` and `bell update -g` ask before they move its command there, unless somebody said yes to that file before or the call holds `--yes`.

The version stays until you move it, also when a newer one is out or its owner yanks it. So for a package that is kept already, `bell add -g` changes only what you name:

- **Without a version** it takes the version that is kept, and says so where a newer one is out. Where `bell` does not take that version any more, such as after a yank, the call ends with the reason, and the commands stay as they are until `bell update -g`.
- **With another version** it moves the whole package there.
- **With `--bin`** it adds that program to those that are kept.
- **Without `--bin`** it keeps every program of the package from then on.

Where nothing is left to do, it says so, asks nothing, and downloads nothing.

A version you kept with `--allow-young` stays while it is young: a later `bell add -g` or `bell update -g` without the option neither fails for its age nor moves it back. That holds for the kept version and the versions below it alone, so a newer young version still needs the option, unless it is [the fix of an advisory](#the-fix-of-an-advisory). `bell add -g --allow-young <name>` moves no kept package either; the notice about a newer young version names the call that does, with the version.

### Take your commands to another machine

On the old machine, save the list of packages, their versions and your choices of programs.

```sh
bell ls -g --export > programs.json
```

Check that the command succeeded before you copy the file. The export reads the records offline. A broken record stops the export. The file names the registries and the packages, including private ones. It carries no tokens, approvals, paths or executable files.

On the new machine, read the file before you use it, then run

```sh
bell add -g --from programs.json
```

Bell checks the whole file first. It asks for permission on this machine as for a single package. `--yes` answers for **all** the packages in this run. The usual [release age](#a-version-younger-than-72-hours) applies, with its exception for [the fix of an advisory](#the-fix-of-an-advisory). Bell only contacts the registry you selected. For a list from several registries, run the command again with `--registry <url>` for each one.

Each package keeps its exact version and its selection of programs. The versions below it can change. Bell points out a different combination or a different proved file. For a local build on a Mac you can [choose a compiler on the new machine](#kept-commands-need-no-docker). The built program has no comparable proved file.

A package already kept with a different version, registry or selection stays as it is. A failure leaves the other packages free to finish and sets the exit status to 1. Run the same command again after a fix. A complete matching package needs no download, and a missing link can be repaired.

### Where the commands stand

Each command is a link in `~/.local/bin`, or in the folder [RATTLEBELL_BIN_DIR](/docs/environment-variables#rattlebell_bin_dir) names. When that folder is not in your `PATH`, `bell add -g` prints the line that adds it. A link leads straight to the file of the program in `<RATTLEBELL_HOME>/programs/`. What is kept, `bell` records in `<RATTLEBELL_HOME>/kept-programs/`, one file per package. While `bell` cannot read one of these files, `bell add -g` adds nothing, since the file may hold the name of the new command; the error says what to do with it.

### When a name is taken

`bell` never replaces a command of others. It ends with `command-taken`, before the question, when the name of a new command is taken:

- something else stands under the name in the folder of the commands;
- your `PATH` finds another command of that name;
- another kept package holds the name;
- it is `bell`, `b`, or `rattlebell`.

The error names every name that is taken and what holds it. Remove or rename the other command, or keep another program of the package with `--bin`.

For a command that is kept already, only its own path counts: another command of that name elsewhere on your `PATH` stops no update.

A package is kept from one registry at a time. `bell add -g` for a package kept from another registry ends with `registry-mismatch`: run `bell remove -g <name>` first.

### bell update -g

`bell update -g` moves the packages you name, or every kept package, to the version a first `bell add -g` would take now, also a package you added with an exact version. A package you added at a prerelease stays there until a newer version is out that `bell` takes without its name, such as the release after it. Only where `bell` does not take the kept version any more, such as after a yank, and no newer one is out, does the package move to an older version. The command takes no version; `bell add -g <name>@<version>` moves a package to the one you name.

It asks [the question](#the-question) for each new version, unless the call holds `--yes`. The same version proved with newer versions of its dependencies brings [other files](#when-the-files-of-a-version-change) of the kept programs, so it asks for these too, and the question says that the files changed. Without a person at a terminal and without `--yes`, such a package fails with `confirmation-required` and its commands stay at the files they have.

- **A package kept with every program** gets a command for each program the new version brings, and loses those of the programs it no longer has.
- **A package kept with `--bin`** keeps the programs you named that the new version still has. One it dropped comes back with a later version that has it again. Where the new version has none of them, the package fails and nothing of it changes.

Each package is updated on its own. One that fails, such as for a name that is taken or for a download that broke off, stops no other, and the command then exits with 1. A name that is not kept ends the command with `not-found` before anything starts.

#### See what an update would do

`bell update -g --dry-run` shows what the update of the same packages would do, and changes nothing: it asks no question, downloads no program, builds none, and writes no link and no record. For each package it names the version the update would move it to, the commands it would remove, whether it would ask [the question](#the-question), and how each command would change:

- `added`: the package gets a command it did not have.
- `updated`: the command gets another file.
- `restored`: the command gets the file it is kept with again, since the file or the link to it is gone or leads elsewhere.
- `unchanged`: the command stays as it stands.

A package can change at the same version too: its programs were proved with newer versions of its dependencies, or a command has to be restored. Several packages are planned one after another as the update takes them, so a name one package gives up counts as free for the next one.

What stops an update before its question stops the dry run of that package with the same error, such as a name that is taken, and the command exits with 1. What comes later no dry run can foresee: your answer to the question, a download that breaks off, or a build on a Mac that fails. It takes no lock, so it shows the moment it runs in, and the update decides anew.

### bell outdated -g

`bell outdated -g` lists the kept packages that are not up to date, all of them or those you name:

- **Kept**: the version that is kept.
- **Update**: the version `bell update -g` would leave the package at. `(its commands change)` stands behind the kept version where the update would change commands or their record at that version; `bell update -g --dry-run` shows which.
- **Programs**: whether the programs after the update are proved, or "tested, not proved" as on [a Mac with Apple silicon](#where-a-program-runs).
- **Newest**: the newest release that is published and not yanked. Where `bell` does not take it now, the reason stands behind it, such as `(proved, but younger than the minimum release age until 2026-12-28T09:57:00.922Z, in 42 hours)`. A prerelease is taken by its name alone, so a newer one is no news here.

It decides as `bell update -g` does and changes nothing, so a package an update would fail for stands below the list with that error. The command then exits with 1, else with 0, whatever it lists.

### bell remove -g

`bell remove -g` deletes the commands of the packages you name and forgets the packages. It deletes only links `bell` made. Where something else stands in the place of one by now, `bell` leaves it alone and names it. The files in `<RATTLEBELL_HOME>/programs/` stay too. The command asks no registry, so it works offline.

### bell ls -g

`bell ls -g` lists each kept package with its version, its commands, and its registry, where that is not `https://rattlebell.com`. It asks no registry. For each command it says how its link stands:

- `linked`: the link leads to the file that is kept.
- `outdated`: the link leads to another file, left by a call that was stopped.
- `missing`: the link is gone, or the file it leads to.
- `replaced`: something else stands in its place, or somebody changed the file it leads to.

For `outdated` and `missing` it names `bell update -g <name>`, which brings the commands back in order. An update replaces nothing of others and no changed file, so for `replaced` it first names the path to look at: remove what stands there, or the changed file it leads to, then run the update.

[bell doctor](/docs/install-the-cli#look-for-problems-with-bell-doctor) also says whether your `PATH` finds each command.

### What a start does not check

A kept command starts without `bell`. That differs from `bell x`:

- `bell` compares the SHA-256 of the file when it makes the link, not at each start. A file changed after that runs as it is.
- No start asks a question, or looks for a yank or a newer version.
- The program gets all variables of your shell, those of `bell` such as `RATTLEBELL_TOKEN` and `RATTLEBELL_READ_TOKEN` included.

## What "proved" says

A proved program has no undefined behaviour: it reads and writes no memory that is not its own, whatever its input is. The registry serves the files of proved programs alone.

It is no judgment of what the program does. A proved program can still crash, give a wrong result, or do something you do not want, such as delete your files or send them to someone. And a package written to deceive the tools of the proof could falsify its own check; see [What the container cannot rely on](/docs/platform-checker#what-the-container-cannot-rely-on). So look at who owns the package and at its source before you say yes.

## What bell checks

- The document of the package lists the size and the SHA-256 of each file. `bell` stops a download that grows past that size, compares the SHA-256 before the file can be executed, and moves it into place in one step. A file that differs ends the command with `integrity-mismatch` and leaves nothing behind.
- Before each start, `bell x` reads the stored file again and compares its SHA-256. A changed file is refused with `integrity-mismatch`, and the fix names the file to delete. A command `bell add -g` keeps [has no such check at its start](#what-a-start-does-not-check).
- The download carries no token, neither to the registry nor to another host the registry sends it on to. For a private package, `bell` first asks the registry, with your token, for a [signed address](/docs/security#private-packages).

The files stand in `<RATTLEBELL_HOME>/programs/`, by default `~/.rattlebell/programs/`, each in a folder named by its SHA-256, so a second run downloads nothing. With [--offline](/docs/offline), a program that was downloaded before runs without a network, and any other ends with `not-stored` before the question. The files of kept commands stand there too. After an update, the file of an older version stays. [`bell store prune --programs --dry-run`](/docs/installing#the-program-store) shows how much space the programs take and which files can go. Leave out `--dry-run` to remove those files while keeping the files of global commands.

## Where a program runs

The registry serves programs for `x86_64-linux`, which need a processor with AVX2. Where `bell x` runs such a file depends on the machine:

- **On x86-64 Linux with AVX2**, it starts the file itself.
- **On macOS, on Linux on another processor, and on Windows on x86-64**, it runs the same file [in Docker](#in-docker).
- **On x86-64 Linux without AVX2, on Windows on ARM, and on any other system**, it ends with `host-unsupported` before the question and before any download of a file. A program [without a file for any target](#when-there-is-no-file) ends with that reason instead. The program cannot be built there either, so the fix names machines that run it, such as x86-64 Linux with AVX2. For Linux in WSL2, see [Where the compiler runs](/docs/building#where-the-compiler-runs).

### In Docker

On such a machine, `bell x` runs the proved file for x86-64 Linux in a container, by the rules of [bell run](/docs/running#where-the-program-runs). It needs Docker, such as Docker Desktop, and neither a project nor a compiler. What Docker needs on Windows, and what was run there, is on [Building](/docs/building#on-windows):

- **It stays the proved file.** `bell` compares its SHA-256 before each start, and the container cannot write it.
- **The program reaches the current folder alone**, at the path it has on your machine, or on Windows at `/rattlebell/project`, and can write to it. So start it in the folder it is to work in: a path that leads out of there does not exist for it, and on Windows none that names a drive.
- **It reaches the network.** Each port it listens on [opens on your machine too](/docs/running#ports-of-the-program), and `bell` writes a line with the address. A service on your machine is [`host.docker.internal`](/docs/running#services-on-your-machine) for it.
- **The first run downloads an image**, the one that also runs the compiler, and `bell` says so in a line.

Without Docker, the command ends with `docker-not-found`, and where Docker does not run, with `docker-not-running`, both before the question. On a Mac, `bell` offers to start Docker first.

### Build it for a Mac

When a command needs a local build, it compiles only the programs it needs and the crates they use. For example, `bell x` builds the program it will run, and `bell add -g --bin serve @acme/http` builds only `serve`.

On a Mac with Apple silicon, `bell x --target aarch64-darwin` builds the program from its source and runs it without Docker. **Such a program is tested, not proved**, and `bell` says so in the question and on each run. It builds anew on each run.

By default, the build needs the [toolchain for a Mac](/docs/toolchains#toolchains-for-a-mac) of the release that proved the package. If the registry has none, the command ends with `toolchain-not-found` before the question.

To use an [unpacked Mac compiler](/docs/building#with-a-compiler-from-a-folder) instead, name its folder before the package.

```sh
bell x --target aarch64-darwin --compiler "$HOME/rattle-aarch64-macos" @acme/http
```

Choose a compiler you trust. Its driver runs with your user rights. `bell` reports the version and commit from the folder and checks no registry digest for it. A relative path starts where you ran `bell`. This choice applies to this run alone. It leaves [the question](#the-question) about the source files in place. [Offline](/docs/offline), you still need the package documents and sources, including the dependencies, in the store.

### Kept commands need no Docker

A command `bell add -g` keeps is a link to the file of the program, which starts without `bell`, and so without Docker. So `bell add -g` and `bell update -g`, which take no `--target`, bring what the machine starts itself:

- **On x86-64 Linux with AVX2**, the proved file.
- **On a Mac with Apple silicon**, a program they build from its source when they bring it, not when you start it. They, `bell outdated -g`, and `bell ls -g` name such a program "tested, not proved" each time.
- **Everywhere else**, on Windows too, nothing: they end with `host-unsupported`.

On Apple silicon, you can choose a [trusted compiler folder](#build-it-for-a-mac) for the programs the command needs to build.

```sh
bell add -g --compiler "$HOME/rattle-aarch64-macos" @acme/http
bell update -g --dry-run --compiler "$HOME/rattle-aarch64-macos"
bell update -g --compiler "$HOME/rattle-aarch64-macos"
```

The same option works with `bell add -g --from programs.json` and `bell outdated -g`. Both previews check the folder where a build would be needed. They run no compiler. A working command at the chosen version stays in place. Naming a compiler alone never forces a rebuild.

The folder applies to this call alone. Neither the record nor the export holds the path. Pass `--compiler` again on a later update to use the same folder.

Where they bring nothing on a machine that runs the proved file in Docker, the error names the call of `bell x` that does.

## When there is no file

Only a program with a file can run. Otherwise `bell x`, `bell add -g`, and `bell update -g` end with `program-not-found` and say why:

- **The registry lists no program of the version.** It is a library, or it was proved before the registry kept programs. A later version, or a new check of this one, can bring them.
- **The license is not open.** The registry passes on a program only when the package and every package below it have [an open license](/docs/platform-checks#the-programs-of-an-accepted-version). The message names the package and its license.
- **A license text is missing.** The message names the package that carries none.
- **The registry took the file back.** The message says why. A Mac with Apple silicon does not build such a program either.
- **The registry does not hold the file**, such as one that was too large to keep.
- **This `bell` does not know the reason.** A newer registry can withhold a file for a cause this version of `bell` cannot name. The fix is a newer `bell`. A Mac with Apple silicon does not build such a program either.
- **There is no program for the target you named.** The message lists the targets that have one: those the registry serves a file for, and `aarch64-darwin` on a Mac that would build the program.
- **There is no program for this machine.** The machine could run a program for its target, and the version has none for it. The message lists the targets that have one, and the fix links the source.

Where no target has a program, `bell` names the reason the registry gives, whatever `--target` says and whatever machine it runs on. For a license that is not open, a missing license text, or a file the registry does not hold, the fix links the source to build the program from: on this machine where it [can build](/docs/building#where-the-compiler-runs), and else on one that runs the compiler, such as x86-64 Linux with AVX2.

On a Mac with Apple silicon, `bell x` never builds a program in place of a missing file by itself, since the built one is not proved. Where a build can bring the program, the fix names `--target aarch64-darwin`.

A file the registry lists and cannot send at the moment is `program-unavailable`: try again later.
