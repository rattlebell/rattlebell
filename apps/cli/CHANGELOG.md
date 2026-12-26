# Changelog

What changed for a user of `bell` in each release of the npm package `rattlebell`, the newest first. The releases up to 0.2.0 came without a changelog.

## 0.9.0

### Breaking changes

- build, check, and prove with the compiler releases of the Rattle Foundation, which need neither Bazel nor a checkout of the compiler: a project pins a release such as `rattle-foundation@0.1.0-preview.3`, and `bell build`, `bell check`, and `bell prove` download what they need of it (#83, #85)

  To move a project of an earlier version over, run `bell install --no-frozen-lockfile` in its folder, then commit `rattlebell.json` and `rattlebell.lock`. The install pins the newest release, resolves every dependency anew, and writes the lockfile in a format an earlier `bell` does not read. Until then, each command that reads the two files ends with an error that names this command.

  What a script has to know:

  - `RATTLE_HOME`, `bell build --print`, and `bell prove --only` are gone.
  - `bell check` has a fourth answer, `uncheckable`, for a package that uses what the proofs of the compiler do not cover. It exits with `3` for it, as for `undecided`.
  - With `--json`, `bell check` and `bell prove` give each package an `answer` of one form, and a version held back names `acceptedCompiler` and `judgedCompiler` in place of `acceptedRattle` and `judgedRattle`.
  - A second `bell build` or `bell prove` of one project ends with `project-busy` while the first one runs.

  On x86-64 Linux the compiler needs Python 3.11 or later on the `PATH`. Without it, on macOS, and on Arm Linux it runs in Docker, in a small public image.

  An earlier version left the folders `toolchains` and `proof-kits` in `~/.rattlebell`, and the Docker volume `rattlebell-check-<your user ID>`, which no command removes. Delete them once you use no earlier `bell` any more.

### Features

- write a `Rattle.json` beside `rattlebell.json` with each install, for the language server of an editor (#85)

### Fixes

- write through no link in the place of a folder `bell` keeps in a project (#85)
- build with a crate whose manifest holds a key of a later release (#72)
- refuse a path with an equals sign in a package (#77)

## 0.8.0

### Breaking changes

- add `bell prove` and name every goal in `bell check`, which now refuses a package whose source Rattle rejects, such as for a misspelled name, a type error, or a hole: it exits with `2` where it exited with `3`, and its `--json` carries the new refusal kind `source-rejected` and the new field `goals`, so a script that reads the exit status or the JSON has to know them (#71)

### Fixes

- report an unreadable file or folder of a pack as an error (#74)
- name the network as the cause when an answer of the registry breaks off (#73)
- tell a proof kit the registry does not serve from one it does not hold (#75)

## 0.7.0

### Features

- run on Node.js 22.15 and newer (#70)

### Performance

- spare bell check the downloads no result needs (#65)

### Fixes

- keep project edits made while a command resolves (#62)
- answer not-in-graph for bell why constructor (#61)

## 0.6.0

### Breaking changes

- take a version the platform refused only through `--allow-failed-proof`, no longer through `--unsafe`: a project whose entry of `unsafeDependencies` took such a version has to move it with `bell add <name>@<version> --allow-failed-proof` (#55)

### Features

- install only what is proved for the Rattle of the project (#54)

### Fixes

- refuse a minimum release age no date can hold (#58)
- `bell check` decides a library through a program that links it, and refuses one that rests on an undefined `extern` item (#53)
- a version search that finds no end stops at a bound and names the packages that contradict each other (#51)

## 0.5.0

### Features

- ask npm for a newer bell on every bell --version (#35)
- run bell check in Docker on macOS and on Linux that is not x86-64 (#41)
- install bell with curl and name the update command of each install (#36)
- take only dependency combinations the platform accepted (#34)

### Fixes

- name only changes that help when no accepted dependency graph exists (#39)

## 0.4.0

### Features

- add bell i as the alias of bell install (#23)
- hold back every version of a package the registry does not check (#24)

### Fixes

- keep concurrent replaces of one proof kit from failing each other (#29)
- fail a frozen install that cannot check a locked version (#32)

## 0.3.0

### Features

- show a notice of a newer bell once a day (#16)
- install the proof kit of a toolchain with bell toolchain install --proof-kit (#10)
- install only versions the platform accepted (#8)
- add bell check, the verified build of a project through bazel (#7)

## 0.2.1

### Features

- run bell build in docker where the compiler cannot run (#5)
- ship the licence notices of the bundled packages (#2)
