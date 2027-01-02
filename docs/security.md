# Security

This page gathers what rattlebell does to keep a package and its install safe, what each part protects against, and what rattlebell does not check.

The safe choice is the default. Many package managers leave it to you to know the options that make an install safe; `bell` asks you to name what you want less safe, such as with `--no-frozen-lockfile` or an entry in `unsafeDependencies`. Where a part has such an opt-out, its section names it.

An agent that installs unattended takes the defaults as they are, so they must be the safe ones. It can read these docs as `/llms.txt` or as an agent skill, and each error of `bell` carries a `fix`, a ready prompt for it. See [For AI agents](/docs/getting-started#for-ai-agents).

rattlebell is in beta, and no outside party has audited it yet. This page describes how each protection works and where it ends.

## The integrity of a tarball

It protects against a tarball that was changed after its publish, in storage or on the way to you.

At a publish, the registry computes the SHA-256 of the uploaded tarball and stores it as the integrity of the version, written as `sha256-` followed by the hash in base64. `bell install` pins it in `rattlebell.lock` for each package of the registry. Before it unpacks a tarball, `bell` reads it whole and compares its SHA-256 with the integrity of the lockfile; a tarball that does not match fails with `integrity-mismatch`, and not a byte of it is unpacked. An install that resolves against the registry also fails with `integrity-mismatch` when the lockfile pins another integrity than the registry holds.

A package that passed the check stays in the store, read-only, in a folder that its version and that integrity name, and `bell` takes it from there without hashing it again. A lockfile that pins another integrity for the version reaches no such folder, so `bell` fetches the tarball and checks it against the integrity of that lockfile. See [Lockfile](/docs/lockfile#integrity) and [the store](/docs/installing#the-store).

## The lockfile

It protects against a run in CI that installs something other than what the lockfile you committed pins.

`rattlebell.lock` pins the version and tarball hash of each package from the registry. For a [path dependency](/docs/dependencies#path-dependencies), it records the folder and the names of the packages it depends on. It holds no hash of the files in that folder.

In [CI](/docs/ci#the-frozen-lockfile), `bell install` takes the lockfile as it stands and fails with `lockfile-frozen` instead of changing it. `bell install --no-frozen-lockfile` opts out. See [Frozen lockfile](/docs/lockfile#frozen-lockfile).

## The minimum release age

It protects against a version published a moment ago, such as one an attacker pushed with a stolen account, before anyone had time to notice it.

`bell` installs no version younger than `minimumReleaseAgeHours`, 72 hours by default, unless it is [the fix of a security advisory](#advisories). When no version of a range is old enough and none is such a fix, the install fails with `release-age-unmet`. `minimumReleaseAgeExclude` lifts the rule for a package by its name, or for every package of a scope as `scope__*`, and `0` turns it off. The settings of your project decide for the whole graph. [--allow-young](/docs/dependencies#take-a-young-version-now) takes a young version on your word: `bell add` writes the entry for it, and `bell x` and `bell add -g` lift the rule for the one call. No other option implies it, `--yes` included. The rule is about what an install takes: `bell diff` and `bell docs` [read a young version](#reading-the-contracts-of-a-version) too.

`bell` applies the rule when it chooses a version, not the registry. A frozen install takes the versions of the lockfile as they stand, so the rule held when the lockfile was written. See [Dependencies](/docs/dependencies#minimum-release-age).

## Nothing runs on install

It protects against an install script that runs the code of a package on your machine.

`bell install` downloads, checks, unpacks, and links; it runs nothing. Rattle has no build scripts. `rattlebell.json` has a key for [scripts](/docs/manifest#scripts), and no install, build, pack, or publish runs one: a script runs only when you call it with `bell run <name>`. The scripts of a dependency never count, and a published package does not even hold them. See [Installing](/docs/installing#nothing-runs).

`bell add`, `bell update`, and `bell audit --fix` run no code of a package either. But where the pinned toolchain is on the machine, they start its compiler, which reads the sources of the changed packages to [warn of a gained capability](/docs/capabilities#the-warning-of-a-gained-capability). [Building and proving a package](#building-and-proving-a-package) says what a source written to exploit the compiler could do. `bell install` and `bell remove` start no compiler.

A script you call runs with the rights of your user, and everything it starts can read `RATTLEBELL_TOKEN` and `RATTLEBELL_READ_TOKEN`. So read the scripts of a project you cloned before you run one; see [Variables of a script](/docs/running#variables-of-a-script).

## The project folder

It protects against a clone that leads `bell` out of its own folder, or that brings along what a build or a proof takes as its own work.

A project you cloned is someone else's folder. `bell` creates `.rattlebell/` and each folder below it step by step, and ends with `project-folder-linked` when a link stands in the place of one, so no command writes or deletes outside the project through it. The folders that commands such as `bell build` keep between their runs stand under `RATTLEBELL_HOME`, for your user alone, and `bell check` works in a new folder there on each run. See [Building](/docs/building#where-it-keeps-its-files).

The packages are taken as they are linked in `.rattlebell/crates/`, and `bell` does not check their files again before a build. So run `bell install` first in a project you cloned: it points each link at the package `rattlebell.lock` names, also a link that came with the clone.

## Building and proving a package

Here the protection ends where the trust in a package does: each command that builds, proves, or lints hands the sources of every package to the compiler, and `bell check`, `bell prove`, `bell mutate`, and `bell bisect` hand them to the prover as well. [bell bisect](/docs/finding-a-broken-update) does so for versions the project does not hold now: those of the earlier lockfile and those published between, each one that an install would take. [bell capabilities](/docs/capabilities) hands the sources of every package to the compiler too. `bell add`, `bell update`, and `bell audit --fix` hand it those of the changed packages and of everything below them, where the toolchain is on the machine, and they do so before they write `rattlebell.json` and `rattlebell.lock`. `bell diff` and `bell docs` can hand over [a package no project of yours installed](#reading-the-contracts-of-a-version).

The tools of [bell mcp](/docs/mcp#what-runs-on-your-machine) call what stands behind these commands, so an AI agent that proves, checks, adds a package, or reads contracts or capabilities runs the compiler on the same sources in the same way.

None of these commands starts a program of a package. By default they run the tool, the compiler, and the prover of the pinned toolchain, whose archives `bell` checked against the integrities of the lockfile, or, for a published version `bell bisect`, `bell diff`, or `bell docs` builds from the registry instead of through your project, against those the registry lists. With [`--compiler`](/docs/building#with-a-compiler-from-a-folder), `bell build` and `bell run` use the driver and compiler you supply, without a registry integrity check. These programs read whatever a package holds, and the publisher of Rattle calls the release an early preview that nobody audited, to be used only on code you trust. A source written to exploit a fault in them can make them do what its author wants.

What such a source could reach depends on [where the compiler runs](/docs/building#where-the-compiler-runs):

- **Directly on x86-64 Linux**, and on a Mac that [builds natively](/docs/building#build-natively-on-a-mac), the programs run with the rights of your user, and nothing holds them back. They could read, change, and delete every file your user can, the token of `bell login` among them, and use the network. `bell` does not hand them the variables of your shell, which is no barrier either: with the rights of your user, they can read those of the `bell` that started them.
- **In Docker**, they run in a container without a network, which sees the toolchain, read-only, and the [work folder of the command](/docs/building#where-it-keeps-its-files), and nothing else of your machine. They could still change what the command leaves in that folder: the program `bell build` built, what its next build of the project takes over, and the answer `bell check` gives.

For a program of the project, [bell run](/docs/running) builds as `bell build` does and then starts the program, which holds the code of its packages. Directly on x86-64 Linux, and natively on a Mac, that program runs with the rights of your user. In Docker it can change the folder of the project and use the network, and it reaches nothing else of your files. Everywhere it gets the variables of your shell, without those of `bell`.

[bell test](/docs/testing) builds the project too and then runs its tests, which call the code of its packages. The tests of a package you depend on never run, but its code does, wherever a test of yours reaches it. Directly on x86-64 Linux, a test runs with the rights of your user. `bell` hands it no variable of your shell but `PATH`, which is no barrier, as for the compiler above. In Docker, a test runs in the container of the compiler, without a network, and reaches nothing of your machine but the [work folder of the command](/docs/building#where-it-keeps-its-files).

`bell run <name>` can also start a [program of a direct dependency](/docs/running#a-program-of-a-dependency), which `bell` builds from the installed source. That is code of the package itself, and it can reach what a program of the project can. `bell` asks no question before it, unlike `bell x`, since the project names the package itself. The source was checked when `bell install` fetched it, [against the integrity in `rattlebell.lock`](#the-integrity-of-a-tarball), and is not checked again; a [path dependency](#what-rattlebell-does-not-check) has no integrity. In a project you cloned, [run `bell install` first](#the-project-folder). The program built from it is not the file the platform proved. That it gets no variable of `bell` is [no barrier](/docs/running#variables-of-the-program) to code that looks for your token.

So for a package you do not trust:

- Read what the platform says of it before you build it: it proves published versions on machines of its own; see [What the platform checks](/docs/platform-checks#what-the-platform-checks) for which and when.
- Build, test, and prove it in Docker or on a machine you can throw away, with nothing on it you would miss. On x86-64 Linux with Python 3.11 or later, `bell` never chooses Docker by itself: run `bell` itself in a container you start, or in a virtual machine. On a Mac, leave out `--target`.
- Take the answer of `bell check` as what the proof says of honest sources, not as a judgment on a package written to deceive.

### Reading the contracts of a version

[bell diff](/docs/comparing-contracts) and [bell docs](/docs/documenting) read the contracts of a published version, also of a package no project of yours installed. Where the registry holds no document of them, both commands hand the source of the version, and of the packages below it, to the compiler as well, though never to the prover. The archives are checked against the integrities the registry lists, and the compiler reaches what the section above says.

Both take a yanked version, and one younger than the minimum release age, and ask no question. They install nothing and start no program of the package, and they are there for the look at a version before you take it: what it offers, which contracts the fresh one weakens, or what a yanked one promised that you still use. They build no version the platform has not accepted, unless the project locks it: `bell docs` then builds what is installed.

## Running a published program

It protects against a program that is not the one the platform proved, and against running code of others without knowing it.

[bell x](/docs/published-programs) starts a program of a published package: on x86-64 Linux with the rights of your user, and on a Mac, on Linux on another processor, and on Windows on x86-64 [in Docker](/docs/published-programs#in-docker), where it can change the folder you call it in and use the network, and reaches nothing else of your files. The registry makes the file itself, in the proof of the version, so nobody can upload one. `bell` stops a download that grows past the listed size, compares its SHA-256 with the one the registry lists before the file can be executed, and compares it again before each start; a file that differs fails with `integrity-mismatch`.

`bell x` takes only versions `bell install` would take, with the minimum release age of 72 hours and its exception for [the fix of an advisory](#advisories) unless the call holds `--allow-young`, and asks before it downloads the program of a version for the first time. A yes counts for the program files the registry listed for the version at that moment, by their SHA-256, so `bell x` asks again [when the files of the version change](/docs/published-programs#when-the-files-of-a-version-change), and `bell update -g` asks before it moves a kept command to another file of its version. A yes to a run in Docker is none to a run outside of it. Without a person at a terminal it stops, unless the call holds `--yes`.

[bell add -g](/docs/published-programs#keep-a-program-as-a-command) takes the same versions, asks the same question, and compares the SHA-256 before it links a program as a command. After that the command runs without `bell`: no start asks a question or compares the file again, so whatever can write to your files can change what it runs. The program also gets every variable of your shell, `RATTLEBELL_TOKEN` and `RATTLEBELL_READ_TOKEN` included. A kept version stays when its owner yanks it, until `bell update -g` moves it. No command of others is replaced: a name that is taken fails with `command-taken`.

The proof says that the program has no undefined behaviour. It does not say that the program does what you want: a proved program can still crash, delete your files, or send them away. On a Mac with Apple silicon, `bell add -g` and `bell x --target aarch64-darwin` build the program from its source with the rights of your user, and such a program is tested, not proved. See [What "proved" says](/docs/published-programs#what-proved-says).

## The files of a package

It protects against a binary or a script hidden in a package, and against an archive that writes outside its folder.

A package carries only the files an allowlist of names takes: `.rt`, `.rs`, `.antt`, and `.md` files, license and notice files, `rattlebell.json`, `antt-project.json`, and `BUILD.bazel`. It holds regular files and folders only: a symlink or a hard link is refused. A path that is absolute, or holds `..`, a backslash, or a colon, is refused too. So are two paths that differ only in case or in Unicode form, where a final sigma `ς` counts as any other sigma. So is a path with an equals sign: the compiler takes a file as `NAME=PATH`, names it by its path in the package, and cannot tell which `=` ends the name. A package is at most 50 MB compressed, at most 250 MB unpacked, and holds at most 20,000 files and folders together, no path of more than 64 names, and a `rattlebell.json` of at most 256 kB. So a small download cannot fill the disk or the memory of the machine that unpacks it.

`bell pack` and `bell publish` pack only the files the allowlist takes, the registry checks every rule again at the publish, and `bell` checks them once more before it unpacks a tarball. A package that breaks them fails with `archive-entry-refused` or `archive-too-large`.

The allowlist goes by the name of a file: it does not read the content, so it does not tell a binary from a source by its bytes. See [Publishing](/docs/publishing#what-a-package-carries).

## Version numbers

It protects against a version that changes under the same number.

A published version is never replaced: the registry has no way to swap the tarball of a version. Its number stays taken for good, also after an unpublish, and a second publish of it fails with `version-exists`.

A version can be unpublished within 72 hours of its publish, and only while no published version of its own owner depends on it: each publish records, for each of its dependencies that its own owner published, the newest published version that is not yanked and satisfied the range, and that version then fails to unpublish with `unpublish-has-dependents`. Past the window, the unpublish fails with `unpublish-window-closed`, and the version is immutable. See [Unpublishing](/docs/unpublishing).

## Yanking

It protects against new installs taking a version that turned out broken or vulnerable.

The owner of a package yanks such a version with `bell yank` and a message, such as which version to take instead. A new resolution then takes no yanked version, and an exact version that names one fails with `version-yanked` unless the lockfile holds it.

A yank removes no tarball and changes no lockfile. A project that already locked the version keeps installing it, and `bell install`, `bell add`, and `bell remove` report it there with the message of its yank; moving off it is up to the project. [bell audit](/docs/installing#bell-audit) lists every such version of the lockfile and fails a job of CI on one. See [Unpublishing](/docs/unpublishing#yanking).

## Advisories

They protect against a known weakness that the users of a package never hear of.

The owner of a package files an advisory with `bell advisory file`. It says which versions have the weakness, how bad it is, and which version fixes it. Everyone can read it with `bell advisory ls` and `bell advisory info`, and it can be withdrawn but never deleted.

An install of a project warns of each locked version an advisory reaches, and refuses none. [bell audit](/docs/installing#bell-audit) lists every such version of the lockfile and fails a job of CI on one, and [bell audit --fix](/docs/installing#bell-audit---fix) moves off them within the ranges of the project. To keep new installs off the affected versions, the owner yanks them too.

The version that closes an advisory skips the [minimum release age](#the-minimum-release-age), so users get a security fix at once instead of staying for 72 hours on a version whose weakness everyone can read about. [Dependencies](/docs/dependencies#the-fix-of-a-security-advisory) says which version that is.

This has a cost. Somebody who took over an account can publish a malicious version, file an advisory that names it as the fix, and have it installed at once. Then only the [platform check](#platform-checks) stands before the install, and it says that the contracts of the version hold, not that the version means well. The owner of a package files its advisories, and the operator of the registry can too; an advisory does not tell which of them filed it.

So no version enters a project or runs as a program in silence because it skipped the age. The command that takes it names it, with its age and with the id and the severity of the advisory it closes, on the screen, in CI, and in `youngFixes` with [`--json`](/docs/json-output#fixes-that-skip-the-minimum-release-age). [bell bisect](/docs/finding-a-broken-update) alone does not: it tries such versions too, leaves the project as it is, and shows them without a word on their age. `bell` has no option that turns the exception off. To decide on each new version yourself, commit `rattlebell.lock`, install with `--frozen-lockfile`, which moves nothing, and read the output of `bell update` or `bell audit --fix` before you commit what it changed.

See [Security advisories](/docs/advisories), also for how to report a weakness that is not public yet.

## Who owns a name

It protects against someone else publishing under your name, and against whoever registers the login of a renamed or deleted GitHub organization taking over its scope.

Only an account that owns the scope of a package publishes or unpublishes it; any other fails with `scope-not-owned` or `name-taken`. Which account owns which scope is explained in [Package names](/docs/package-names#who-owns-a-name).

## Private packages

It protects against a public package that takes the place of a private one, and against private code that leaks from your machine.

- **No public stand-in.** For a scoped name whose scope you read, `bell` asks the private side of the registry first. Only when that side answers that it has no such package does `bell` ask for a public one, and it takes only one that the same scope owns. When the private side does not answer, the install fails and never falls back to a public package. With [a login the registry refuses](/docs/logging-in#tokens-that-read-private-packages), `bell` says so and reads public packages alone; there too, only an owner of the scope could have published under the name. A flat name is always public.
- **What leaves the machine.** Once `bell` knows that a package is private, it reads the package through the routes for members alone, and sends the name in no public search. What changes the package, such as `bell publish` or `bell yank`, goes to the registry with your token. The token goes to the registry alone. No lockfile, error, or `--json` result holds it.
- **Signed downloads.** The registry gives `bell` a signed address for each private download, which ends soon. Until then, whoever holds the address can load the file, so `bell` shows and stores it nowhere. The download carries no token, that of a tarball follows no redirect, and `bell` checks [the integrity](#the-integrity-of-a-tarball) as for a public package.
- **A closed store.** `bell` closes [the store](/docs/installing#the-store) to the other users of the machine once it holds private content. A program that runs with the rights of your user can still read it.

**When a read token leaks**, whoever holds it can read every version of every private package of its scope, until the token expires or is revoked. It publishes nothing, changes nothing, and reads no other scope. An owner of the scope revokes it on the website and creates a new one. What was downloaded before stays with whoever has it, so treat a secret in those sources as leaked too.

A restored cache or an image can hand private packages on without any token; see [CI](/docs/ci#private-packages) and [In a Docker build](/docs/installing#in-a-docker-build). Who may read a private package is explained in [Publishing](/docs/publishing#who-may-do-what).

## Tokens

They protect against a token that works forever, and a token of CI that can do everything.

- `bell login` gets a token through the browser: you approve its code on the page `/device` within 15 minutes. The token lives 30 days. `bell` stores it in `credentials.json` in `RATTLEBELL_HOME`, a file only your user can read.
- A CI token, created on the page `/account`, lives from 1 to 365 days, as you choose, and may only publish: it cannot unpublish, and cannot read the account or a private package.
- A read token, created by an owner of a scope, lives from 1 to 365 days and only reads the [private packages](#private-packages) of that scope.
- The token of a trusted publisher is issued for one job of GitHub Actions in exchange for its OIDC token, publishes one package, and lives 15 minutes. No secret of the repository holds it, so nothing that lasts is stored. Until they expire, it and the OIDC token of the job still publish the package: keep both out of logs, and run no code you do not trust in a job that has `id-token: write`.
- The registry keeps only the SHA-256 of a token, never the token itself.
- The page `/account` revokes any token of the account, and `bell logout` revokes the stored token at the registry before it deletes it.

See [Logging in](/docs/logging-in) and [CI](/docs/ci).

## Platform checks

They protect against building with a package whose proofs do not hold.

The platform proves published versions itself, [each right after its publish](/docs/platform-checks#what-the-platform-checks), and accepts a version, refuses it, or answers that it cannot check it, which is `uncheckable` and no fault found in it. `bell install` takes only versions the platform accepted, with the pinned Rattle where the project [pins one](/docs/installing#the-rattle-that-counts), and fails with `version-not-accepted` when a range holds none, also while the check of a version has no answer yet. It puts together only versions the platform accepted with each other, since a proof holds for the versions of the dependencies it was proved with. Only your project decides to build with a package the platform has not accepted, by naming it in `unsafeDependencies`, which alone takes an `uncheckable` version and never takes one the platform refused. A refused version needs an entry of its own in `failedProofDependencies`, which `bell add` writes only after it showed what failed and a person typed the name of the package. Each install names the packages of both lists with their state. See [Platform checks](/docs/platform-checks).

## No silent step offline

It protects against somebody who blocks your network to hide that a version was refused or yanked.

An install asks the registry about every locked package, and one it cannot ask about ends it, unless your project waives the check of that package. `bell` saves each answer, but never goes back to an older one by itself: only `--offline`, or `RATTLEBELL_OFFLINE`, takes what the store remembers. Such a run says how old its oldest answer is, and a version the store knows as refused stays refused. What the registry learned since, it cannot see. See [Offline](/docs/offline).

## What rattlebell does not check

- **The declared proof of a package.** The platform proves a package itself, and takes no claim of the `proof` of `rattlebell.json`, which its publisher declares, as proved. The registry verifies none of it, and the website shows it as declared. A declared axiom or unproved module makes the package `uncheckable`. See [Manifest](/docs/manifest#proof).
- **Look-alike names.** A new name is not compared with the names it could be mistaken for: `file_path` and `filepath` are two packages of maybe two owners. See the [roadmap](/roadmap) and [Package names](/docs/package-names#collisions).
- **The code of a package.** Nobody and no program reviews it, and no scan looks for malware. [bell capabilities](/docs/capabilities) lists which packages may do IO or hold foreign code, but [not what they do with it](/docs/capabilities#what-this-does-not-catch). A publish checks the files against the rules above, the manifest, the dependencies, and the owner of the name.
- **The origin of a package.** A version carries no signature and is not tied to a commit of its repository; `repository` is the URL its publisher wrote.
- **Path dependencies.** A path dependency comes from its folder as it is, with no registry, no file rules, and no integrity.

The minimum release age gives others time to find a malicious version; it finds none itself.
