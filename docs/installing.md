# Installing

This page explains what `bell install` and `bell update` do, how `bell outdated` shows what an update would move, how `bell audit` finds the locked packages known to be bad, where packages are stored, how `bell store prune` frees the space of the ones no project needs, and how `bell ls` shows them.

## bell install

```sh
bell install
```

`bell install` resolves the dependencies of [rattlebell.json](/docs/manifest), writes [rattlebell.lock](/docs/lockfile), and links each package into the project. It takes `--frozen-lockfile` or `--no-frozen-lockfile`; left out, the lockfile is frozen when the environment sets `CI`.

It takes no name of a package: [bell add](/docs/dependencies) adds one to the project, and `bell install -g <name>` keeps the programs of one [as commands of your user](/docs/published-programs#keep-a-program-as-a-command).

When the lockfile holds a version that its owner [yanked](/docs/unpublishing#yanking), `bell install` still installs it and reports the package with the message of its yank, in the text and as `yanks` in the `--json` result. A locked version the platform does not accept, or its registry does not list, is different: a frozen install fails on it with `version-not-accepted`, and an install that is not frozen moves off it. The same holds for one the platform accepted only [together with other versions](/docs/platform-checks#versions-accepted-together) than the locked ones. See [Platform checks](/docs/platform-checks#what-an-install-takes).

An install asks the registry about each package, also when the store holds them all, since a yank or a refusal can come at any time. To install without a network, run [bell fetch](/docs/offline) while you have one, then `bell install --offline`.

### The toolchain in the lockfile

For a project that pins a compiler with the key [rattle](/docs/manifest#rattle), `bell install`, `bell add`, `bell update`, and `bell remove` write the toolchain of the pin into `rattlebell.lock`. They keep the entry the lockfile holds while the pin names its release, and take it from the list of the registry otherwise. A pin the registry does not list ends the command with `toolchain-not-found`, and nothing is written. None of these commands downloads the toolchain itself; [bell toolchain install](/docs/toolchains) does. A project without a pin has no such entry.

Where the lockfile also holds a [toolchain for a Mac](/docs/lockfile#mactoolchain), these commands keep that in step with the pin.

A frozen install writes no entry, so it fails with `lockfile-frozen` when the lockfile holds none for the pin. Run `bell install --no-frozen-lockfile` and commit `rattlebell.lock`.

### Moving a project of bell before 0.9.0

`bell` before version 0.9.0 pinned a commit in `rattlebell.json` and wrote a lockfile of another format. Every command that reads them names either one as an error. On a terminal, `bell install` asks whether to move the project over, and Enter is a yes; any other answer than yes changes nothing and ends with `confirmation-required`. In CI, in a script, and with `--json` nobody can answer, so there the option says it:

```sh
bell install --no-frozen-lockfile
```

Either way, the install replaces the commit with the newest release of the Rattle compiler the registry lists, resolves every dependency anew when the lockfile has the old format, writes both files, and says what it replaced. Without a yes and without the option it ends with the error, also where the lockfile is not frozen. When the registry lists no toolchain, the command ends with `toolchain-not-found` and changes nothing. With `--json`, the result names both changes as `move`.

### The Rattle that counts

The platform checks a version with one release of the Rattle compiler or with several, and each check gives an answer of its own. For a project that pins a compiler with the key [rattle](/docs/manifest#rattle), the answer of that compiler counts, and the answer of the newest release where that compiler gave none. For a project without a pin, the answer of the newest release counts.

So a version the platform accepted only with another compiler than the pinned one is passed over, and the install takes the newest version of the range that is proved with the pinned one. Every place that names the version says why, as `1.3.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3)`. When no version of the range is left, the install fails with `version-not-accepted`, which gives the same reason and names the command that takes the package anyway, `bell add <name> --unsafe`; see [Unsafe dependencies](/docs/platform-checks#unsafe-dependencies). For a version the platform refused, see [A version whose proof failed](/docs/platform-checks#a-version-whose-proof-failed).

A change of the pin can hold back a version the lockfile holds. The next install that is not frozen moves it, while a frozen one, as in CI, fails. Run `bell install --no-frozen-lockfile` after you change the pin, and commit `rattlebell.lock` with it.

## bell update

```sh
bell update [<name>...]
```

`bell update` moves the named packages, or every package when you name none, to the newest version their ranges admit, writes [rattlebell.lock](/docs/lockfile), and links the project. It stays inside the ranges of `rattlebell.json`, its [overrides](/docs/dependencies) included, and never edits that file, and it skips yanked versions, versions younger than the minimum release age, and versions the platform has not accepted for [the Rattle that counts](#the-rattle-that-counts) unless the project lists the package in `unsafeDependencies`, as an install does; see [Platform checks](/docs/platform-checks#what-an-install-takes). It skips a version the platform refused for a package of `unsafeDependencies` too, and a package of `failedProofDependencies` stays at its one version. It takes the newest graph whose versions the platform accepted together, so a package can stay below its newest version; see [Why an install takes an older version](/docs/platform-checks#why-an-install-takes-an-older-version). To move past a range, change it with `bell add <name>@<range>`.

The dependencies a newer version needs move with it. Where the locked range of another package is in the way, that package can move too, to a newer or an older version. The command lists every package that moved, with the version it left and the one it took, and says so when nothing moved. It also names a package it was asked to update that did not move, when a newer version of it was held back only because the platform did not accept it together with the rest of the graph. A package locked at a yanked version moves to the newest version that is not yanked, an older one too, and stays where its ranges admit no other; each package that stays locked at a yanked version is reported as `bell install` reports it.

Before it writes the lockfile, `bell update` also reads what the changed packages may do to your machine, where the toolchain is on it, and warns when one gained a capability, such as IO. It refuses nothing. See [Capabilities](/docs/capabilities#the-warning-of-bell-add-and-bell-update).

## bell outdated

```sh
bell outdated [<name>...]
```

`bell outdated` lists each package [rattlebell.lock](/docs/lockfile) locks from the registry whose locked version is not the newest, with three versions: Locked, the version the lockfile holds; Update, the version `bell update` with the same names would lock, or `removed` when the update would drop the package; and Newest, the newest version the registry holds that is published and not yanked. A Locked version above Newest is yanked or unpublished, and Update shows where `bell update` moves it.

On a terminal it lists the direct dependencies, the ones `rattlebell.json` declares, and counts the indirect ones in a line below:

```text
  Package   Dependency   Locked   Update   Newest
  json      direct       1.0.0    1.2.0    2.0.0

  5 indirect packages are outdated too, --verbose lists them

  Next   bell update
```

`--verbose` lists the indirect ones as well, below the direct ones. The [plain form](/docs/commands#output) lists them always, and so does the [`--json` result](/docs/json-output#the-outdated-packages), so a script misses none.

When the newest version is one an install would not take yet, the Newest column says why: it is younger than the minimum release age, as `(proved, but younger than the minimum release age until 2026-12-28T09:57:00.922Z, in 42 hours)`, or it falls outside an [override](/docs/dependencies) of `rattlebell.json`, with that range, or the platform has not accepted it, with its state, such as `(its check at the platform still runs)`, or accepted it only with [another compiler](#the-rattle-that-counts), with both. It is marked too when the platform did not accept it [together with the rest of the graph](/docs/platform-checks#versions-accepted-together), such as `(the platform accepted http 1.0.0 only with json 1.0.0)`, or when its registry does not list with which dependencies it was accepted. A newest version outside the plain range of a dependency gets no mark; the gap between Update and Newest already shows it.

Below the list it names each package whose locked version is [deprecated](/docs/deprecating), also an indirect one and one that is on its newest version.

Names narrow the list as they narrow `bell update`: without a name every package locked from the registry is asked about, and a name the lockfile does not lock from the registry fails. An outdated package you name is always listed, also an indirect one on a terminal. The command changes nothing, neither `rattlebell.lock` nor a package nor a link, so it runs the same in CI. It exits with 0 whatever it lists; a CI step that should fail on an outdated package reads its `--json` result instead.

## bell audit

```sh
bell audit
```

`bell audit` answers whether anything in [rattlebell.lock](/docs/lockfile) is known to be bad. It asks the registry about each locked package and lists what it finds, in a group for each kind:

- **Yanked**: the owner [yanked](/docs/unpublishing#yanking) the locked version, with the message of the yank.
- **Unpublished**: the owner [unpublished](/docs/unpublishing) it.
- **Not listed by the registry**: the registry does not list the version for its package.
- **Not accepted by the platform**: the [platform checks](/docs/platform-checks) hold the version back, and no entry of `rattlebell.json` lifts that. This covers every reason, not only a refused proof: a check that still runs, was never made, came to no decision, or is not possible, a proof with [another compiler](#the-rattle-that-counts), and a version accepted only [together with other versions](/docs/platform-checks#versions-accepted-together).
- **Waived by the project**: an entry of `unsafeDependencies` or `failedProofDependencies` stands for the package, with its state. When the platform accepts the version by now, the entry is no longer needed.

A version can stand in two groups, such as one that is yanked and waived. Each finding names the shortest path of dependencies that brings the package in, and the command that fixes it, or two in the order to run them; [bell why](/docs/dependencies#why-a-package-is-in-the-graph) shows every path. A package whose document did not load is listed as one the audit could not check. When no document loads, the command fails with the error of the first.

```text
✗ Yanked: 1 package
  json 1.2.0: Loses data on a full disk
  Path: app → http 1.0.0 → json 1.2.0
  Fix: bell update json
  An update keeps a yanked version when no other one fits what holds it. Then change that: its
  entry in overrides of rattlebell.json, the range in the manifest of a path dependency, or, with
  bell add, the range of the first package of its path
```

A `bell update` that keeps a yanked version still exits with 0, so run `bell audit` again to see whether the version moved. The form of `bell add` that changes a range is `bell add <name>@<range>`.

The command needs only `rattlebell.json` and `rattlebell.lock`, resolves nothing, and changes nothing, so it also answers for a lockfile that a frozen install refuses. Its exit status tells a script what it found:

| Status | Meaning                                                                                               |
| ------ | ----------------------------------------------------------------------------------------------------- |
| `0`    | Every locked package was checked, and nothing was found.                                              |
| `1`    | Nothing of status 2 was found, but a package could not be checked. Or the command failed.             |
| `2`    | A locked version is yanked, unpublished, not listed by its registry, or not accepted by the platform. |
| `3`    | Only packages the project waives itself were found.                                                   |

See [CI](/docs/ci#auditing-the-locked-packages) for a step of a workflow, and [JSON output](/docs/json-output#what-an-audit-finds) for the result with `--json`.

## The store

Fetched packages live in a global store under `RATTLEBELL_HOME`, by default `~/.rattlebell`. The store holds one read-only folder per package name, version, and tarball integrity, `<RATTLEBELL_HOME>/store/<name>/<version>+<sha256>/`, with `<sha256>` the SHA-256 of the tarball in hex, so a package is fetched once for every project on the machine. A lockfile reaches only the folder of the integrity it pins: a version the store holds from a tarball with another integrity, such as one of another registry, is never taken for it. Each package is linked from the store into `.rattlebell/crates/` of the project.

The store also keeps what the registry last said about each package, in `<RATTLEBELL_HOME>/store/.registry/`. Only a run with [--offline](/docs/offline) reads it. Beside a package version it keeps [what the compiler read of its capabilities](/docs/capabilities#what-bell-keeps), which goes when the version is removed.

`bell install`, `bell add`, `bell remove`, and `bell update` also record the project in the store, so the store knows which projects link to it. So does each command whose [work folder](/docs/building#where-it-keeps-its-files) stands in the store as well, such as `bell build`. So does `bell check`, which only keeps [its answers](/docs/testing#read-the-output) there.

```sh
bell store prune [--dry-run]
```

`bell store prune` reads the links of each recorded project and removes every package of the store that no recorded project links to. It forgets a project whose folder is gone: it removes its record and its work folders, which the bytes it names as freed do not count. With `--dry-run` it lists what it would remove and forget, with the bytes it would free, and changes nothing. A removed package comes back with the next `bell install` of a project that needs it. While it works, it says what it does now: reading the store, then removing with a count such as `Removing packages 3/12`, or with `--dry-run` measuring, as `Measuring packages 3/12`.

Mind these limits before you prune:

- Run `bell install` once in each project with this version of `bell`, and again after you move or copy a project. A project that was never recorded, or was moved since, loses its packages to the prune, and its links point at nothing until its next `bell install`.
- Do not prune while an install runs. A package that install fetched can be removed before it links to it; the next `bell install` there fetches it again.
- A project on a volume that is not mounted during the prune counts as gone: the prune forgets it and removes its packages. Its next `bell install` fetches them again and records it.

## What an install reports

While it works, `bell install` says what it does now: resolving the dependencies, checking the locked versions for a yank and against the platform checks, downloading with a count such as `Downloading 3/12`, and linking the packages. It ends with a summary:

```text
  ✓ 12 packages   2 downloaded · 9 cached · 1 local
  ✓ Lockfile      written

  ▲ Yanked, but still locked: 1 package
    foo 1.2.3: Loses data on a full disk
    A locked version stays installed, but a new resolution does not take it

  Next   bell build
```

- The first line counts the packages of the lockfile by where each came from: downloaded from the registry in this run, cached in the store, or linked from a local path. `--verbose` names each downloaded package with its version.
- The line of the lockfile says whether `rattlebell.lock` was written or is unchanged.
- With `--verbose`, and wherever a [plain form](/docs/commands#output) is printed, one more line counts the links in `.rattlebell/crates/`: added, replaced because another entry stood in their place, already in place, and removed because the lockfile no longer holds their package.

Below them stands a `▲` block for each kind of thing that needs you, with a line for each package:

- **Yanked, but still locked**: the package stays locked at a yanked version, with the message of the yank. A second block names the packages of `unsafeDependencies` and `failedProofDependencies` whose yank and platform state could not be checked. [Yanking](/docs/unpublishing#yanking) describes both.
- **Deprecated**: the owner advises against the locked version, with the message and, where there is one, the package to use instead. The version installs as before; see [Deprecating](/docs/deprecating).
- **The project waives the platform check**: each package of `unsafeDependencies` and `failedProofDependencies` with its list and its state in the [platform checks](/docs/platform-checks), as `foo 1.2.3 (in unsafeDependencies): its check at the platform still runs` or `baz 0.1.0 (in failedProofDependencies): the platform refused its proof`, or, for one accepted only with [another compiler](#the-rattle-that-counts), `foo 1.2.3 (in unsafeDependencies): proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3`. One the platform accepts, but not with the locked graph, reads `foo 1.2.3 (in unsafeDependencies): the platform accepted foo 1.2.3 only with json 1.0.0`, and one whose registry does not list with which dependencies it was accepted says so in the same place.
- **No longer in need of a waiver**: the platform accepts the package now, so you can take its entry out of the list.
- **Passed over versions**: each package whose locked version the install added or changed, with the newer versions of its range that it did not take and the reason, as `took foo 1.2.0, passed over 1.3.0 (its check at the platform still runs), 1.2.5 (yanked), 1.2.4 (proved, but younger than the minimum release age until <time>, in 2 days)`. A version held back because the platform has not accepted it together with another package is listed too, as `(the platform accepted http 1.0.0 only with json 1.0.0)`. A version that only the lockfile or a conflict of ranges kept out is not listed.
- **Younger than the minimum release age**: a newer proved version was left out for its age alone, and the block says how to take it now; see [Minimum release age](/docs/dependencies#minimum-release-age).

A count of zero is left out. `bell add` and `bell remove` end with the same summary, and their `--json` result holds the result of their install, its `yanks`, `deprecated`, `platform`, and `passedOver` included, as `install`; see [JSON output](/docs/json-output#versions-held-back). `bell add` and `bell update` also name each package that [gained a capability](/docs/capabilities#the-warning-of-bell-add-and-bell-update), and each one they could not read. See [Commands](/docs/commands#output) for how a terminal shows what a command does now.

## Nothing runs

Installing executes nothing. Rattle has no build scripts, so a package can carry no code that runs when it is installed. The [scripts](/docs/running#scripts) of your own `rattlebell.json` do not run either: only `bell run <name>` starts one. `bell add` and `bell update` can start the compiler of the pinned toolchain, which reads the sources of the changed packages and runs none of their code; see [Security](/docs/security#nothing-runs-on-install).

## bell ls

```sh
bell ls
```

`bell ls` lists the dependencies of the project, each with the range or path it requests and the version it is locked to, or `not installed` when the lockfile holds no entry for it.
