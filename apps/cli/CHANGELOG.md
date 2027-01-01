# Changelog

What changed for a user of `bell` in each release of the npm package `rattlebell`, the newest first. The releases up to 0.2.0 came without a changelog.

## 0.16.0

### Breaking changes

- take each folder in `crates/` as an internal crate, and a folder with a `rattlebell.json` of its own as another package (#276, #277, #278)

  `bell` used to pack a folder `crates/` as it was and never compiled it. Now it belongs to the package: `bell build`, `bell check`, `bell test`, `bell lint`, and `bell fmt` read each crate in it. A folder there without `src/lib.rt` or `src/lib.rs`, or a source file right in `crates/`, is an error of the package, so `bell check` can refuse a package it accepted before. The same holds for a dependency with such a folder.

  `bell pack` and `bell publish` now read `crates/` and `bins/` too. They end with `invalid-package-folder` where one holds what does not belong there, or where `rattlebell.json` spells the root `./src/lib.rt` instead of `src/lib.rt`. The message names each fault. Move the folder out of `crates/`, or give it the form of [an internal crate](https://rattlebell.com/docs/manifest#internal-crates).

  A package no longer carries a folder with a `rattlebell.json` of its own, such as an example project, and `bell pack` names each one it leaves out. Below `bins/`, such a folder is no program of the package anymore, so `bell run` does not find it, and `bell build`, `bell check`, and `bell test` leave it out. Run these commands and `bell publish` in its own folder, or delete that `rattlebell.json` if the files belong to the package around it.

  A proof now covers the internal crates as well, so `bell test` names no proof from before the update. Run `bell check` once to have it back.

- build only the program that `bell run` starts (#232)

  `bell run` used to build every program of the project on each call. It now leaves the others as they were, and an error in one of them no longer stops it. A script that starts one program and then uses another, or that takes `bell run` as the check that all of them compile, has to run `bell build` first.

- check the x86-64 emulation before `bell` downloads a toolchain (#238)

  This concerns a machine that runs the Linux compiler through an emulation, such as a Mac with Apple silicon. Where the emulation starts no program or lacks AVX2, `bell fetch` used to download a toolchain that could not run there. It now ends with `host-unsupported` before the download. Turn on Rosetta in Docker or renew the emulation; see the [docs](https://rattlebell.com/docs/building#faults-of-the-emulation). A job that only prepares packages can run `bell fetch --packages-only`.

- install the fix of a security advisory without the minimum release age (#396)

  Where a security advisory reaches the version `bell` would keep or take, `bell` now takes the nearest newer version none reaches, even one younger than `minimumReleaseAgeHours`. This holds in every command that chooses versions, such as `bell update`, `bell audit --fix`, `bell x`, and a `bell install` without a lockfile. An install from a lockfile moves nothing. The output names each version that skipped the age, and `--json` lists it in `youngFixes`. No option turns this off: to decide on each new version yourself, commit `rattlebell.lock` and install with `--frozen-lockfile`; see the [docs](https://rattlebell.com/docs/dependencies#the-fix-of-a-security-advisory).

- count folders toward the package limit and cap the depth of a path and the size of the packed manifest (#398)

  A package can hold up to 20,000 files and folders together. For example, `src/a.rt` and `src/b.rt` count as three entries because they share the folder `src/`. A path can have up to 64 parts, including the file name, and the packed `rattlebell.json` can take up to 256 KiB. Run `bell pack` before publishing. If you exceed a limit, shorten the paths, trim the manifest or split the package.

- change the text of `bell search`, `bell diff`, and `bell tree --depth` (#230, #309, #338)

  This concerns only a script that reads this text. The text of `bell search` starts with a line of column names and has the columns Score and Likes before the description. In `bell diff`, a change in your project starts with its file, line, and column. In `bell tree --depth`, a package that several paths reach stands at its shortest one, so lines can move. Read the output of `--json` instead: it holds every field it had before.

### Features

- divide a package into internal crates below `crates/` (#278)

  The programs and the library of a package can share code that no other package sees, and the platform proves it with the package; see the [docs](https://rattlebell.com/docs/manifest#internal-crates). A `bell` before 0.16.0 cannot build a version whose main crate uses one.

- publish and install private packages (#395)

  `bell publish --private` publishes a package with a scope for the members of that scope alone. Private packages are a beta by invitation: the registry switches them on for a scope. After `bell login`, a member installs one like any other package, and a job in CI takes a read token in `RATTLEBELL_READ_TOKEN`; see the [docs](https://rattlebell.com/docs/publishing#private-packages). Once `bell` stores something of a private package, it closes [the store](https://rattlebell.com/docs/installing#the-store) to the other users of the machine.

- count the downloads of CI apart from the others (#380)

  Where the environment sets `CI`, `bell` downloads each package from the path below `/registry/ci`. It is the same file from another path, and there is nothing to set. The registry can then show the [downloads](https://rattlebell.com/docs/downloads#downloads-of-ci) of a package without those of CI. If your CI reaches the registry through a proxy that allows single paths, allow `/registry/ci/` too. Without it, `bell` takes the path from before.

- warn when `bell update` takes a weaker contract, and take none with `--no-weaker-contracts` (#280)

  `bell update` now asks the registry for the contracts of both versions of each package it moves. The warning changes neither the update nor its exit status; see the [docs](https://rattlebell.com/docs/installing#contracts-that-got-weaker).

- preview an update with `bell update --dry-run`, or fail a job when one is due with `--check` (#260, #312)
- find contracts that allow different results for the same input with `bell strength` (#320, #323, #343)
- list the public functions without a contract with `bell docs --contract-coverage` (#365)
- mark compiler errors, failed tests, open goals, changed contracts, unformatted lines, and the findings of `bell mutate` in GitHub Actions (#286, #293, #294, #302, #310, #311, #314)

  These annotations need no option, and `--json` leaves them out. No exit status changes.

- save the findings of `bell lint`, `bell diff`, `bell mutate`, `bell strength`, and `bell docs --contract-coverage` as SARIF with `--sarif` (#328, #347, #357, #362, #372)
- write a JUnit XML report with `bell test --junit` (#287)
- choose what `bell test` runs with `--doc`, `--no-doc`, `--exact`, `--ignored`, and `--skip` (#263, #266, #324, #349)
- list matching tests and examples without running them with `bell test --list` (#268)
- run optimized tests with `bell test --release` (#333)
- split the tests across CI jobs with `bell test --shard`, and limit parallel work with `--jobs` (#337, #371)
- stop at the first failing target with `bell test --fail-fast`, and fail when no test ran with `--fail-on-empty` (#259, #355)
- preview, split, and select the changes of `bell mutate` with `--list`, `--shard`, and `--kind` (#301, #305, #358)
- build one program with `bell build --bin`, or check the sources without building a program with `--check` (#303, #327, #330)
- give the place of each compiler error in the JSON output (#313)
- compare a project with another folder or an exact published version with `bell diff --against` and `--against-version` (#307, #321)
- show in `bell diff` where each changed contract is declared (#309)
- preview formatting changes with `bell fmt --diff` (#269)
- let a `bell lint` job pass with warnings about code alone with `--allow-code-warnings` (#288)
- check sources, read lints, measure contracts, find missing ones, and preview mutations through `bell mcp` (#334, #339, #341, #360, #369)
- start `bell tree` at one package, follow its dependents with `--invert`, or draw a graph with `--dot` (#265, #295, #342)
- show one shortest chain or a limited number in `bell why` with `--shortest` and `--limit` (#254, #353)
- show scores and likes in `bell search` and `bell info --stats` (#230, #391, #401)

  A [like](https://rattlebell.com/docs/finding-packages#the-likes-of-a-package) was called a star before. `bell search --sort likes` lists the packages with the most likes first. With `--json`, the number stands in `likeCount`. The field `starCount` is its older name and stays, with the same value.

- rank packages with `bell search --sort`, and list every match with `--all` (#227, #248)
- find functions by their contracts, names, and types with `bell functions`, also through `bell mcp` (#388)
- list the scripts and programs of a project with `bell run --list` (#270)
- list the paths `bell docs` takes with `bell docs --list` (#271)
- choose the folder of the written file with `--output-dir` in `bell pack` and `bell docs` (#281)
- compare a saved tarball with what the project would publish with `bell pack --verify` (#289)
- name packed files from `node_modules/` and `target/`, and those Git ignores, before a publish (#244, #385)
- run and keep published programs on a Mac with an unpacked compiler, through `--compiler` in `bell x`, `bell add -g`, and `bell update -g` (#366, #370)
- offer to start Colima, OrbStack, or Podman on a Mac where Docker uses it (#239)
- resume an interrupted download of a toolchain, also with the next command, and show its progress (#233, #240, #243, #394)
- choose what `bell fetch` prepares with `--target`, `--packages-only`, and `--build-only` (#322, #348, #351)
- check with `bell doctor --project` whether a project can work offline, for one target with `--target` and with an unpacked Mac compiler with `--compiler` (#252, #350, #352)
- list the stored packages with `bell store ls`, and check or repair them with `bell store verify` (#247, #264)
- list the toolchains on this machine with `bell toolchain ls --local` (#258)
- let backup programs skip the stored packages and toolchains (#384)

  The next download into each of the two folders writes a `CACHEDIR.TAG` there, so the folder of the toolchains gets its own only with the next toolchain or proof kit. A backup program that heeds this file leaves the folder out, and `bell` downloads its content again after a restore.

- complete option values, programs, test files, and indirect dependencies in the shell (#251, #261, #267, #283)

### Performance

- start `bell` faster, above all for the help, `--version`, and shell completion (#228, #229, #234, #249, #250, #331)
- plan the changes of `bell mutate` faster in large projects (#306, #317, #318)
- follow the dependencies of large projects faster in `bell why` and `bell tree` (#253, #262)
- show `bell docs` faster for packages with many types (#235, #256)
- suggest similar names faster (#255)
- ask the registry for its toolchains only once per install (#325)
- unpack packages faster when many files share the same folders (#406)

### Fixes

- no longer say in `bell docs` that a function leaves nothing behind but its result (#382)

  Rattle cannot see every write to shared memory, so the claim could be wrong. It never counted in the score of a package. The claim `no-effects` is gone from `bell docs --json` too, and no other claim takes its place. The registry already states it for no package, so a script that looks for it found nothing before this release either, and behaves as before.

- show every package within the levels of `bell tree --depth` (#338)
- keep `bell why` working on very long dependency chains (#332)
- keep `bell mutate` working on very large functions, such as generated ones (#319)
- keep the options and filters of `bell test` in the command an error suggests (#340)
- keep a stored package read-only when `bell` fails to move it (#246)
- report missing standard library crates and missing permission to run `rattle` when `bell doctor` checks a Mac compiler with `--compiler` (#404, #408)
- skip files you cannot execute on Unix when `bell add -g` and `bell doctor` look for a command on `PATH` (#423)
- explain why rootless Podman cannot read a toolchain (#245)
- keep tables readable in narrow terminals (#242)
- handle Ctrl-C while a program is starting (#241)

## 0.15.0

### Breaking changes

- let an approval cover the program files that were approved (#178)

  A yes to `bell x` or `bell add -g` now counts for the files it was given for, no longer for the version alone. So `bell` asks once more about each version you agreed to with an earlier `bell`, and again whenever the files of a version change. `bell update -g` now asks before it moves a kept program to other files of the same version too, which it did without a question before.

  Without a person at a terminal, these calls end with `confirmation-required`. In a script or CI, pass `--yes`, or answer the question once at a terminal of that machine; see the [docs](https://rattlebell.com/docs/published-programs#the-question).

### Features

- show the workflow that published each version in bell info (#226)
- remove a stored toolchain or its proof kit by pin (#225)
- follow environment proxy settings for registry requests (#224)
- move past direct dependency ranges with bell update --latest (#223)
- complete subcommands, scripts and dependencies in the shell (#221)
- add local dependencies with bell add --path (#220)
- show programs and targets in bell info (#216)
- export and restore globally installed commands (#215)
- wait for the platform check after publishing (#208)
- keep terminal questions interactive with --plain (#207)
- diagnose local compiler and command setup with bell doctor (#206)
- reconcile independent lockfile edits during install (#202)
- show the latest platform check for one package version (#203)
- preview updates to global programs (#199)
- preview and prune unused files in the program store (#196)
- retry registry reads after temporary failures (#192)
- find versioned Python interpreters for native builds (#187)
- build and run with a local compiler on Apple silicon (#184)
- add bell mcp, an MCP server for the project at hand (#176)
- find the update that broke a proof with bell bisect (#175)
- show what a package offers with bell docs (#172)
- show what each package may do and warn when an update gains more (#168)
- run bell in Ubuntu under WSL2 and mend what goes wrong there (#164)
- report and fix the security advisories of locked versions (#170)

  `bell audit` now also exits with 2 when a security advisory reaches a locked version, so a job that runs it can fail with an unchanged lockfile. `--severity <level>` sets from which severity on it does, and `bell audit --fix` moves the lockfile to versions no advisory reaches; see the [docs](https://rattlebell.com/docs/ci#auditing-the-locked-packages).

- build, check, and prove on Windows in Docker (#169)
- compare the contracts of two versions with bell diff (#167)
- import the project file of another Rattle tool with bell init --from (#163)
- build and run programs natively on a Mac with --target aarch64-darwin, in `bell` since 0.12.0 (#104)

### Performance

- overlap package document reads while resolving dependencies (#198)

### Fixes

- suggest similar names when bell info cannot find a package (#219)
- suggest only overrides that resolve the project (#218)
- point to Docker memory when a proof step is killed (#217)
- explain missing C compilers in Docker builds (#214)
- catch crate and proof names the compiler refuses (#213)
- report when the compiler cuts its list of proof errors (#212)
- point out proof files the compiler skips (#211)
- distinguish bar segments without color (#210)
- name the root files left out of builds and proofs (#209)
- keep proof cache advice out of normal output (#205)
- skip packages another store prune already removed (#200)
- suggest matching bell commands for familiar package manager names (#197)
- reject invalid global options and accept -h and -v (#195)
- use the default home when RATTLEBELL_HOME is empty (#193)
- stop the compiler when the terminal closes or a job is cancelled (#189)
- recognise abandoned builds after a Mac changes networks (#191)
- report duplicate keys in manifests and lockfiles (#186)
- finish an install when the reader of a pipe exits (#185)
- distinguish registry outages from missing versions (#182)
- keep concurrent changes to the same project (#181)
- keep the spaces between command names when help wraps (#180)

## 0.14.0

There is no 0.13.0.

### Features

- create a whole project with `bell new` and `bell init` (#133)
- run the tests of a project with `bell test` (#151)
- format the sources of a project with `bell fmt` (#140)
- show the lints of the compiler with `bell lint` (#148)
- add `bell mutate` (#152)
- show what breaks an open goal and what is known at it in `bell prove` (#138)
- manage packages natively on Windows (#136)
- ship `bell` as one file that needs no installed Node.js (#134)
- install `bell` with Scoop, mise, and Nix (#154)
- work offline with `bell fetch` and `--offline` (#137)
- draw the dependency tree with `bell tree` (#128)
- add `bell audit`, which lists the locked packages known to be bad (#129)
- file security advisories with `bell advisory` (#149)
- deprecate a package or a range of its versions with `bell deprecate` (#132)
- take a young version with `--allow-young`, and run `bell x` on a Mac through Docker (#135)
- list only direct dependencies in `bell outdated` on a terminal (#143)
- add a JSON Schema of `rattlebell.json` for completion in an editor (#130)

### Fixes

- start `bell` again after an install through the install script (#100)
- leave a package undecided when a full disk stops its proof (#144)

## 0.12.0

### Breaking changes

- keep a project to `rattlebell.json` and `rattlebell.lock` alone (#103)

  `rattlebell.json` is now the only manifest of a project, so an install leaves nothing else for you to look after. `bell` used to write a `Rattle.json` and copies of the sources in `.rattlebell/rattle/` beside it, and works without them now.

  Those an earlier `bell` wrote stay where they are. Delete both, or keep them if you run `cargo rattle` by hand: they are then yours to keep up to date.

- stop at installed packages `rattlebell.lock` does not lock (#120)

  After a pull, `bell build`, `bell run`, `bell check`, and `bell prove` used to work with the older packages the project still held. But for a script of `bell run`, which needs no install, they now end with `not-installed` and name each package that differs, so you build against the versions the lockfile locks; see the [docs](https://rattlebell.com/docs/building#a-current-install).

  The fix is `bell install`, which none of them runs by itself. A script that builds after a pull has to run it first.

- refuse what looks like a program below `bins/` and is none (#102)

  A package can now hold several programs below `bins/`, a folder `bell` left out without a word until now. In a project that has such a folder already, these are now errors: a folder without a root file, a `.rt` or `.rs` file right in `bins/`, a name no program can have, and a link. Give each program its `bins/<name>/src/main.rt`, and move everything else out of `bins/`; see the [docs](https://rattlebell.com/docs/manifest#programs).

  In the result of `bell build --json`, `outputPath` is now `null` for a project whose programs leave open which one `bell run` starts, and the new `programs` lists them all; see the [docs](https://rattlebell.com/docs/json-output#what-a-build-leaves).

### Features

- run a published program with `bell x` (#118)

  `bell x <name>` downloads a program the registry proved and runs it in the current folder, with no project, no compiler, and no Docker. It compares the SHA-256 of the file before each start, and asks once per version before code of others runs; a script or CI answers with `--yes`. The files run on x86-64 Linux on a processor with AVX2. On any other machine, and for a program the registry holds no file of, the command says why; see the [docs](https://rattlebell.com/docs/published-programs).

- keep published programs as commands with `bell add -g` (#119)

  `bell add -g <name>` makes the programs of a package commands of your user, each a link in `~/.local/bin`, and never replaces a command that is there already. `bell ls -g` lists them, `bell update -g` moves them to a newer version, and `bell remove -g` deletes them. A kept command starts without `bell`, so no start compares its SHA-256 again, and it gets every variable of your shell, `RATTLEBELL_TOKEN` included; see the [docs](https://rattlebell.com/docs/published-programs#keep-a-program-as-a-command).

- run a script or a program by its name with `bell run <name>` (#121, #122)

  The new key `scripts` in `rattlebell.json` gives the shell commands of a project a name. `bell run <name>` starts the script of that name, or else the program of the project, or else the one of a package the project depends on directly. `--package <name>` asks one dependency alone. A call by name downloads nothing, and a program of a dependency is built on your machine from its installed source; see the [docs](https://rattlebell.com/docs/running).

  An earlier `bell` refuses a `rattlebell.json` that holds `scripts`, so everybody who works on the project, and its CI, needs 0.12.0 before you add the key. `bell publish` leaves it out.

  The result of `bell run --json` gains `kind`, which says what ran, and `name`. That of a script has no `outputPath`; see the [docs](https://rattlebell.com/docs/json-output#what-a-run-leaves).

- hold several programs in one package, below `bins/` (#102)

  Each folder below `bins/`, such as `bins/serve/`, is a program of its own. `bell build`, `bell check`, and `bell prove` take every one together with the package, and a version is accepted only when each of them is proved. `bell run --bin <program>` starts one; see the [docs](https://rattlebell.com/docs/manifest#programs).

- build an optimized program with `--release` (#110)

  `bell build --release` and `bell run --release` optimize the program and every package it depends on, and put it into `.rattlebell/release/`, beside the one for development in `.rattlebell/build/`. Their `--json` results name the `mode` of the build; see the [docs](https://rattlebell.com/docs/building#development-and-release).

- name the README of a package with the key `readme` (#111)

  The optional key `readme` in `rattlebell.json` names the Markdown file that is the README of the package, where that is not the `README.md` at its root. `bell publish` refuses a file the package does not carry. An earlier `bell` refuses a project whose `rattlebell.json` holds the key, so everybody who works on it, and its CI, needs 0.12.0 first. A `bell` before 0.9.0 cannot build a project that installs such a version; see the [docs](https://rattlebell.com/docs/manifest#readme).

- give `bell search --json` the `keywords` and the `starCount` of each package (#106, #112)

## 0.11.0

### Breaking changes

- give every command one calm output (#99)

  On a terminal, each command shows short blocks with a sign and a color for each state, and names the command that follows. `bell build` shows how many functions have a proof, a contract without one, or no contract, and `bell check` and `bell prove` show the packages as one bar, with those that need you below it. In a pipe, in CI, and for an AI agent, the same facts are plain lines; see the [docs](https://rattlebell.com/docs/commands#output).

  New beside it:

  - `--verbose` shows every line of the compiler and the name of each package a command else counts. Without it, the lines the compiler prints on every run stay away, unless something other than your sources stops the run.
  - `bell install` asks on a terminal whether to move a project of `bell` before 0.9.0 over, in place of ending with an error.
  - On macOS, `bell` offers to open Docker when it is not running, and goes on by itself.
  - `bell help <command>` prints the help of a command, and an unknown command names the closest one.
  - The notice of a newer `bell` no longer names an old version for hours after a quick command.

  What a script has to know:

  - The text of every command changed, on stdout and on stderr, but for that of `bell --version` and the script of `bell completion`. A script that reads the text takes `--json` instead, whose form is stable.
  - Without `--json`, an error in a pipe or in CI is a block of `error` with its code, `cause`, and `fix`, in place of the message and a `Fix prompt for an agent`; see the [docs](https://rattlebell.com/docs/errors#the-shape-of-an-error).

  The exit statuses, the error codes, and the events under `--json` stay. The `--json` results gain fields and lose none: `name`, `durationMs`, and `functions` for `bell build`, and `writtenFileNames` for `bell toolchain install`; see the [docs](https://rattlebell.com/docs/json-output#what-a-build-leaves). The `message` and the `fix` of some errors read otherwise, such as those of Docker, of a full disk, and of an unknown command, so a script goes by the `code`.

## 0.10.0

### Features

- add bell run (#96)

  `bell run` builds the project as `bell build` does, then starts its program in the folder of the project and exits with the status of the program. Everything after `--` goes to the program as it stands, such as `bell run -- --port 8000`. On macOS and on Linux on any processor but x86-64, the program runs in Docker, and `bell run` opens each TCP port it listens on at `127.0.0.1` of your machine and writes a line with the address; see the [docs](https://rattlebell.com/docs/running).

  With `--json`, each line of the program is an event of the new kind `program-output`, and the result holds `outputPath` and `exitStatus`; see the [docs](https://rattlebell.com/docs/json-output#what-a-run-leaves).

## 0.9.1

### Features

- say when a proved newer version is held back only by its release age (#94)

  `release-age-unmet` leads with that version, the time an install takes it from, and the entries of `minimumReleaseAgeExclude` that take it now, those of its young dependencies included. An install that passes such a version over ends with one line that says the same, and `bell outdated` and `bell info` name the wait too. Which versions an install takes stays as it was.

  The `--json` results gain fields and lose none: `releaseAgeExclusion` for `bell install`, `bell add`, `bell update`, and `bell remove`, `remainingMs` and `acceptanceRefusal` in a `reason` of the kind `too-young`, `newestReleaseAgeWait` for `bell outdated`, and `tooYoung` for `bell info`; see the [docs](https://rattlebell.com/docs/json-output#versions-held-back).

## 0.9.0

### Breaking changes

- build, check, and prove with the compiler releases of the Rattle Foundation, which need neither Bazel nor a checkout of the compiler: a project pins a release such as `rattle-foundation@0.1.0-preview.3`, and `bell build`, `bell check`, and `bell prove` download what they need of it (#83, #85)

  To move a project of an earlier version over, run `bell install --no-frozen-lockfile` in its folder. It replaces the commit the project pins with the newest release, resolves every dependency anew, and writes the lockfile in a format an earlier `bell` does not read. For a project that pins no commit, such as one built with `RATTLE_HOME`, run `bell toolchain install` after it. Then commit `rattlebell.json` and `rattlebell.lock`. Until a project has moved, each command that reads the two files ends with an error that names the install.

  What a script has to know:

  - `RATTLE_HOME`, `bell build --print`, and `bell prove --only` are gone.
  - `bell toolchain install` takes a release such as `rattle-foundation@0.1.0-preview.3`, and refuses a commit.
  - `bell check` has a fourth answer, `uncheckable`, for a package that uses what the proofs of the compiler do not cover. It exits with `3` for it, as for `undecided`.
  - When its `--timeout` runs out, `bell check` leaves every package `undecided`, also one it had refused by then, and so exits with `3`.
  - `bell prove` tries the goals of the dependencies too, and exits with `1` also when it has no answer for a package, such as an `uncheckable` one.
  - A second `bell build` or `bell prove` of one project ends with `project-busy` while the first one runs.

  What changed in the `--json` results, whose present form the [docs](https://rattlebell.com/docs/json-output) show:

  - `bell check` names the `compiler` in place of `target`, and gives each package an `answer` with its `state` and its `cause`, in place of `state`, `refusal`, `goals`, and `cause` beside each other. Its `provenance` has a new form, and `hostFault` is gone.
  - `bell prove` gives `packages`, each with an `answer` of the same form, in place of `goals`, `mistakes`, `reports`, and `unprintedErrorCount`.
  - `bell build` names no `isPrintOnly`, and its `outputPath` is `null` for a library.
  - `bell toolchain ls` names each toolchain by its `pin` and its `compiler`, in place of `rattle` and `verifiedAt`, and its `proofKit` is never `outdated`, `incomplete`, or `unlisted` any more.
  - `bell toolchain install` names in `toolchain` the `compiler` with the integrity of each archive, in place of `rattle`, `target`, and `integrity`, and its `proofKit` holds `installed` alone.
  - `bell info` lists the `checks` of each version, in place of `platformChecks`, and `bell search` the `latestVersionCheckState`, in place of `latestVersionPlatformCheckState`.
  - A version held back names `acceptedCompiler` and `judgedCompiler`, in place of `acceptedRattle` and `judgedRattle`, and its `state` can be `uncheckable`.
  - The event `compiler-output` always names `stderr` as its `stream`.
  - An error names no code of Bazel or of a checkout any more, such as `bazel-not-found` or `rattle-tree-incomplete`, and a proof kit that cannot be downloaded ends with `toolchain-unavailable` in place of `proof-kit-unavailable`.

  On x86-64 Linux the compiler needs Python 3.11 or later on the `PATH`. Without it, on macOS, and on Arm Linux it runs in Docker, in a small public image.

  No command removes the toolchains, the proof kits, and the Docker volume an earlier version left on the machine. Once you use no earlier `bell` any more, delete them by hand; the folders are read-only, so they take their write rights back first:

  ```sh
  find ~/.rattlebell/toolchains ~/.rattlebell/proof-kits -type d -exec chmod u+w {} +
  rm -rf ~/.rattlebell/toolchains ~/.rattlebell/proof-kits
  docker volume rm rattlebell-check-$(id -u)
  ```

- list the 20 closest matches of `bell search <word>...`, the best one first, in place of every package whose name starts with the query (#91)

  What a script has to know:

  - With a word, `packages` in the `--json` result holds the 20 closest matches in their rank, in place of every match by name. That holds for a scope such as `@acme/` too. Without a word, it still holds every package by name.
  - `hasMorePackages` is new and says whether more packages match than `packages` holds.
  - `similarPackages` is new and holds packages with similar names when hardly any package matched.

### Features

- find a package with `bell search` by the words of its name, its keywords, its owner, and its description, and by a similar name when hardly any package matches (#91)
- pin the newest release of the compiler with `bell init` (#85)
- write a `Rattle.json` beside `rattlebell.json` with each install, for the language server of an editor, and keep one you wrote or changed (#85)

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
