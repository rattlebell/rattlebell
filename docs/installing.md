# Installing

This page explains what `bell install` and `bell update` do, how `bell outdated` shows what an update would move, how `bell audit` finds the locked packages known to be bad and moves off those a security advisory reaches, how you install private packages, where packages are stored, how `bell store prune` frees the space of the ones no project needs, and how `bell ls` shows them.

## bell install

```sh
bell install
```

`bell install` resolves the dependencies of [rattlebell.json](/docs/manifest), writes [rattlebell.lock](/docs/lockfile), and links each package into the project. It takes `--frozen-lockfile` or `--no-frozen-lockfile`; left out, the lockfile is frozen when the environment sets `CI`.

It takes no name of a package: [bell add](/docs/dependencies) adds one to the project, and `bell install -g <name>` keeps the programs of one [as commands of your user](/docs/published-programs#keep-a-program-as-a-command).

When the lockfile holds a version that its owner [yanked](/docs/unpublishing#yanking), `bell install` still installs it and reports the package with the message of its yank, in the text and as `yanks` in the `--json` result. A locked version the platform does not accept, or its registry does not list, is different: a frozen install fails on it with `version-not-accepted`, and an install that is not frozen moves off it. The same holds for one the platform accepted only [together with other versions](/docs/platform-checks#versions-accepted-together) than the locked ones. See [Platform checks](/docs/platform-checks#what-an-install-takes).

`bell install` checks each registry package for yanks and refusals even when the store already holds it. It links a [path dependency](/docs/dependencies#path-dependencies) to its folder on disk. To install without a network, run [bell fetch](/docs/offline) while you have one, then `bell install --offline`.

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

### Private packages

A [private package](/docs/publishing#private-packages) installs like any other once you may read it. Have an owner of the scope add you as a reader, then log in:

```sh
bell login
bell add @acme/billing
```

`bell update`, `bell audit`, `bell docs`, `bell x`, and the other commands that read packages find it the same way. A machine without a person takes a read token in `RATTLEBELL_READ_TOKEN` instead; [CI](/docs/ci#private-packages) shows a job. [Logging in](/docs/logging-in#tokens-that-read-private-packages) says which token counts when there are several.

If you may not read the package, the command fails with `not-found`, as for a name that does not exist. Check the name first, then the account of [bell whoami](/docs/logging-in#bell-whoami) or the scope of the read token.

#### In a Docker build

Hand the read token to the build as a secret, and install and run as one user:

```dockerfile
# syntax=docker/dockerfile:1
FROM node:24
RUN npm install --global rattlebell
WORKDIR /app
RUN chown node:node /app
USER node
COPY --chown=node:node . .
RUN --mount=type=secret,id=rattlebell_read_token,env=RATTLEBELL_READ_TOKEN \
    bell install --frozen-lockfile
```

```sh
docker build --secret id=rattlebell_read_token,env=RATTLEBELL_READ_TOKEN .
```

- **Never pass the token through `ARG` or `ENV`.** Both can leave it in the image or its history. A secret is there for the one `RUN` alone.
- **Install as the user that runs the image.** The install closes [the store](#the-store) to other users, so a package that `root` installed is out of reach for `node`.
- **The image holds the private packages.** Whoever can pull it can read them.

## bell update

```sh
bell update [--latest] [--no-weaker-contracts] [--dry-run] [--check] [<name>...]
```

`bell update` moves the named packages, or every package when you name none, to the newest version their ranges admit, writes [rattlebell.lock](/docs/lockfile), and links the project. Without `--latest` it stays inside the ranges of `rattlebell.json`, its [overrides](/docs/dependencies) included, and never edits that file, and it skips yanked versions, versions younger than the [minimum release age](/docs/dependencies#minimum-release-age), and versions the platform has not accepted for [the Rattle that counts](#the-rattle-that-counts) unless the project lists the package in `unsafeDependencies`, as an install does; see [Platform checks](/docs/platform-checks#what-an-install-takes). It skips a version the platform refused for a package of `unsafeDependencies` too, and a package of `failedProofDependencies` stays at its one version. It takes the newest graph whose versions the platform accepted together, so a package can stay below its newest version; see [Why an install takes an older version](/docs/platform-checks#why-an-install-takes-an-older-version). Where a newer version promises less than the locked one, the update [warns](#contracts-that-got-weaker). When `bell check` refuses the project after an update, [bell bisect](/docs/finding-a-broken-update) finds the package that broke it.

The dependencies a newer version needs move with it. Where the locked range of another package is in the way, that package can move too, to a newer or an older version. The command lists every package that moved, with the version it left and the one it took, and says so when nothing moved. It also names a package it was asked to update that did not move, when a newer version of it was held back only because the platform did not accept it together with the rest of the graph. A package locked at a yanked version moves to the newest version that is not yanked, an older one too, and stays where its ranges admit no other; each package that stays locked at a yanked version is reported as `bell install` reports it.

`bell update` takes the newest versions, whether an advisory reaches them or not, and warns of those one reaches. Where the newest version that is old enough is one an advisory reaches, it takes [the fix of that advisory](/docs/dependencies#the-fix-of-a-security-advisory), however young it is, and names it. [bell audit --fix](#bell-audit---fix) moves only what it has to, to versions no advisory reaches.

Before it writes the lockfile, `bell update` also reads what the changed packages may do to your machine, where the toolchain is on it, and warns when one gained a capability, such as IO. It refuses nothing. See [Capabilities](/docs/capabilities#the-warning-of-a-gained-capability).

### Contracts that got weaker

Your own proof rests on the contracts of the functions you call. So `bell update` compares the contracts of each registry package it moves, an indirect one too, between the version it left and the one it took. It lists every change that can take something from a caller:

```text
  ▲ Promises less, or asks for more: 1 change in 1 package
    json 1.0.0 → 1.1.0: json::parse: clause ensures gone
      was: result.depth ≤ 64

  ▲ Unknown: 1 change in 1 package
    @acme/http 2.0.0 → 2.1.0: acme__http::read: clause requires changed
      was: length ≤ 4096
      now: length ≤ 8192
    The texts differ, and nothing proves that a caller, or whoever implements a trait, keeps what
    it had

  This compares texts and proves nothing: whether a new clause implies the old one stays unknown
  Not compared: constants, statics, type aliases, traits, macros, what another crate declares, and
  the definitions a clause names
```

The groups and their words are the first three of [bell diff](/docs/comparing-contracts#read-the-output), what breaks callers first. An unknown change is not a safe one: read both texts. A terminal shows up to five changes of a package in each group and names the call of `bell diff` for the rest; `--verbose` lists them all.

The warning refuses nothing. The update writes its files and exits with 0 as before. One line names the weakened packages before the files are written.

`bell update` asks the registry for the [contracts](/docs/contracts-document) of both versions and builds none itself, since a build can take long and download a toolchain. Where the registry has no contracts of a version, or does not answer, the package stands in a block of its own with the reason and what to run, mostly the call of `bell diff` that builds them. Nobody knows then whether its contracts got weaker. A package that is new to the project, one that left it, and one from a path are not compared.

The comparison reads texts and proves nothing; [What it cannot tell](/docs/comparing-contracts#what-it-cannot-tell) lists its limits. An update without a warning can still break your proof, so run [bell check](/docs/checking) after it.

### Take no weaker contract

```sh
bell update --no-weaker-contracts
```

With this option, each package goes to the newest version that weakens no contract of the locked one. The ranges, the minimum release age, the yanks and the platform checks count as in any update.

A version is left out when a change in it breaks callers, promises less, asks for more, or is unknown. It is left out too when nobody could compare it, such as where the registry has no contracts of it. Where the locked version itself has none, the package stays where it is.

Each version is compared with the one in `rattlebell.lock`, not with the one right before it. Say `1.1.0` drops a promise and `1.2.0` brings it back. Then the update goes from `1.0.0` to `1.2.0`, since your proof loses nothing by that. It does not stop at the first version that weakens something.

A package can stay back for another one. If `http 2.1.0` needs a `json` whose contracts got weaker, `http` stays too. The report names each package held back, the version it would have taken, and why:

```text
▲ Held back for their contracts: 1 package
  json stays at 1.0.0, held back from 1.1.0
    Promises less, or asks for more: json 1.0.0 → 1.1.0: json::parse: clause ensures gone
    was: result.depth ≤ 64
    bell diff json@1.0.0 json@1.1.0 shows every change
    bell update json takes 1.1.0 anyway
```

The last command takes the version anyway. `bell` tried it against the project the update leaves, also in the report of a `--dry-run`, and it took exactly that version. It names the packages that have to move with it. Where that was not enough, it also names those that depend on the package, or it names none and updates every package. Where `bell` cannot tell which version left out keeps a package back, it starts with the package of each of them.

Sometimes no command that `bell` tried takes the version after the update. With `--latest`, for example, the update can write a new range for `json` that the version held back of `http` does not admit. Then the report gives your own call without `--no-weaker-contracts`, which takes the version on the project from before the update. Bring back `rattlebell.json` and `rattlebell.lock` from before it, then run that command. Another command may still take the version, since `bell` tries only a few. To take every newest version at once, run `bell update` without the option.

**The option can keep a security fix out.** Where the version held back fixes an [advisory](/docs/advisories) that reaches the one you keep, the report says both, and the choice is yours. It also says so of an advisory for another package, which the version held back drops or moves.

If the other packages fit together only with a version that was left out, the update ends with [resolution-conflict](/docs/errors#install-errors) and changes nothing. If the search for versions that fit together reaches its limit without the versions left out, it ends with [resolution-gave-up](/docs/errors#install-errors) and changes nothing either.

### Preview an update

Use `--dry-run` to see which packages would move, appear or disappear and whether the lockfile would change. Combine it with `--latest` to see the proposed ranges in `rattlebell.json` as well.

```sh
bell update --dry-run
bell update --latest --dry-run json
```

The preview resolves the whole graph with the same rules as an update. It can fetch and cache registry documents. It leaves project files and links alone, downloads no package archives and skips the capability review that needs them. It compares the [contracts](#contracts-that-got-weaker) as the update does, and holds the same versions back with `--no-weaker-contracts`. With [`--offline`](/docs/offline) it can preview a version from a saved document even if the package itself is missing from the store.

To fail a job when an update would change a project file, use `--check`. It includes `--dry-run`. The first command checks for changes within the declared ranges. The second also considers newer releases of `json` outside its range, keeping the rule against weaker contracts.

```sh
bell update --check
bell update --latest --no-weaker-contracts --check json
```

The check exits with 2 if the update would write `rattlebell.lock` or change a range in `rattlebell.json`, with 0 if both would stay the same, and with 1 on error. A version held back by the rules of the update alone does not fail the check. A dry run without `--check` exits with 0 even when it finds changes.

Run the same command without `--dry-run` and `--check` to apply the update. It resolves again, so a change to the project or the registry can change the result.

### Move past a range

```sh
bell update --latest json
bell update --latest
```

The first call lets `json` move past its range in `dependencies`. The second lets every registry package in that list do so. The command still observes the minimum release age, the platform checks and the ranges that other packages need. It keeps paths, overrides and both lists of [waivers](/docs/platform-checks) as declared. Naming an indirect package releases its lock as usual. Its parents still decide which versions it can take.

For example, when `json` declares `^1.0.0` and the project can take `2.0.0`, the command writes `^2.0.0` to `rattlebell.json` and shows both ranges. If only `1.2.0` fits the rest of the graph, it keeps `^1.0.0` as written. When the range has to change, an exact version stays exact, a simple `~` range keeps the tilde and other ranges take a caret. To choose the range yourself, run `bell add <name>@<range>`.

A newer major version can break your project. Read the changes to both files and run [bell check](/docs/checking) before you commit them.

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

When an ordinary update would change nothing, the terminal can suggest `bell update --latest` with the names of direct dependencies whose ranges stand in the way. Only the update checks whether the newer versions fit together.

Below the list it names each package whose locked version is [deprecated](/docs/deprecating), also an indirect one and one that is on its newest version.

Names narrow the list as they narrow `bell update`: without a name every package locked from the registry is asked about, and a name the lockfile does not lock from the registry fails. An outdated package you name is always listed, also an indirect one on a terminal. The command changes nothing, neither `rattlebell.lock` nor a package nor a link, so it runs the same in CI. It exits with 0 whatever it lists; a CI step that should fail on an outdated package reads its `--json` result instead.

## bell audit

```sh
bell audit [--fix] [--severity <severity>]
```

`bell audit` checks the registry versions in [rattlebell.lock](/docs/lockfile). It leaves out path dependencies and groups its findings by kind.

- **Reached by a security advisory**: an [advisory](/docs/advisories) names a weakness of the locked version, with its id, its severity, and the version that fixes it, where there is one.
- **Yanked**: the owner [yanked](/docs/unpublishing#yanking) the locked version, with the message of the yank.
- **Unpublished**: the owner [unpublished](/docs/unpublishing) it.
- **Not listed by the registry**: the registry does not list the version for its package.
- **Not accepted by the platform**: the [platform checks](/docs/platform-checks) hold the version back, and no entry of `rattlebell.json` lifts that. This covers every reason, not only a refused proof: a check that still runs, was never made, came to no decision, or is not possible, a proof with [another compiler](#the-rattle-that-counts), and a version accepted only [together with other versions](/docs/platform-checks#versions-accepted-together).
- **Waived by the project**: an entry of `unsafeDependencies` or `failedProofDependencies` stands for the package, with its state. When the platform accepts the version by now, the entry is no longer needed.

A version can stand in two groups, such as one that is yanked and waived. Each finding names the shortest path of dependencies that brings the package in, and the command that fixes it, or two in the order to run them; [bell why](/docs/dependencies#why-a-package-is-in-the-graph) shows every path. A package whose document did not load is listed as one the audit could not check. When no document loads, the command fails with the error of the first.

```text
✗ Reached by a security advisory: 1 package
  json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.
  Path: app → http 1.0.0 → json 1.2.0
  Fix: bell audit --fix
```

[--fix](#bell-audit---fix) takes [the fix of an advisory](/docs/dependencies#the-fix-of-a-security-advisory) however young it is. Where the minimum release age still keeps it from a version no advisory reaches, such as one that needs a young version of another package, one more line names what is too young, from when the version installs, and how to take it now: with a call of `bell add --allow-young`, or, where that call would not take the version, as for a package `rattlebell.json` does not list, with an entry in `minimumReleaseAgeExclude`.

The audit also names each locked version that skipped the minimum release age because it closes an advisory, with its age. That is no finding, and it leaves the exit status as it is.

A registry can send [no word on advisories](/docs/advisories#a-registry-without-advisories). The audit then names the packages it heard nothing about, and its exit status stays as it is.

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

Without `--fix`, the command changes nothing and needs only `rattlebell.json` and `rattlebell.lock`, so it also answers for a lockfile that a frozen install refuses. Only the line about a fix that waits needs what a fix needs, such as the manifests of the path dependencies; without them it is left out, and a notice says so. Its exit status tells a script what it found:

| Status | Meaning                                                                                                                           |
| ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `0`    | Every locked package was checked, and nothing of status 2 or 3 was found.                                                         |
| `1`    | Nothing of status 2 was found, but a package could not be checked. Or the command failed.                                         |
| `2`    | An advisory reaches a locked version, or one is yanked, unpublished, not listed by its registry, or not accepted by the platform. |
| `3`    | Nothing of status 1 or 2 was found, but a package the project waives itself.                                                      |

`--severity` sets the lowest severity of an advisory that ends the command with 2: `low`, `medium`, `high`, or `critical`. Without it, every advisory does. With `--severity high`, an advisory of `low` or `medium` is still listed, in a group of its own, and leaves the exit status as it is. The option changes nothing for the other kinds.

See [CI](/docs/ci#auditing-the-locked-packages) for a step of a workflow, and [JSON output](/docs/json-output#what-an-audit-finds) for the result with `--json`.

### bell audit --fix

```sh
bell audit --fix
```

`bell audit --fix` moves each package an advisory reaches to a version none reaches, writes `rattlebell.lock`, and links the project. It shows the plan first, and at a terminal it changes nothing until you answer `y` or `yes`:

```text
▲ bell audit --fix moves 1 package
  json  1.2.0 → 1.4.2

  Resolves RATTLEBELL-2026-0001 of json 1.2.0

Install it? [y/N]
```

Any other answer ends the command with `confirmation-required`. Without a person at a terminal, as in CI, in a script, or with `--json`, it prints the plan and goes on, because the option is the yes. Then it says what it did, and audits the new lockfile:

```text
✓ Packages   1 changed
✓ Lockfile   written

json   1.2.0 → 1.4.2

✓ Resolved: 1 security advisory
  json 1.2.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.

✓ Nothing in the locked graph is known to be bad
```

The findings and the exit status are those of the new lockfile, so they tell what is left.

As `bell update` does, it warns before it writes the lockfile when a changed package gained a capability, such as IO, and goes on. See [Capabilities](/docs/capabilities#the-warning-of-a-gained-capability).

It moves as little as it can: it takes the nearest newer version no advisory reaches, and moves another package only where the fix needs it. That version [skips the minimum release age](/docs/dependencies#the-fix-of-a-security-advisory), and the plan and the result name it with its age and the advisory it closes. It takes every advisory, whatever `--severity` says, since that option sets the exit status alone. It also runs where the lockfile is frozen, as in CI.

What it does not do:

- **It widens no range.** It never edits `rattlebell.json`, and stays inside its ranges and [overrides](/docs/dependencies#overrides).
- **It lets in no other young version.** A fix that needs a young version of another package waits for it, since no advisory reaches that package.
- **It takes an older version only as the last way**, where no newer one fits, and marks it in the plan as `an older version`.
- **It starts for advisories alone.** Where none reaches a locked version, it moves nothing, and a yank or a refusal stays a finding with a command of its own. But a fix locks only versions an install may take, so beside its own moves it also moves a package locked at one that is refused, unpublished, or too young. The plan shows that move too.
- **It brings in no new affected version.** No package moves to a version an advisory reaches.

A package it cannot fix is listed under `Not fixed`, in the plan and in the result, with the reason and, where you can do something about it, the steps in their order. A reason that names a version older than the locked one says so. Its advisory stays a finding, which names no command of its own then. One it took to an older version is listed under `Moved to an older version`, with the reason why no newer one came. The reasons are:

- The newer version waits for the minimum release age, such as for a young version of another package it needs. The reason names what is too young. The step is the call of `bell add --allow-young`, or, where that call would not take the version, the entry for `minimumReleaseAgeExclude`. Or wait, and run `bell audit --fix` again.
- A range or an override of your project keeps it out: the step is the call of `bell add` that changes the range, or the line to edit.
- The range of another package of the registry keeps it out: depend on another version of that package, or ask its maintainers to publish one that takes the fixed version.
- Every version without an advisory is yanked: only the owner can help.
- The platform has not accepted such a version: the reason comes with the command that takes it anyway. Whether to build with it is your decision, so an AI agent leaves it to you.
- An advisory reaches every published version, or every newer one: wait for a release that fixes it.
- No set of versions that fit together was found, such as where the platform accepted the package above it only together with the affected version.

After a step that changes a range or an entry, run `bell audit --fix` again. It moves only packages an advisory reaches, so one that went to an older version stays there by itself: run `bell update <name>` first, also after you waited for the age. The steps of such a package name that call.

## The store

Fetched packages live in a global store under `RATTLEBELL_HOME`, by default `~/.rattlebell`. The store holds one read-only folder per package name, version, and tarball integrity, `<RATTLEBELL_HOME>/store/<name>/<version>+<sha256>/`, with `<sha256>` the SHA-256 of the tarball in hex, so a package is fetched once for every project on the machine. A lockfile reaches only the folder of the integrity it pins: a version the store holds from a tarball with another integrity, such as one of another registry, is never taken for it. Each package is linked from the store into `.rattlebell/crates/` of the project. A backup can [leave the store out](/docs/toolchains#leave-it-out-of-backups).

The store also keeps what the registry last said about each package, in `<RATTLEBELL_HOME>/store/.registry/`. Only a run with [--offline](/docs/offline) reads it. Beside a package version it keeps [what the compiler read of its capabilities](/docs/capabilities#what-bell-keeps), which goes when the version is removed.

Once `bell` writes something of a [private package](#private-packages) into the store, it closes the folder `store` to every other user of the machine. The folder of [the programs](#the-program-store) closes in the same way. A run that cannot tell whether a scoped package is private, such as one offline, closes the folder too. It stays closed, so users who share a store of public packages need another `RATTLEBELL_HOME` for the private ones. Where `bell` cannot close the folder, it stores nothing of the package and ends with `file-system-failed`. On Windows `bell` changes no rights, since the access list of your user folder keeps others out.

`bell install`, `bell add`, `bell remove`, and `bell update` also record the project in the store, so the store knows which projects link to it. So does each command that keeps a [work folder](/docs/building#where-it-keeps-its-files) for the project in the store, such as `bell build`. So does `bell check`, which keeps [its answers](/docs/testing#read-the-output) there and works in a folder of the store that is new on each run and removed after it.

### List stored packages

```sh
bell store ls
bell store ls @acme/file_path --projects
bell store ls --size
```

`bell store ls` works offline and outside a project. It lists each stored copy of a package version and counts the recorded projects that still link to it. Give one package name to see just its copies. Two registries can have different archives of the same version. In that case the table shows their integrities, which `--verbose` always shows.

Use `--projects` to see which project folders link to each copy. A project with several links to the same copy counts once. A folder that has gone no longer counts. Listing leaves its record alone.

`--size` measures the regular files and links under each listed copy and shows the sum. It follows no links. The sum leaves out work folders, saved registry answers, toolchains and programs. It can differ from the space the file system allocates.

To see what a prune would remove, run `bell store prune --dry-run`. A listing shows the links at the time it reads them. An install or a prune can change them afterwards.

### Check and repair stored packages

An ordinary install reuses a stored package when its folder exists. If a file in that folder has changed or gone missing, check the package from a project that locks it.

```sh
bell store verify @acme/file_path
bell store verify @acme/file_path --repair
```

Without a name, `bell store verify` checks all the registry packages in `rattlebell.lock`, including indirect dependencies. A name selects just one. It leaves out path dependencies, toolchains and kept programs. The check needs the network. It downloads each tarball, checks it against the integrity in the lockfile, then compares the unpacked names, file types and contents with the store. File rights and times do not enter the comparison.

The check names the first difference in each affected package and exits with 1 if any remain. With `--verbose` it lists matching packages too. A missing package folder counts as a difference. A failed download or integrity check leaves that package in place.

**A repair affects every project that uses the same stored copy.** Close other commands using it before running `--repair`. Save any edits you want to keep outside the store. The repair replaces the whole folder of each affected package with the checked copy, including when a file was added. It leaves matching packages alone. If a later package fails, earlier repairs stand.

Neither command changes the project, chooses versions or creates links. If a project link itself is missing, run `bell install --frozen-lockfile` to restore it.

### Prune unused packages

```sh
bell store prune [--dry-run]
```

`bell store prune` reads the links of each recorded project and removes every package of the store that no recorded project links to. It forgets a project whose folder is gone: it removes its record and its work folders, which the bytes it names as freed do not count. With `--dry-run` it lists what it would remove and forget, with the bytes it would free, and changes nothing. A removed package comes back with the next `bell install` of a project that needs it. While it works, it says what it does now: reading the store, then removing with a count such as `Removing packages 3/12`, or with `--dry-run` measuring, as `Measuring packages 3/12`.

Mind these limits before you prune:

- Run `bell install` once in each project with this version of `bell`, and again after you move or copy a project. A project that was never recorded, or was moved since, loses its packages to the prune, and its links point at nothing until its next `bell install`.
- Do not prune while an install runs. A package that install fetched can be removed before it links to it; the next `bell install` there fetches it again.
- A project on a volume that is not mounted during the prune counts as gone: the prune forgets it and removes its packages. Its next `bell install` fetches them again and records it.

### The program store

The package prune leaves [published programs](/docs/published-programs) alone. To see how much space they take in `<RATTLEBELL_HOME>/programs/`, run the first command. To remove the listed files, run the second.

```sh
bell store prune --programs --dry-run
bell store prune --programs
```

`--programs` works offline and touches only the program store. It keeps the files recorded for global commands, including native Mac builds, even if a link is missing. If an interrupted update left a link to the previous file, both files stay. A matching link in the current command folder also protects its target. Other files, including programs downloaded for `bell x`, can go. The next run downloads or builds what it needs again.

The report counts the sizes of regular program files under their SHA-256 folders. It skips work folders, links and unknown entries. With `--json`, `totalBytes` is the size before pruning, `keptBytes` covers the `keptProgramCount` files that stay, and `freedBytes` sums the files in `removals`. Each removal names the program, its integrity and its size in bytes. Disk space recovered can differ from file sizes.

A dry run leaves both stores untouched. To also suppress the usual [update notice](/docs/environment-variables#rattlebell_update_notice) and its cache write in a terminal, set `RATTLEBELL_UPDATE_NOTICE=off`. The second command checks again under a claim that excludes other program prunes, `bell x` and changes to global commands. If another call holds the claim, wait for it to finish and try again. A broken record or a candidate whose SHA-256 has changed stops the prune before it removes any files.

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

- **Yanked, but still locked**: the package stays locked at a yanked version, with the message of the yank. A second block names the packages of `unsafeDependencies` and `failedProofDependencies` whose yank, advisories, and platform state could not be checked. [Yanking](/docs/unpublishing#yanking) describes both.
- **Reached by a security advisory**: an [advisory](/docs/advisories) names a weakness of the locked version, with a line for each advisory. The version installs all the same, and the exit status stays 0; [bell audit --fix](#bell-audit---fix) moves off it.
- **Closes an advisory, but waits for the minimum release age**: a version no advisory reaches still waits, such as for a young version of another package it needs. The block names what is too young, and from when an install takes the fix.
- **Skipped the minimum release age to close an advisory**: [the fix of an advisory](/docs/dependencies#the-fix-of-a-security-advisory) is in the lockfile although it is younger than that age, with how long ago it was published and the id, the severity, and the summary of each advisory it closes. Each install names it for as long as it is that young, a frozen one in CI too.
- **Deprecated**: the owner advises against the locked version, with the message and, where there is one, the package to use instead. The version installs as before; see [Deprecating](/docs/deprecating).
- **The project waives the platform check**: each package of `unsafeDependencies` and `failedProofDependencies` with its list and its state in the [platform checks](/docs/platform-checks), as `foo 1.2.3 (in unsafeDependencies): its check at the platform still runs` or `baz 0.1.0 (in failedProofDependencies): the platform refused its proof`, or, for one accepted only with [another compiler](#the-rattle-that-counts), `foo 1.2.3 (in unsafeDependencies): proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3`. One the platform accepts, but not with the locked graph, reads `foo 1.2.3 (in unsafeDependencies): the platform accepted foo 1.2.3 only with json 1.0.0`, and one whose registry does not list with which dependencies it was accepted says so in the same place.
- **No longer in need of a waiver**: the platform accepts the package now, so you can take its entry out of the list.
- **Passed over versions**: each package whose locked version the install added or changed, with the newer versions of its range that it did not take and the reason, as `took foo 1.2.0, passed over 1.3.0 (its check at the platform still runs), 1.2.5 (yanked), 1.2.4 (proved, but younger than the minimum release age until <time>, in 2 days)`. A version held back because the platform has not accepted it together with another package is listed too, as `(the platform accepted http 1.0.0 only with json 1.0.0)`. A version that only the lockfile or a conflict of ranges kept out is not listed.
- **Younger than the minimum release age**: a newer proved version was left out for its age alone, and the block says how to take it now; see [Minimum release age](/docs/dependencies#minimum-release-age).

A count of zero is left out. `bell add` and `bell remove` end with the same summary, and their `--json` result holds the result of their install, its `yanks`, `deprecated`, `advisories`, `youngFixes`, `platform`, and `passedOver` included, as `install`; see [JSON output](/docs/json-output#versions-held-back). `bell update` and `bell fetch` warn of advisories too, and name each fix that skipped the minimum release age. `bell add` and `bell update` also name each package that [gained a capability](/docs/capabilities#the-warning-of-a-gained-capability), and each one they could not read. `bell update` alone also lists the [contracts that got weaker](#contracts-that-got-weaker). `bell add -g` and `bell update -g`, which [keep programs](/docs/published-programs#keep-a-program-as-a-command) without a project, name [the fixes of advisories](/docs/published-programs#the-fix-of-an-advisory) alone: read the other advisories of such a package with `bell advisory ls <name>`. See [Commands](/docs/commands#output) for how a terminal shows what a command does now.

## Nothing runs

Installing executes nothing. Rattle has no build scripts, so a package can carry no code that runs when it is installed. The [scripts](/docs/running#scripts) of your own `rattlebell.json` do not run either: only `bell run <name>` starts one. `bell add`, `bell update`, and `bell audit --fix` can start the compiler of the pinned toolchain, which reads the sources of the changed packages and runs none of their code; see [Security](/docs/security#nothing-runs-on-install).

## bell ls

```sh
bell ls
```

`bell ls` lists the dependencies of the project, each with the range or path it requests and the version it is locked to, or `not installed` when the lockfile holds no entry for it.
