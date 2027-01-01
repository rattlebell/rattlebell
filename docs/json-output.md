# JSON output

This page explains the contract of `--json` for a script or an AI agent: which line goes where, every kind of event, the outcome, and the exit status.

## Turn it on

`--json` is a global option: it works with every command but one, before the command or after it. [bell mcp](/docs/mcp) refuses it, since it answers a client on stdout, in JSON of its own.

```sh
bell --json install
bell install --json
```

## Where each line goes

With `--json`, `bell` writes two streams:

- **stdout** holds the outcome alone: one line of JSON, written once when the command ends.
- **stderr** holds the events: one line of JSON for each event, written while the command runs.

So a script reads stdout for the answer and may read stderr line by line to follow the run. Without `--json`, the events go to stderr as text, the result of a success goes to stdout as text, and an error goes to stderr with [its code, its cause, and its fix](/docs/errors#the-shape-of-an-error). On a terminal, the text of an activity is one animated line; see [Commands](/docs/commands#output).

## Events

An event is an object with a `kind`. There are five kinds.

### notice

A sentence for the reader, such as what `bell login` says when the environment already holds a token:

```json
{
  "kind": "notice",
  "text": "RATTLEBELL_TOKEN is set, so bell uses it before the token this login stores for as long as it stays set."
}
```

A `bell run` that starts a [program of a dependency](/docs/running#a-program-of-a-dependency) writes one before the program starts, which says that the program is not the file the registry proved. The `text` can have several lines, such as the plan of [bell audit --fix](/docs/installing#bell-audit---fix) before it goes on.

### device-code

The code `bell login` waits for you to approve, and the page to approve it on. See [Logging in](/docs/logging-in).

```json
{ "kind": "device-code", "userCode": "BCDF-GHJK", "verificationUrl": "https://rattlebell.com/device?code=BCDF-GHJK" }
```

### activity

What the command does from now until its next activity or its outcome, such as the steps of an install, of a build, or of a publish. `progress` holds how far a step with a known count has come, such as the download of the tarballs of `bell install`, and is `null` for a step the command does not count:

```json
{ "kind": "activity", "label": "Downloading", "progress": { "done": 3, "total": 12 } }
```

For a [toolchain archive](/docs/toolchains#bell-toolchain-install) larger than 1 MB, `progress.unit` is `bytes`. The count includes the part saved from an earlier download and counts a byte once even if the registry sends it again. Without `unit`, the count is of items as above.

```json
{
  "kind": "activity",
  "label": "Downloading the proof kit of Rattle Foundation 0.1.0-preview.3",
  "progress": { "done": 5000000, "total": 25000000, "unit": "bytes" }
}
```

Equal counts tell you that the transfer ended at the listed size. Read the outcome on stdout to learn whether the archive passed its checks and the install succeeded.

```json
{ "kind": "activity", "label": "Uploading @acme/file_path 1.2.0, 18 kB", "progress": null }
```

### compiler-output

One line a program of the toolchain, such as its compiler or its prover, printed for a person during one of the [commands that run the toolchain](/docs/building#where-the-compiler-runs), and during `bell x --target aarch64-darwin`, `bell add -g`, or `bell update -g` on a Mac with Apple silicon. With `--json`, every line is an event, also one the text holds back without `--verbose`. Its text has no fixed form; what a script needs stands in the result.

```json
{ "kind": "compiler-output", "stream": "stderr", "line": "a line the compiler printed" }
```

### program-output

One line the program of `bell run` or `bell x`, or the script of `bell run`, wrote, with `stdout` or `stderr` as the `stream` it wrote it to. Without `--json` the program or the script writes to your streams itself, and `bell` reports none of its lines. See [Running](/docs/running) and [Published programs](/docs/published-programs).

```json
{ "kind": "program-output", "stream": "stdout", "line": "a line the program wrote" }
```

## The outcome

The outcome is one object with `ok`.

A command that succeeds prints `ok: true` and its `result`, the data of the command. Each command has a result of its own; `bell search file` prints:

```json
{
  "ok": true,
  "result": {
    "query": "file",
    "keyword": null,
    "privatePackages": [],
    "packages": [
      {
        "name": "file_path",
        "owner": "jane_doe",
        "description": "Paths of files, parsed and joined without surprises.",
        "latestVersion": "1.2.0",
        "latestVersionCheckState": "accepted",
        "score": 87,
        "scoreTenths": 874,
        "likeCount": 12,
        "starCount": 12,
        "updatedAt": "2026-11-02T09:14:00.000Z",
        "weeklyDownloads": 214
      }
    ],
    "hasMorePackages": false,
    "similarPackages": []
  }
}
```

The number of [likes](/docs/finding-packages#the-likes-of-a-package) of a package stands in `likeCount`. The field `starCount` is its older name and stays, with the same value.

With [`bell search --sort`](/docs/finding-packages#bell-search), the result also holds `ranking`, the value you gave the option, and every package includes `firstPublishedAt`, the UTC time of its first publication. `query` is empty and `similarPackages` holds no suggestions. `hasMorePackages` says whether the registry offers another page.

`privatePackages` lists the [private packages](/docs/finding-packages#private-packages-in-a-search) you may read that match. It is empty with `--sort`, and when you may read none. Its entries have no `likeCount`, no `starCount`, and no `weeklyDownloads`.

A command that fails prints `ok: false` and its `error`, with a stable `code`, a `message`, and a `fix`, the ready prompt that names the fix:

```json
{
  "ok": false,
  "error": {
    "code": "lockfile-frozen",
    "message": "The project has no rattlebell.lock to install from, and a frozen install never writes one.",
    "fix": "Run `bell install --no-frozen-lockfile` outside CI to write rattlebell.lock from the manifests, then commit the new rattlebell.lock."
  }
}
```

Every error code is listed in [Errors](/docs/errors).

`bell --help` and `bell --version` succeed too: with `--json`, their result is the text they print.

These examples are spread over several lines to be read; `bell` prints each object on one line.

## Compiler errors in a project

When the compiler rejects sources during a project build, run, test, lint, `bell strength` or the reading of project functions for `bell docs`, `bell diff` or `bell mutate`, the `build-failed` error also holds `rejectedSources`. It gives the `projectName` and absolute `projectFolder` of the checkout and an array of `errors`, in the order of the message.

Each entry holds the package name `crateName`, the `message` and the `place`. For an error of the whole package the place is `null`. Otherwise it has a `path` relative to that package and a `line` and `column`, both counted from 1. Only when `crateName` equals `projectName` does the path belong to `projectFolder`. A dependency can have a file at the same path.

Other failures and older versions of `bell` can give `build-failed` without `rejectedSources`.

## The age of an answer

With [--offline](/docs/offline), a command takes what the registry said from the store. The outcome then holds `asOf` beside `ok`, the time at which the oldest answer it took was loaded, for a success and for an error alike:

```json
{
  "ok": false,
  "error": {
    "code": "not-stored",
    "message": "This run is offline, and this machine does not hold the document of file_path.",
    "fix": "Once the network is there, run `bell fetch --no-offline` in the project, which loads everything rattlebell.lock names, then run the command again. For what no lockfile names, run the command itself once with --no-offline in place of --offline."
  },
  "asOf": "2026-12-20T14:03:12.418Z"
}
```

The field is absent where the command took no answer from the store, as on every run online.

## A new project

The results of `bell new` and of `bell init` name the project, the `files` the command wrote and those it kept, and in `pinError` and `installError` why the project has no pin or no finished install, each `null` where nothing went wrong. `youngFixes` and `waitingFixes` name the [fixes of advisories](#fixes-that-skip-the-minimum-release-age) of its install. The fields stand in [The JSON result](/docs/starting-a-project#the-json-result) of a new project.

## Changes of ranges

With [bell update --latest](/docs/installing#move-past-a-range), `rangeChanges` lists the entries the command changed in `rattlebell.json`, each with the package `name`, the range `from` and the range `to`. It is empty when every range stayed the same, even if a locked version moved. An ordinary `bell update` omits this field.

With [`bell update --dry-run`](/docs/installing#preview-an-update), `isDryRun` is `true` and `changes` lists the proposed package changes. With `--latest`, `rangeChanges` also shows the proposed ranges. `wouldChangeLockfile` tells you whether the update would write the lockfile. `lockfileChanged` is always `false` and `capabilities` is `null` because the preview skips the capability review. The [contracts](#the-contracts-of-an-update) are compared all the same. An update that installs packages omits `isDryRun` and `wouldChangeLockfile`.

The same preview with `--check` has `checksForChanges` set to `true`. With `--dry-run` alone it is `false`. An update that installs packages omits the field.

## Versions held back

The result of `bell install` and of `bell update` names in `passedOver` each package with the versions the command passed over, each with its `reason`. The result of `bell add` and of `bell remove` holds the same under `install`.

A `reason` of the kind `not-accepted` says that the platform has not accepted the version for this project. Its `state` is `pending`, `undecided`, `refused`, `uncheckable`, `not-checked`, or `accepted-elsewhere`, for a version accepted only with another compiler than [the one that counts](/docs/installing#the-rattle-that-counts); see [The states](/docs/platform-checks#the-states). With that last state alone it also names two compilers: `acceptedCompiler`, the one the version is proved with, and `judgedCompiler`, the one the project pins:

```json
{
  "kind": "not-accepted",
  "state": "accepted-elsewhere",
  "acceptedCompiler": {
    "distribution": "rattle-foundation",
    "version": "0.1.0-preview.2",
    "commit": "fedcba9876543210fedcba9876543210fedcba98",
    "target": "x86_64-linux"
  },
  "judgedCompiler": {
    "distribution": "rattle-foundation",
    "version": "0.1.0-preview.3",
    "commit": "5e4eded2ac5599c3f13a62d70219694c4853e85e",
    "target": "x86_64-linux"
  }
}
```

A `reason` of the kind `too-young` says that the [minimum release age](/docs/dependencies#minimum-release-age) holds the version back. `comesOfAgeAt` is the time it is old enough, and `remainingMs` the milliseconds from the run until then. `acceptanceRefusal` is `null` for a proved version. A version that only an entry in `unsafeDependencies` or `failedProofDependencies` lets in has there why it is not proved: a `reason` of the kind `not-accepted` or `combinations-unlisted`.

```json
{
  "kind": "too-young",
  "comesOfAgeAt": "2026-12-28T09:57:00.922Z",
  "remainingMs": 151200000,
  "acceptanceRefusal": null
}
```

Beside `passedOver` stands `releaseAgeExclusion`, `null` when the minimum release age kept out no newer proved version the command would else have taken. Else its `versions` lists each of them with its `name`, its `version`, and its `outgrownList`: the list of `rattlebell.json` whose range has to admit the version first, or `null` when `bell update` takes it as the ranges stand. Its `entries` are what `minimumReleaseAgeExclude` needs for them, each dependency that is too young as well included. Its `addCommands` are the calls of [bell add --allow-young](/docs/dependencies#take-a-young-version-now) that write these entries and take the versions, one for each list of `rattlebell.json` they stand in. It is empty where no such calls take all of the versions, as for a package the project does not list itself; the `entries` are then to be added by hand. Its `commandsAfterEntries` are the calls that take the versions once the `entries` stand in `rattlebell.json`:

```json
{
  "releaseAgeExclusion": {
    "versions": [{ "name": "acme__http", "version": "1.3.0", "outgrownList": null }],
    "entries": ["acme__*"],
    "addCommands": ["bell add --allow-young @acme/http@^1.2.0"],
    "commandsAfterEntries": ["bell update @acme/http"]
  }
}
```

The result of `bell add` holds `addedReleaseAgeExclusions`: the entries `--allow-young` wrote into `minimumReleaseAgeExclude`, and an empty list where it wrote none.

In the result of `bell outdated`, `newestReleaseAgeWait` holds the `comesOfAgeAt` and the `remainingMs` of a newest version that is too young, and is `null` for any other, also for [the fix of an advisory](/docs/dependencies#the-fix-of-a-security-advisory), which does not wait; `newestComesOfAgeAt` holds the time alone. In the result of `bell info`, `tooYoung` lists the published versions that are too young, not yanked, and no such fix, each with its `version`, `comesOfAgeAt`, and `remainingMs`.

Two more kinds of `reason` come from the rule that a graph holds only versions the platform [accepted together](/docs/platform-checks#versions-accepted-together):

- `combination-missing`: the platform accepted `holder` only with other versions. `holder` is the package in the way, with its `name` and `version`: another package of the graph, or the version itself. `acceptedWith` lists the alternatives, each an object from package name to version that holds only the names in dispute.
- `combinations-unlisted`: the platform accepted the version, but its registry does not list with which dependencies. It has no further field.

```json
{
  "passedOver": [
    {
      "name": "json",
      "version": "1.0.0",
      "passedOver": [
        {
          "version": "1.1.0",
          "reason": {
            "kind": "combination-missing",
            "holder": { "name": "http", "version": "1.0.0" },
            "acceptedWith": [{ "json": "1.0.0" }]
          }
        }
      ]
    }
  ]
}
```

`passedOver` also holds an entry for a package the command released from its lock that did not move, such as one `bell update` was asked to update. Such an entry holds reasons of these two kinds alone.

Two more fields hold `null` or an object of one of these two kinds:

- `combinationRefusal`, in each entry of `platform.unsafe` in the same results: why the locked version of a package still needs its entry in `unsafeDependencies` or `failedProofDependencies`, although the platform accepted it.
- `newestCombinationRefusal`, in each entry of `packages` in the result of `bell outdated`: why this rule holds the newest version back.

Beside them stand `platformRefusal` in `platform.unsafe` and `newestPlatformRefusal` in `bell outdated`, each `null` for a version accepted for the project, else a `reason` of the kind `not-accepted`. The state alone stands in `state` and in `newestPlatformCheckState`, `accepted-elsewhere` among its values.

## The outdated packages

The result of [bell outdated](/docs/installing#bell-outdated) holds every outdated package, also the indirect ones a terminal only counts:

- `namedPackages`: the packages the call named, which `packages` and `deprecated` then hold alone, `null` when it named none.
- `packages`: the direct dependencies first, then the indirect ones, each group sorted by name. `isDirect` says which of the two a package is. `updateVersion` is `null` for a package `bell update` would drop from the lockfile. Where the newest version falls outside the range of a registry dependency in `dependencies` and no override replaces it, `newestOutsideRange` holds that range.

## Deprecated versions

The result of `bell install`, of `bell fetch`, of `bell update`, and of `bell outdated` lists in `deprecated` each package whose locked version its owner [deprecated](/docs/deprecating), with its `name`, its `version`, and the `deprecation`: the `message`, the `successor`, which is `null` when the owner named none, and `deprecatedAt`. The result of `bell add` and of `bell remove` holds the same under `install`.

```json
{
  "deprecated": [
    {
      "name": "acme__http",
      "version": "1.4.0",
      "deprecation": {
        "message": "No longer maintained.",
        "successor": "acme__fetch",
        "deprecatedAt": "2026-12-28T09:12:04.000Z"
      }
    }
  ]
}
```

In the result of `bell info`, each version of the `document` holds its `deprecation`, or `null`.

The `visibility` in the result of `bell info` is `public` or `private`, and `null` offline. A [private package](/docs/publishing#private-packages) has no downloads and no likes.

Only [bell info --stats](/docs/finding-packages#score-and-likes) adds `stats` with `score`, `likeCount`, and `starCount`, the older name of `likeCount`. Each field is `null` if its request failed. All of them are `null` offline. The `state` of a score is `scored`, `no-public-functions` or `not-scored`. The first two name the `version` the platform measured, which may differ from the version you asked for. A `scored` reading also gives the whole part in `score`, the score in tenths in `scoreTenths`, the time in `measuredAt`, the `dimensions` and the [levels of the four metrics](/docs/package-scores).

With an [exact version](/docs/finding-packages#the-check-of-one-version), `bell info` limits `document.versions` and `tooYoung` to that version. It adds `versionDetail` with the requested `version` and the `latestCheck`. Its `progress` is `queued`, `running` or `finished`. Only a finished run holds an `answer` with the state and cause. The field `latestCheck` is `null` if the version has no matching check, the run is unavailable or the command is offline. The count in `weeklyDownloads` is for the whole package.

The result of `bell deprecate` holds the `name` of the package, the `versions` it marked, and the `deprecation` they hold now. The result of `bell undeprecate` holds the same with `null` as the `deprecation`.

## Security advisories

The result of `bell advisory file`, `change`, `withdraw`, and `info` is the [advisory](/docs/advisories):

- `id`: the id the registry gave it.
- `name`: the package.
- `summary`: one line that says what is wrong.
- `details`: a text of several lines, or `null`.
- `affected`: the ranges of [the affected versions](/docs/advisories#the-affected-versions). `introduced` is the first affected version, `null` when the first version of the package is affected already. `fixed` is the first version without the weakness, `null` while there is none.
- `severity`: `low`, `medium`, `high`, or `critical`.
- `aliases`: the ids of the same weakness elsewhere, such as a CVE.
- `references`: a list of objects with a `url`.
- `publishedAt`: the time it was filed.
- `changedAt`: the time it was last filed, changed, or withdrawn.
- `withdrawnAt`: the time it was withdrawn, or `null`.

```json
{
  "id": "RATTLEBELL-2026-0001",
  "name": "acme__file_path",
  "summary": "A crafted path escapes the folder it is joined to.",
  "details": null,
  "affected": [{ "introduced": "1.0.0", "fixed": "1.4.2" }],
  "severity": "high",
  "aliases": ["CVE-2026-12345"],
  "references": [{ "url": "https://github.com/acme/file_path/pull/12" }],
  "publishedAt": "2026-12-01T10:00:00.000Z",
  "changedAt": "2026-12-02T10:00:00.000Z",
  "withdrawnAt": null
}
```

The result of `bell advisory ls` holds the `name` of the package and its `advisories`, each in this form, the withdrawn ones included.

In the result of `bell info`, each version of the `document` lists in `advisories` those that reach it, each with its `id`, its `severity`, its summary as the `message`, `fixed`, which is `null` while no version fixes it, and `publishedAt`. A withdrawn advisory reaches no version. `servesAdvisories`, beside the `document`, is `false` where the registry [sends no advisories](/docs/advisories#a-registry-without-advisories), so an empty list says nothing there.

The result of `bell install`, of `bell fetch`, and of `bell update` holds in `advisories` what the registry says of the locked versions. The result of `bell add` and of `bell remove` holds the same under `install`:

- `affected`: an entry for each advisory that reaches a locked version, with the `name`, the `version`, and the `advisory` in the form a version of `bell info` lists it. A version two advisories reach stands there twice.
- `unserved`: the names of the packages whose registry sends no advisories, so one that reaches them would not show.
- `fixCommand`: the call of `bell audit --fix` that moves off them, `null` where `affected` is empty.

```json
{
  "advisories": {
    "affected": [
      {
        "name": "json",
        "version": "1.2.0",
        "advisory": {
          "id": "RATTLEBELL-2026-0001",
          "severity": "high",
          "message": "A crafted path escapes the folder it is joined to.",
          "fixed": "1.4.2",
          "publishedAt": "2026-12-01T10:00:00.000Z"
        }
      }
    ],
    "unserved": [],
    "fixCommand": "bell audit --fix"
  }
}
```

### Fixes that skip the minimum release age

The version that [closes an advisory](/docs/dependencies#the-fix-of-a-security-advisory) installs however young it is. `youngFixes` names each version that skipped the age this way, with an empty list where none did. It stands in the result of `bell install`, `bell fetch`, `bell update`, `bell audit`, `bell new`, `bell init`, `bell x`, `bell add -g`, and `bell update -g`, and under `install` in that of `bell add` and `bell remove`:

- `name` and `version`: the version that skipped the age.
- `publishedAt` and `ageMs`: when it was published, and how many milliseconds before the run.
- `closedAdvisories`: the advisories it closes, each in the form a version of `bell info` lists it. No field says whether the owner of the package or the operator of the registry filed an advisory.

`waitingFixes` names each version that closes an advisory and still waits, such as for a young version of another package it needs. An install takes it once everything in its `youngVersions` is old enough. Until then the project keeps or takes a version the advisory reaches. The field stands beside `youngFixes`, but not in the result of `bell fetch` and `bell audit`. It covers only the packages the command chose a version for: where an install keeps an affected version of the lockfile, as a frozen one always does, the list names no fix for it, and `fixedReleaseAge` of [bell audit](#what-an-audit-finds) does. Each entry holds:

- `name`, `version`, and `closedAdvisories`: as in `youngFixes`.
- `youngVersions`: what is still too young, never empty. Each entry holds the `name`, the `version`, the `publishedAt`, and in `reason` a `reason` of the kind `too-young`, as in [Versions held back](#versions-held-back).

```json
{
  "youngFixes": [
    {
      "name": "json",
      "version": "1.0.1",
      "publishedAt": "2026-12-31T06:00:00.000Z",
      "ageMs": 10800000,
      "closedAdvisories": [
        {
          "id": "RATTLEBELL-2026-0001",
          "severity": "high",
          "message": "A crafted path escapes the folder it is joined to.",
          "fixed": "1.0.1",
          "publishedAt": "2026-12-31T06:30:00.000Z"
        }
      ]
    }
  ],
  "waitingFixes": []
}
```

## A project moved over

The result of `bell install` names in `move` what the install replaced in a project of `bell` before version 0.9.0, which `bell install --no-frozen-lockfile` does, and a yes to its question on a terminal; see [Moving a project](/docs/installing#moving-a-project-of-bell-before-090):

- `pin` is `null` when the project held no pin of that time, else an object with the `oldPin`, a commit, and the `newPin`.
- `hasReplacedLockfile` says whether `rattlebell.lock` had the format of that time, so that every dependency resolved anew.

```json
{
  "move": {
    "pin": {
      "oldPin": "0123456789abcdef0123456789abcdef01234567",
      "newPin": "rattle-foundation@0.1.0-preview.3"
    },
    "hasReplacedLockfile": true
  }
}
```

For every other project `pin` is `null` and `hasReplacedLockfile` is `false`. The `install` in the result of `bell add` and of `bell remove` holds no `move`.

## An import

The result of `bell init` holds in `imported` what `bell init --from` did with the [file of another tool](/docs/moving-to-rattlebell), and `null` without `--from`:

- `tool`: `cargo-rattle`, `maraca`, `rattlery`, or `bazel`.
- `readFiles`: the files it read, the named one first, relative to the current folder. `unreadManifests` holds the other files of the current folder it could have started from, when the call named none.
- `dependencies`: what it wrote. Each entry has the `crateName` the other tool uses, the `name` in `rattlebell.json`, and the `range`, which is `null` for a folder without one. The `kind` is `registry`, or `path` with the `path`.
- `undecidedDependencies`: what it did not write. Each entry has the `crateName`, the `requirement` and the `origin` as the other file states them, each `null` where it states none, a `reason`, and the `candidates`: packages that may be meant, each with its `name`, its `latestVersion`, and the `addCall` that adds it.
- `libraryCrates`: the crates of the toolchain the package uses, which need no entry.
- `otherCrates`: the other crates of the file, each with its `crateName` and its `path`.
- `decisions`: what to look at, each with the `key` of `rattlebell.json` and a `text`.
- `withoutCounterpart`: what `rattlebell.json` has no place for, each with the `file`, the `key`, and the `value` as JSON, cut when it is long.
- `unreadParts`: what `bell` could not read, each with the `file`, the `line`, and the `key`, which is `null` for a whole statement.
- `lookupError`: the error of the first request the registry did not answer, or `null`.

The `reason` of an undecided dependency is one of these:

| `reason`               | Meaning                                                    |
| ---------------------- | ---------------------------------------------------------- |
| `no-owner-named`       | the file names no owner on GitHub                          |
| `no-package`           | the registry has no package of the name                    |
| `other-owner`          | the package of the name belongs to somebody else           |
| `several-packages`     | more than one package fits                                 |
| `no-version-in-range`  | the package has no version in the range                    |
| `no-version-ready`     | the file states no range, and an install takes none so far |
| `range-not-read`       | `bell` cannot read the range                               |
| `no-package-name`      | the name of the crate is no package name                   |
| `folder-not-named`     | the file names the folder of its package, not its own      |
| `same-folder`          | the crate stands in the folder of the package itself       |
| `registry-not-reached` | the registry did not answer                                |

## The list of a dependency

`list` names the list of [rattlebell.json](/docs/manifest) a package stands in: `dependencies`, `unsafeDependencies`, or `failedProofDependencies`. It stands in:

- each entry of `added` in the result of `bell add`;
- each entry of `dependencies` in the result of `bell ls`;
- each entry of `packages` in the result of `bell tree`, `null` for an indirect dependency;
- the result of `bell why`, `null` when the project does not list the package itself;
- each entry of `platform.unsafe` in the result of `bell install` and `bell update`, and under `install` in that of `bell add` and `bell remove`. `platform.unsafe` holds the packages of `unsafeDependencies` and of `failedProofDependencies`;
- each finding of the kind `waived` in the result of `bell audit`.

Where `isUnsafe` stands beside it, that is `true` for `unsafeDependencies` alone.

## The graph of a project

The result of [bell why](/docs/dependencies#why-a-package-is-in-the-graph) holds `chains`, ordered shortest first. Each link has the package `name` and its `locked` entry. With `--shortest`, the result also holds `shortestOnly` set to `true` and gives just the first chain. With `--limit`, the result includes the requested `limit` and a Boolean `hasMore`. It gives the first chains in the usual order and sets `hasMore` to `true` only if at least one further chain exists. In every mode, `chains` is empty for a locked package that no dependency leads to.

The result of [bell tree](/docs/dependencies#the-whole-tree) holds the entire selected graph even with `--depth`.

- `projectName`: the name of the project.
- `depth`: the number of levels `--depth` asks the text to draw, `null` without it.
- `packages` holds each package in the tree once, sorted by name. Each entry has its `name`, its `list`, and in `locked` its entry of [rattlebell.lock](/docs/lockfile), `null` when the lockfile holds none.
- `rootName` appears only when the call names a package. Then `packages` holds that package and everything below it. The `list` of each package still refers to the project manifest.
- `inverted` appears only with `--invert` and is `true`. Each entry then has `dependents`, the names of the packages in this project that depend on it, sorted by name. A non-null `list` means the project also depends on it directly.
- `dot` appears only with `--dot`. It holds the [Graphviz drawing](/docs/dependencies#draw-the-graph) as text, down to the requested depth.

Without a name the graph starts at the direct dependencies, the entries whose `list` is not `null`. In the forward direction it goes on to the names in `locked.dependencies`, and `packages` holds an entry for each of them. With `--invert`, start at `rootName` and follow `dependents` towards the project. The `locked` entries keep their original dependencies, including names outside the inverted tree.

```json
{
  "projectName": "my_app",
  "depth": null,
  "packages": [
    {
      "name": "itoa",
      "locked": {
        "source": "registry",
        "version": "0.4.0",
        "integrity": "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
        "dependencies": []
      },
      "list": null
    },
    {
      "name": "serde",
      "locked": {
        "source": "registry",
        "version": "1.2.3",
        "integrity": "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
        "dependencies": ["itoa"]
      },
      "list": "dependencies"
    }
  ]
}
```

## A change of the pin

The result of `bell toolchain install` lists what a [change of the pin](/docs/toolchains#a-change-of-the-pin) leaves without a known proof. Both lists are empty when the pin stays:

- `unproved`: each locked package that is not proved with the new release, with its `name`, its `version`, and a `reason` of a kind above, or of the kind `not-listed` or `unpublished` for a version its registry does not offer any more.
- `unchecked`: each locked package whose document did not load, with its `name` and the `error` of that load.

Beside them it names the `toolchain` it installed as the lockfile holds it, with its `compiler` and its integrities: with `--target aarch64-darwin` the one [for a Mac](/docs/lockfile#mactoolchain). `installed` is `false` when the store held it already, and `proofKit` is `null` without `--proof-kit`, else an object with an `installed` of its own. `writtenFileNames` lists the files of the project the command wrote, `rattlebell.json` and `rattlebell.lock` or none.

Each entry of `toolchains` in the result of `bell toolchain ls` holds the `pin`, the `compiler`, `installed`, the state of the `proofKit` as `none`, `not-installed`, or `installed`, the state of the `macToolchain`, the one of the same release [for a Mac](/docs/toolchains#toolchains-for-a-mac), in the same words, and `pinned`, which is `null` outside a project.

With [`bell toolchain ls --local`](/docs/toolchains#bell-toolchain-ls), the result holds `folders`, one entry per stored archive. Each names its `compiler` including the target, its `pin` (`null` for a compiler a project cannot pin), its `part` (`build` or `proof-kit`) and its `folderPath`. An unfinished download has `isPartial` set to `true`.

## Removing a toolchain

[bell toolchain remove](/docs/toolchains#bell-toolchain-remove) returns the `pin` and `target`, whether the call asked for `onlyProofKit` and whether it `isDryRun`. Its `folders` list names each removed folder by its `folderPath` and `part`, either `build` or `proof-kit`. A dry run lists the same folders and leaves them in place. The list is empty when there was nothing to remove.

## What an audit finds

The result of [bell audit](/docs/installing#bell-audit) holds:

- `projectName`: the name of the project.
- `findings`: what is known to be bad, after the fix where `--fix` made one.
- `unchecked`: each locked package whose document did not load, with its `name` and the `error` of that load.
- `unservedAdvisories`: the names of the packages whose registry [sends no advisories](/docs/advisories#a-registry-without-advisories), so one that reaches them is no finding.
- `failingSeverity`: the lowest severity of an advisory that ends the command with 2, the value of `--severity`, or `low` without it. `findings` holds the advisories below it too.
- `youngFixes`: the locked versions that [skipped the minimum release age](#fixes-that-skip-the-minimum-release-age) to close an advisory, after the fix where `--fix` made one. None of them is a finding for that.
- `fix`: what [`--fix`](#what-a-fix-of-the-advisories-did) did, `null` without the option.

A finding is one fact about one locked version, so a version that is yanked and waived gives two, and so does one that two advisories reach. Its `kind` says which fact, and some kinds have fields of their own:

- `advisory`: a security advisory reaches the version. `advisory` holds its `id`, its `severity`, its summary as the `message`, `fixed`, and `publishedAt`. `fixedReleaseAge` is `null` unless the minimum release age alone keeps `bell audit --fix` from a version no advisory reaches. Else it holds that `version`, its `wait` with `comesOfAgeAt` and `remainingMs`, in `youngVersions` what is too young, the version itself or others it needs, in the form of [`waitingFixes`](#fixes-that-skip-the-minimum-release-age), in `entries` what `minimumReleaseAgeExclude` needs to take it now, and in `steps` how to take it now, as an entry of [held](#what-a-fix-of-the-advisories-did) does. It is `null` too where the audit could not work out the fix, such as without the manifest of a path dependency; a notice then says why.
- `yanked`: the owner yanked the version. `yank` holds the `message` and the time as `yankedAt`.
- `unpublished`: the owner unpublished the version.
- `not-listed`: the registry does not list the version for its package.
- `not-accepted`: the platform holds the version back, and no entry of `rattlebell.json` lifts that. `reason` is of the kind `not-accepted`, `combinations-unlisted`, or `combination-missing`, as in [Versions held back](#versions-held-back); a refused proof is the kind `not-accepted` with the `state` `refused`.
- `waived`: an entry of `unsafeDependencies` or `failedProofDependencies` stands for the package. It holds the `list`, the `state`, the `platformRefusal`, and the `combinationRefusal`, as an entry of `platform.unsafe` does. Where both refusals are `null`, the entry is no longer needed.

More kinds can join, so let a script pass over a `kind` it does not know. Every finding holds these fields:

- `name` and `version`: the package and its locked version.
- `chain`: the shortest chain of dependencies from the project to the package, the first one `bell why` lists. Each link holds the `name` and, in `locked`, its entry of `rattlebell.lock`. It is empty when no dependency leads to the package any more.
- `fixCommands`: the commands that fix the finding, one or two, in the order to run them. An update can keep a yanked version; [bell audit](/docs/installing#bell-audit) says what to change then. The first package of the path it speaks of is `chain[0].name`. After `--fix`, the `steps` of the package in [`fix.held`](#what-a-fix-of-the-advisories-did) count for an `advisory` that is left, not its `fixCommands`, which name the fix that just ran.

```json
{
  "projectName": "app",
  "findings": [
    {
      "kind": "yanked",
      "name": "json",
      "version": "1.2.0",
      "yank": { "message": "Loses data on a full disk", "yankedAt": "2026-11-02T09:14:00.000Z" },
      "fixCommands": ["bell update json"],
      "chain": [
        {
          "name": "json",
          "locked": {
            "source": "registry",
            "version": "1.2.0",
            "integrity": "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
            "dependencies": []
          }
        }
      ]
    }
  ],
  "unchecked": [],
  "unservedAdvisories": [],
  "failingSeverity": "low",
  "youngFixes": [],
  "fix": null
}
```

The command has [exit statuses of its own](/docs/installing#bell-audit).

### What a fix of the advisories did

With [--fix](/docs/installing#bell-audit---fix), `fix` holds `capabilities`, the packages that [gained a capability](#gained-capabilities) by the fix, and three lists, all empty where no advisory reached a locked version:

- `changes`: each package that moved, with its `name` and a `kind`: `moved` with the `leftVersion` and the `tookVersion`, `added` with the `tookVersion`, or `removed` with the `leftVersion`. It is empty where the fix moved nothing and wrote nothing.
- `resolved`: each advisory the new lockfile is rid of, with the `name`, the `version` that was locked, and the `advisory`.
- `held`: each package the fix could not move to a fixed version, or moved to an older one meanwhile.

An entry of `held` holds:

- `name` and `lockedVersion`: the package and the version that was locked.
- `tookVersion`: the older version the fix moved it to meanwhile, `null` where it stays locked.
- `reason`: why no better version took its place, an object with a `kind`.
- `steps`: what to do about it, in the order to do it. A step of the kind `command` holds a `command`, and one of the kind `edit` a `text` that says what to change. It is empty where no change of the project helps, or the `waiver` of the reason alone does.

The kinds of `reason` are:

- `too-young`: the minimum release age alone holds the `version` back. `releaseAge` holds the `wait`, with `comesOfAgeAt` and `remainingMs`, in `youngVersions` what is too young, the version itself or others it needs, in the form of [`waitingFixes`](#fixes-that-skip-the-minimum-release-age), and the `entries` that `minimumReleaseAgeExclude` needs to take it now.
- `out-of-range`: ranges or overrides of the project keep the `version` out, and `rangeChanges` lists them. `releaseAge` is as above, and `null` where the age does not hold it back.
- `kept-out`: the ranges of other packages of the registry, listed in `requirements`, keep the `version` out, so only another version of those packages helps.
- `yanked`: every version without an advisory that comes into question is yanked. `versions` lists them.
- `not-accepted`: the platform holds back the `versions`, each with its `version` and its `reason`. `waiver` holds in `command` the call that takes one anyway, in `list` the list of `rattlebell.json` it writes to, and in `warningText` the sentence that leaves this to the user, so a script or an agent does not run it by itself. `version` is the one that `command` is about. `requirements` lists the ranges and overrides that keep this `version` out as well, and is empty where the waiver is enough.
- `none-published`: an advisory reaches every published version, or every newer one where the fix took an older version.
- `no-graph`: no set of versions that fit together was found with the `version`. `hasGivenUp` is `true` where the search stopped at its limit, so one may still exist.

An entry of `requirements` is one range that keeps the version out:

- `name` and `range`: the package it is on, and the range that counts.
- `overriddenRange`: the declared range where an override of the project stands in its place, else `null`.
- `requester`: what declares it, an object with a `kind`: `root` for the project itself, `path` for a path dependency, with its `name`, or `registry` for a package of the registry, with its `name` and `version`.

An entry of `rangeChanges` is one range the project has to change. `accepted` holds the `name` and the `version` it has to let in. Its `kind` is `override` for an entry of `overrides` in `rattlebell.json`, or `declared` for a range in a manifest. A `declared` one holds the `requirement`, with the `name`, the `declaredRange`, and the `requester` as above.

## What a package may do

The result of [bell capabilities](/docs/capabilities) holds:

- `projectName`: the name of the project.
- `packages`: the project first, then every package it depends on, sorted by name. Each entry has its `name`, its `version`, and its `source`: `project` for the project itself, `registry`, or `path` for a path dependency.
- `unread`: each package the compiler did not read, with its `name` and the `error`. Its capabilities are unknown.
- `unchecked`: each package whose document did not load, with its `name` and the `error` of that load, so nobody knows whether the registry accepted it.

Each entry of `packages` lists its own capabilities in `own`, and those of the packages below it in `throughDependencies`. Both hold the objects that [One object for each capability](/docs/capabilities#one-object-for-each-capability) describes, with two differences. `functions` holds every function with its whole name, so there is no `functionCount`. And a `present` entry of `throughDependencies` has no `unknownPackages`, since each package has an entry of its own here.

```json
{
  "projectName": "app",
  "packages": [
    {
      "name": "app",
      "version": "0.1.0",
      "source": "project",
      "own": [
        {
          "capability": "any-io",
          "state": "present",
          "functions": [{ "path": "app::main", "place": { "path": "src/main.rt", "line": 3, "column": 1 } }]
        },
        { "capability": "contract-io", "state": "unknown", "reason": "not-proved" },
        { "capability": "foreign-code", "state": "absent" }
      ],
      "throughDependencies": [
        { "capability": "any-io", "state": "unknown", "packages": ["json"] },
        { "capability": "contract-io", "state": "unknown", "packages": ["json"] },
        { "capability": "foreign-code", "state": "absent" }
      ]
    },
    {
      "name": "json",
      "version": "1.4.0",
      "source": "registry",
      "own": [
        { "capability": "any-io", "state": "unknown", "reason": "not-proved" },
        { "capability": "contract-io", "state": "unknown", "reason": "not-proved" },
        { "capability": "foreign-code", "state": "absent" }
      ],
      "throughDependencies": [
        { "capability": "any-io", "state": "absent" },
        { "capability": "contract-io", "state": "absent" },
        { "capability": "foreign-code", "state": "absent" }
      ]
    }
  ],
  "unread": [],
  "unchecked": []
}
```

### Gained capabilities

The results of `bell add` and of `bell update` and the [`fix`](#what-a-fix-of-the-advisories-did) of `bell audit --fix` hold `capabilities`, what the command [read of the changed packages](/docs/capabilities#the-warning-of-a-gained-capability):

- `gained`: each package that gained a capability, with its `name`, its `version`, and its `gains`, at least one. `previousVersion` is the version from before, and `null` for a package the project did not hold or held from a path; `isNew` is `true` only for one it did not hold.
- `unread`: each package the compiler did not read, with its `name` and the `error`. Nobody knows whether it gained a capability, so it never stands in `gained`. The command succeeds all the same.

A gain names its `capability`, and its `state` is `present` with the `functions`, or `unknown` with a `reason`, `incomplete-contract` or `not-proved`. `before` is the state from before, `absent` or `unknown`; a gain to `unknown` always comes from `absent`.

```json
{
  "capabilities": {
    "gained": [
      {
        "name": "json",
        "previousVersion": "1.4.0",
        "version": "1.5.0",
        "isNew": false,
        "gains": [
          {
            "capability": "any-io",
            "state": "present",
            "functions": [{ "path": "json::fetch", "place": { "path": "src/net.rt", "line": 3, "column": 1 } }],
            "before": "absent"
          }
        ]
      }
    ],
    "unread": []
  }
}
```

## What a fetch loaded

The result of [bell fetch](/docs/offline#bell-fetch) holds:

- `packages`: each package as the lockfile locks it, by its name.
- `downloaded`: the names of the packages this run downloaded; the store held the others.
- `yanks`, `deprecated`, `advisories`, `youngFixes`, and `platform`: what the result of `bell install` holds under the same names.
- `target` names the requested [target](/docs/offline#prepare-a-native-mac-build) when the command includes `--target`. Other runs omit it.
- `toolchain` describes the Linux toolchain of the pin, with the fields `toolchain`, `installed`, and `proofKit` of `bell toolchain install`. It is `null` for a project without a pin and with `--target aarch64-darwin`. `proofKit` is `null` where the lockfile locks none or the run used `--build-only`.
- `macToolchain` describes the build [for a Mac](/docs/lockfile#mactoolchain) in the same form. It is present for `--target aarch64-darwin` on any machine and by default on Apple silicon with a Mac lock. Otherwise it is `null`.
- `image`: the Docker image of the compiler, with its `reference` and whether this run pulled it as `isPulled`; `null` when the fetch skips Linux or needs no image.

With [`--packages-only`](/docs/offline#prepare-an-offline-install), `isPackagesOnly` is `true`. The fields `toolchain`, `macToolchain` and `image` are `null`. The result omits `target` and `isBuildOnly`.

With [`--build-only`](/docs/offline#prepare-for-offline-builds-and-tests), `isBuildOnly` is `true`. The nested `toolchain` still describes the full lock, including the integrity of any locked proof kit. The `proofKit` field reports only what the command asked for.

## What a build leaves

The result of `bell build` holds:

- With [`--check`](/docs/building#check-the-sources-without-building-a-program), `checkOnly` is `true`, `programs` is empty and `outputPath` is `null`. Other builds omit `checkOnly`.
- `programs` holds each program built with its `name` and its `outputPath`, the path of its file. It is also empty for a library without a program.
- With [`--bin`](/docs/building#build-one-program), `selectedProgram` names the program checked or built. If built, it is the one entry in `programs` and `outputPath` holds the path of its file.
- Without `--bin`, the result omits `selectedProgram`. Then `outputPath` is the path of the program `bell run` starts [without a name and without `--bin`](/docs/running#several-programs). It is `null` where `bell run` would ask for a name, and where the project has no program.
- `target`: the target of the build, `x86_64-linux` or `aarch64-darwin`.
- `compilerFolderPath` holds the absolute path of the [local compiler](/docs/building#with-a-compiler-from-a-folder) or `null` for the pinned toolchain.
- `isRunnableOnHost`: whether this machine runs the programs; absent where there is none.
- `assurance`: `tested-not-proved` for programs [for a Mac](/docs/building#build-natively-on-a-mac), which no proof covers, and `null` for those for x86-64 Linux, on which `bell check` gives the verdict; absent where there is no program.
- `name`: the name of the project.
- `mode`: `release` for a build with `--release`, else `development`; see [Development and release](/docs/building#development-and-release).
- `durationMs`: how long the compiler worked, in milliseconds, without a download of the toolchain before it.
- `functions`: the `total` of the functions of the build, and how many of them are `proved`, have a contract that no proof of this build covers (`contractWithoutProof`), have no contract (`withoutContract`), or are of another language (`foreign`). It is `null` when the compiler does not say so. `bell build` proves nothing, so `proved` is 0 also after a `bell check` that accepted every package.

## What a run leaves

With [`bell run --list`](/docs/running#listing-scripts-and-programs), `kind` is `list` and `exitStatus` is 0. The `source` is `project`, or `dependency` with `--package`. The result names the `package` by its crate name and gives its `version`. It lists the names of `scripts`, `programs` and direct `dependencies` in order by name. For a dependency, only `programs` can have entries.

```json
{
  "kind": "list",
  "source": "project",
  "package": "app",
  "version": "1.0.0",
  "scripts": ["dev", "serve"],
  "programs": ["app", "serve"],
  "dependencies": ["acme__http"],
  "exitStatus": 0
}
```

When `bell run` starts a script or program, its result holds:

- `kind`: `script` for a [script](/docs/running#scripts) of `rattlebell.json`, `program` for a program of the project, also where the call held no name, or `dependency-program` for a [program of a dependency](/docs/running#a-program-of-a-dependency).
- `name`: the name of the script or of the program.
- `package` and `version`, for a `dependency-program` alone: the dependency the program comes from, by the name of its crate, and its installed version.
- `mode`, for both kinds of program: which build it is, as in [What a build leaves](#what-a-build-leaves).
- `outputPath`, for both kinds of program: the path of the program.
- `exitStatus`: the status it ended with, 128 plus the number of the signal where one ended it.

```json
{ "kind": "script", "name": "dev", "exitStatus": 0 }
```

```json
{
  "kind": "dependency-program",
  "name": "serve",
  "package": "acme__http",
  "version": "1.2.0",
  "mode": "development",
  "outputPath": "/work/app/.rattlebell/build/dependency-programs/acme__http/serve",
  "exitStatus": 0
}
```

`--json` stands before the name, as in `bell run --json dev`, since everything behind the name goes to the script or the program.

The result of [bell x](/docs/published-programs) holds:

- `name` and `version`: the package and the version it took.
- `program`: the name of the program.
- `target`: the target of its file, `x86_64-linux` or `aarch64-darwin`.
- `route`: `native` where the machine started the program itself, and `container` where it ran [in Docker](/docs/published-programs#in-docker).
- `youngVersions`: the version and the packages below it that are younger than 72 hours, each with its `name`, its `version`, and its `publishedAt`; empty without a young one. Only `--allow-young` lets one in, or the advisory it closes.
- `youngFixes` and `waitingFixes`: the [fixes of advisories](#fixes-that-skip-the-minimum-release-age) that skipped the minimum release age and those that wait for it. `youngVersions` lists the first ones too.
- `origin`: `proved` for the file the registry serves, and `built` for a program a Mac with Apple silicon built from its source, which is tested, not proved.
- `compilerFolderPath` appears only for [a build with `--compiler`](/docs/published-programs#build-it-for-a-mac). It gives the absolute path of the folder.
- `integrity`: the SHA-256 of the file, written as in [rattlebell.lock](/docs/lockfile#integrity).
- `path`: where the file stands on this machine.
- `exitStatus`: the status the program ended with, as for `bell run`.

`--json` stands before the name of the package, since everything behind it goes to the program.

## What a test run leaves

Both `bell test` and `bell test --list` give the absolute path of the project in `projectFolder`. Older versions can omit this field. When the run saves a [JUnit report](/docs/testing#save-a-junit-report), the result gives its absolute path in `junitFile`.

The result of `bell test` holds the `counts` of the tests that passed, failed, and were left out, an entry in `tests` for each of them, and in `proof` what `bell` knows of a proof of the same sources. A test of an [internal crate](/docs/manifest#internal-crates) has the target `{ "kind": "internal-crate", "name": "codec" }`. [Testing](/docs/testing#the-json-result) lists the fields.

Both forms include `shard` when you [split test targets across jobs](/docs/testing#split-the-targets-across-jobs). Its `index` and `count` identify the job. `totalCount` counts groups across the project. `targets` lists the groups assigned to this job, including those without a match or skipped after a failure. The single `target` field is then `null`.

With `--fail-fast`, a run includes `failFast` set to `true`. After a test function fails, the compiler finishes its target and skips all later targets and examples. These contribute nothing to the counts, even to `leftOut`.

With `--release`, `release` is `true` for both runs and lists. With `--jobs`, `jobs` is the requested limit at each stage. With `--no-doc`, `skipExamples` is `true`. With `--skip`, `skipFilters` lists each exclusion in order. Excluded functions and documentation examples are absent from the selection. Each field is absent without its option.

With `bell test --list`, `listed` is `true`. Each entry in `tests` has only a `target` and a `name`. A list has no `counts` or `proof`.

## The kept programs

The results of the five commands that [keep programs as commands](/docs/published-programs#keep-a-program-as-a-command) describe a command in the same words:

- `name`: the name of the program, and so of its command.
- `path`: where the command stands.
- `origin`: `proved` or `built`, as for `bell x` in [What a run leaves](#what-a-run-leaves).
- `integrity`: the SHA-256 of the file, written as in [rattlebell.lock](/docs/lockfile#integrity).

With [`--compiler`](/docs/published-programs#kept-commands-need-no-docker), `compilerFolderPath` gives the absolute folder path for a package that used the local compiler or would use it in a preview. This field appears on the result of `bell add -g`, or on the individual package for `--from`, `bell update -g` and `bell outdated -g`. An unchanged command needs no build. The export never contains this path.

The result of `bell add -g` holds:

- `name` and `version`: the package and the version that is kept now.
- `outcome`: `added` for a package that was not kept before, `updated` for one that was and changed, or `unchanged`.
- `youngVersions`: as for `bell x` in [What a run leaves](#what-a-run-leaves), also for a version that was kept while it was young.
- `youngFixes` and `waitingFixes`: as for `bell x` too.
- `commands`: every command of the package that is kept now, sorted by name.
- `removedCommands`: the names of the commands it took away.
- `commandFolder`: the folder new commands go to.
- `isCommandFolderOnPath`: whether your `PATH` holds that folder.

```json
{
  "name": "ratwc",
  "version": "1.2.0",
  "outcome": "added",
  "youngVersions": [],
  "youngFixes": [],
  "waitingFixes": [],
  "commands": [
    {
      "name": "ratwc",
      "path": "/home/jane/.local/bin/ratwc",
      "origin": "proved",
      "integrity": "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="
    }
  ],
  "removedCommands": [],
  "commandFolder": "/home/jane/.local/bin",
  "isCommandFolderOnPath": true
}
```

The result of `bell update -g` holds `isDryRun`, `true` with `--dry-run`, and in `packages` an entry for each package, with its `name` and its `outcome`:

- `updated`: with the `previousVersion`, the `version`, the `commands`, and the `removedCommands`. Both versions are the same where only the versions of its dependencies or its programs changed.
- `unchanged`: with the `version` and the `commands`.
- `failed`: with the `error`, in the shape of [every error](/docs/errors#the-shape-of-an-error).

An `updated` and an `unchanged` entry also hold `youngFixes` and `waitingFixes`, the [fixes of advisories](#fixes-that-skip-the-minimum-release-age) among the versions the package is kept at and those that wait.

With `--dry-run`, the entries say in the same words what the update would leave, with these differences:

- Each command also holds its `change`: `added`, `updated`, `restored`, or `unchanged`; see [Published programs](/docs/published-programs#see-what-an-update-would-do).
- The `integrity` of a command is `null` for a program a Mac has yet to build, since nobody knows its file before.
- An `updated` entry also holds `needsConfirmation`: whether the update would ask a person before it brings code of the version. An update without a person at a terminal then needs `--yes`.

```json
{
  "isDryRun": true,
  "packages": [
    {
      "outcome": "updated",
      "name": "ratwc",
      "previousVersion": "1.2.0",
      "version": "1.3.0",
      "youngFixes": [],
      "waitingFixes": [],
      "commands": [
        {
          "name": "ratwc",
          "path": "/home/jane/.local/bin/ratwc",
          "origin": "proved",
          "integrity": "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
          "change": "updated"
        }
      ],
      "removedCommands": [],
      "needsConfirmation": true
    }
  ]
}
```

The result of `bell outdated -g` holds `checkedPackageCount`, how many kept packages it looked at, and in `packages` an entry for each that is not up to date, with its `name` and a `kind`:

- `outdated`: with
  - the `keptVersion`, and the `updateVersion` that `bell update -g` would leave the package at;
  - `hasUpdate`: whether that update would change anything, which it can at the same version too;
  - the `newestVersion`, and in `newestRefusal` why `bell` does not take it now, a `reason` as in [Versions held back](#versions-held-back). It is `null` where `newestVersion` is the `updateVersion`, and where `bell` finds no versions of its dependencies to take the newest one with;
  - the `commands` and the `removedCommands` as `bell update -g --dry-run` names them.
- `failed`: with the `keptVersion`, `null` where `bell` cannot read its record of the package, and the `error` the update would end with.

The result of `bell remove -g` holds in `packages` an entry for each package, with its `name`, the `removedCommands`, and in `leftPaths` the paths where something else stood in the place of a command, which `bell` left alone.

The result of `bell ls -g` holds the `commandFolder` and in `packages` an entry for each package, with its `name` and a `kind`:

- `kept`: with the `version`, the `registryUrl`, and the `commands`, each of which also holds its `state`: `linked`, `outdated`, `missing`, or `replaced`; see [Published programs](/docs/published-programs#keep-a-program-as-a-command).
- `broken`: with the `error` that says why `bell` cannot read its record of the package, or what stands at the place of a command.

### Export and restore of kept programs

`bell ls -g --export` writes JSON directly. With `--json` the same object stands in `result`. [The restore](/docs/published-programs#take-your-commands-to-another-machine) reads either form.

The export holds `formatVersion` 1 and `packages` in name order. Each package holds its `name`, `version`, `registryUrl`, and the following fields.

- `requestedPrograms` has `kind` `every` or `named`. A named selection also holds the requested `names`.
- `dependencies` maps each package below it to its version at the time the commands were kept.
- `programs` holds the `name`, `origin` and `integrity` of each command.

`bell add -g --from <file>` returns `commandFolder`, `isCommandFolderOnPath` and `packages` in file order. Each package has a `name`, `version` and `outcome`.

- `added`, `repaired` and `unchanged` hold the `commands`, `youngFixes` and `waitingFixes` as for `bell add -g`. Both lists of fixes are empty for `unchanged`, since `bell` asks the registry nothing about such a package. The boolean `dependenciesChanged` compares the versions below the package with the export. `changedProvedFiles` lists command names whose files are proved on both machines and have different hashes.
- `failed` holds the `error` for that package. One such failure sets the exit status to 1 with `ok` still true. A failure to read the export ends the whole call with `ok` false.

## The result of bell store ls

[bell store ls](/docs/installing#list-stored-packages) returns the selected package `name`, or `null` for all packages. Its `versions` lists the copies by package name, then version and integrity. An empty list is a successful result.

Each copy has a `name`, a `version`, an `integrity` and a `linkedProjectCount`. A folder of the earlier store layout has `null` for its integrity. Two archives of the same version count as two copies.

With `--projects`, `projectFolderPaths` gives the folders of the recorded projects that link to that copy, in code unit order. With `--size`, `sizeBytes` gives its size and `totalBytes` in the result gives the sum for all listed copies. Each of these fields is `null` without its option.

## The result of bell store verify

[bell store verify](/docs/installing#check-and-repair-stored-packages) returns `packages`, one entry per registry package checked. Each holds its locked `name`, `version` and `integrity`, along with two fields.

- `difference` is `null` for a match. Otherwise, `kind` is `missing`, `extra` or `changed` and `path` names the first difference relative to the package folder. A `null` path means the folder itself.
- `repaired` is `true` only if `--repair` replaced the stored copy. The difference describes what the check found before the repair.

An unrepaired difference gives exit status 1 with `ok: true`. A failure to download, check the integrity of a tarball or read the files gives `ok: false` with an error.

## The result of bell doctor

The result of [bell doctor](/docs/install-the-cli#look-for-problems-with-bell-doctor) holds `isHealthy`, the `bellVersion`, the `machine` with its `platform` and `arch` as Node.js names them, and three parts. `isHealthy` is `false` when the `state` of a part is `problem`. A part that could not be used or read then holds the `error`, in the shape of [every error](/docs/errors#the-shape-of-an-error).

- `compiler`: with the `state` `ok`, the `route` is `native` or `container`, and `note` says what would spare the machine Docker, or is `null`.
- `nativePrograms`: with the `state` `ok`, the `target` of the programs this machine runs without a container, and their `origin`, `proved` or `built`. With `unsupported`, the `reason` why there are none for it, and a `fix` or `null`.
- `keptPrograms`: the `commandFolder` and the `packages` as `bell ls -g` gives them, and beside them:
  - `pathFaults`: each kept command your `PATH` does not lead to, with its `name`, its `path`, and a `kind`: `folder-not-on-path`, `not-executable`, or `shadowed`, which also holds the `foundPath` of the command that runs in its place.
  - `unrecordedLinks`: the paths of the links `bell` made in the command folder that no readable record names.

With `--target`, the result names the `target` and checks the `compiler` for it. It omits `nativePrograms` and `keptPrograms`. A successful Mac check has the route `native`. The compiler check can fail even when the requested files are present.

With [`--target aarch64-darwin --compiler <folder>`](/docs/building#with-a-compiler-from-a-folder), `compiler` still reports on the host. A separate `localCompiler` has `state` set to `ok` with the absolute `folderPath` and the `compiler` identity declared by the folder, or `problem` with an `error`. The identity comes from `VERSION` and has no registry verification. A problem with either the host or the folder gives exit status 1. Adding `--project` checks the store for package files alone.

With [`--project --packages-only`](/docs/offline#prepare-an-offline-install), `isHealthy` depends on the project alone. The result omits `compiler`, `nativePrograms` and `keptPrograms`. When the project can be read, `project.isPackagesOnly` is `true`, `lockedToolchain` describes the lockfile, and only package documents and tarballs can appear in `missing`.

With [`--project`](/docs/offline#check-what-is-missing), a separate part, `project`, checks for the files that `bell fetch` brings. If the check fails, the part holds `state` set to `problem` and an `error`. Otherwise it holds the following fields.

- `state` is `ok` for an empty `missing` list and `problem` otherwise.
- `projectName` names the project and `registryPackages` counts the registry packages in its lockfile.
- `lockedToolchain` is `none`, `build` or `proof-kit`. The last includes the build. With `--target aarch64-darwin`, the selected lock is `build` even if the Linux toolchain has a proof kit. With `--build-only`, the project report adds `isBuildOnly` set to `true`. It describes the same lockfile, skips the proof kit in `missing` and includes `--build-only` in any `fetchCommand`.
- `asOf` is the time of the oldest saved answer read, or `null` if there was none.
- Each entry of `missing` has a `kind`. A `document` has a package `name`, a `tarball` also has a `version`, and the `toolchain-list` has no other fields. A `build` or `proof-kit` names the `compiler`, including its target. An `image` gives the Docker image `reference`.
- `fetchCommand` gives the command to run online for the missing files, or `null` when the list is empty.

## The answer for a package

Each entry of `packages` in the result of `bell check` and of `bell prove`, and in the `proof` of that of `bell test`, holds the `name`, the `version`, and the `answer`: a `state` of `accepted`, `refused`, `undecided`, or `uncheckable`, and a `cause` with a `kind`. The kinds and their fields stand in [The JSON result](/docs/checking#the-json-result) of a check. An [internal crate](/docs/manifest#internal-crates) has no entry of its own: its package answers for it, at places such as `crates/codec/src/lib.rt`.

The results of `bell check` and `bell prove` give the absolute folder of the project in `projectFolder`. In the last entry of `packages`, the path of a `place` is relative to that folder. For a dependency, the path is relative to the root of that dependency.

The result of `bell check` also names the `compiler` and, in `provenance`, what the answers were made with. That of `bell prove` names neither, since it gives no verdict.

### What is known of an open goal

In the result of `bell prove` alone, each entry of `goals` holds five more fields beside its `place`, its `functionName`, and its `message`:

- `brokenBy`: values for which everything known at the goal holds and the goal does not, or `null` when the toolchain names none, which says nothing about the goal. The [default tactic](/docs/proving#--default-tactic) finds them as it tries the goal, so a goal it does not try has `null`, as each one of a project without a default tactic. Its `values` hold at least one entry, each with a `value` and the `name` of a parameter, such as `a` or `balance.old`, of a variable of a loop, such as `now.i`, or of a step of the function. The toolchain names whole numbers alone, and only those it has such a name for. So more values can belong to them, and `null` can stand where the prover found some; `notes` may hold them in its own terms. Its `caveat` says why the values mean less than that, and is `null` when the toolchain names no reason. The values hint that the code, its contract, or an invariant lacks something; no run of the program needs to reach them.
- `facts`: what holds at the goal, so its proof may use it, each with a `name` and a `text`. Two facts can have the same name.
- `givens`: what the proof of the function takes from `proofs/Invariants.antt`, such as the invariant of a loop, each with a `name` and the `type` it has to have. A given is no fact, and does not say whether you wrote it yet.
- `notes`: what the prover said of its attempt, in its own terms and in no fixed form.
- `pastes`: texts for the proofs of the package, each with a `purpose`, a `destination`, and the `text`.

```json
{
  "place": { "path": "src/lib.rt", "line": 4, "column": 5 },
  "functionName": "midpoint",
  "message": "overflow_add-result : (args.a + args.b) < (2 ^ 32)",
  "brokenBy": {
    "values": [
      { "name": "a", "value": "2147483648" },
      { "name": "b", "value": "2147483648" }
    ],
    "caveat": null
  },
  "facts": [{ "name": "requires", "text": "⟦a ≤ b⟧ where a = args.a, b = args.b" }],
  "givens": [],
  "notes": ["does not hold"],
  "pastes": []
}
```

This example is shortened: the run names more facts and notes, and a paste.

The `purpose` of a paste says what its text is:

- `answer`: a file with its header that states the answer to the goal, with a tactic to start from. Nothing says that the tactic proves the goal.
- `default-tactic`: one line to add to the file.
- `invariants`: a file with its header, and `..` in each place where you have to write.
- `other`: a text of which `bell` knows nothing more.

The `destination` of a paste is a `path` relative to the folder of the package, without a slash at its end, and its `kind`: `file` for that file, or `folder` where any module in the folder will do. For a [program below `bins/`](/docs/manifest#programs) it starts with `bins/<program>/`, and for an [internal crate](/docs/manifest#internal-crates) with `crates/<name>/`.

An `answer` is whole as a new `proofs/Lib.antt`. When that file exists, there are two ways:

- Give the answer a file of its own, such as `proofs/Answers.antt`: write `mod Answers` in place of `mod proofs` in the text, and add the line `pub mod Answers` to `proofs/Lib.antt`. The compiler rejects a file no such line names.
- Add the text to `proofs/Lib.antt`: its header, the lines up to `mod proofs … where`, at the top, unless the file starts with one, and the rest at the end. A file with the line of a `default-tactic` alone has no header and needs none until it holds an answer.

`null` and an empty list mean that the toolchain names none. The compiler prints an `answer` for one goal of a function at a time, so the `pastes` of its other goals hold none and can be empty.

A field is absent for one reason alone: the toolchain did not give it in a form this `bell` knows. `facts` and `givens` come from one list of the toolchain, so they are absent together. The goal and its other fields stand all the same.

## What a lint run finds

The result of `bell lint` holds the `projectName`, the `projectFolder`, and the `lints`, those of a contract first. The option `--allow-code-warnings` adds `allowCodeWarnings` set to `true` and keeps all the lints. With [`--sarif`](/docs/linting#save-a-sarif-report), `sarifFile` holds the absolute path of the report. [The JSON result](/docs/linting#the-json-result) of the command explains their fields. A newer compiler can bring more lints, so let a script pass over a `name` it does not know.

## What contract strength measures

[bell strength](/docs/contract-strength) returns the `projectName`, the absolute `projectFolder` and an array of `functions`. With `--fail-on-loose` it adds `failOnLoose: true`. With [`--sarif`](/docs/contract-strength#save-a-sarif-report), `sarifFile` holds the absolute path of the report. A status of `2` or `3` still gives the full result.

Each function has a `name`, a `place` relative to the project, a `total` flag and a `markedLoose` reason or `null`. The compiler gives a line alone, so the column is `1`. A `fixed` verdict needs no more fields. An `open` verdict gives the compiler's `reason`. A `loose` verdict gives a `witness` with the inputs and two outcomes as text. For a function without arguments, `inputs` is the empty string.

```json
{
  "name": "positive",
  "place": { "path": "src/lib.rt", "line": 1, "column": 1 },
  "total": false,
  "markedLoose": null,
  "verdict": "loose",
  "witness": { "inputs": "v = 0", "first": "result = 1", "second": "result = 0" }
}
```

## What a mutation run finds

With [`bell mutate --list`](/docs/mutating#preview-the-changes) the result has `listed` set to `true`, the project `name`, `version`, `projectFolder`, `unmutatedFunctions` and an `availableCount` of all changes before `--max-mutants`. Its `mutants` are just the chosen changes, in the order the command selects them. Each has the fields below except `outcome`. The list omits `stoppedBy` and `failsOnSurvivors`.

With [`--kind`](/docs/mutating#choose-the-kinds-of-changes), the list and the run both add `kinds`, each requested kind once in the order of the call. Only those kinds enter `mutants`, `availableCount` and the shard counts. The filter leaves `unmutatedFunctions` unchanged.

With [`--shard`](/docs/mutating#split-a-run-across-jobs), the list and the run both add a `shard` with its `index` starting at 1, the `count` of shards and the `totalCount` of changes across all shards before any limit. Only changes assigned to this shard enter `mutants` and the list's `availableCount`. The same `unmutatedFunctions` appear in each shard.

The result of [bell mutate](/docs/mutating) without `--list` holds:

- `name` and `version`: those of the project.
- `projectFolder` is the absolute folder of the original project. Resolve the paths of proposed changes against this folder.
- `mutants`: every change of the selected functions, in the order of the source, also those the run did not try. Each holds:
  - `functionPath`: the function, by its whole path.
  - `place`: the `path`, the `line`, and the `column` where the change starts.
  - `kind`: `comparison`, `arithmetic`, `constant`, `condition`, `statement`, or `result`; see [What it changes](/docs/mutating#what-it-changes).
  - `original` and `replacement`: the text of the source, and what took its place.
  - `outcome`: `null` for a change left untried, else an object with a `state`: `caught`, with the `message` that refused it and its `place` or `null`; `survived`; `not-compiled`, with a `message`; or `undecided`, with a `message`.
- `unmutatedFunctions`: the selected functions without a change, each with its `path`, its `place`, and a `reason`: `no-contract`, `no-body`, `unreadable-body`, or `no-mutant`; see [Functions it leaves out](/docs/mutating#functions-it-leaves-out).
- `stoppedBy`: what left changes untried, `max-mutants`, `timeout`, or `interrupt`, and `null` when each was tried.
- `failsOnSurvivors`: whether the call held `--fail-on-survivors`.
- `sarifFile` gives the absolute path of the saved report when you pass [`--sarif`](/docs/mutating#save-a-sarif-report).

```json
{
  "name": "codec",
  "version": "1.0.0",
  "mutants": [
    {
      "functionPath": "codec::encode_with",
      "kind": "arithmetic",
      "place": { "path": "src/codec.rt", "line": 60, "column": 44 },
      "original": "*",
      "replacement": "/",
      "outcome": { "state": "survived" }
    }
  ],
  "unmutatedFunctions": [
    {
      "path": "codec::version",
      "place": { "path": "src/codec.rt", "line": 12, "column": 1 },
      "reason": "no-contract"
    }
  ],
  "stoppedBy": null,
  "failsOnSurvivors": false
}
```

## The result of bell pack

[bell pack](/docs/publishing#pack-the-package-into-a-file) gives the package's `name`, `version`, `integrity`, `sizeBytes` and `entryPaths`. The archive has a `fileName`, such as `acme__http-1.2.0.tgz`, and an absolute `filePath`. With `--output-dir`, `outputDirectory` gives the absolute path of the chosen folder.

With [bell pack --verify](/docs/publishing#compare-a-saved-tarball), `fileName` and `filePath` identify the existing file. The result adds `verification` with that file's `fileIntegrity` and a boolean `matches`. The top-level `integrity`, `sizeBytes` and `entryPaths` always describe the current project as it would be packed. A difference gives `ok` set to `true`, `matches` set to `false` and exit status 2.

## The result of bell publish

The result holds `name`, `version`, `integrity`, `sizeBytes`, `isDryRun` and `visibility`. A dry run lists `entryPaths`. A publication gives `publishedAt`.

The `visibility` of a publication is `public` or `private`, as the version was published. A dry run asks no registry, so it gives what [`--private` or `--public`](/docs/publishing#publish-a-private-package) asks for, or `null` without either.

With [bell publish --wait](/docs/publishing#wait-for-the-platform-check), a publication also gives `platformCheck`. Its `infoCommand` names the same version and registry for a later lookup. Its `state` is the [state of the check](/docs/platform-checks#the-states) once it leaves `pending`, or one of the following.

- `timed-out` means the ten minutes elapsed without an answer.
- `unavailable` means the lookup failed. The same object holds the `error`.
- `unpublished` means the version has since been withdrawn.
- `mismatch` means the receipt or package document reports a different package, version or archive hash.

After publication, `ok` is `true` even if the check fails. The exit status is 0 for `accepted` and 2 for every other outcome of the wait.

## What a comparison of contracts finds

With [`--sarif`](/docs/comparing-contracts#save-a-sarif-report), either result of `bell diff` includes the absolute path of the saved report in `sarifFile`. Without the option the field is absent.

The result of [bell diff](/docs/comparing-contracts) has a `kind`. `no-published-version` stands for a project with nothing to compare with, and holds its `name` and its `version` alone. `compared` holds:

- `name`: the package.
- `before` and `after`: the two versions, each with its `version`, the `compiler` that read it, and its `origin`: `registry` for a version whose [contracts document](/docs/contracts-document) the registry holds, `version-build` for one this machine built from the published source, and `project-build` for the project.
- `changes`: every change, the ones that ask for the most care first. Each holds:
  - `subject`: `function` or `type`.
  - `path`: its path in the later version, or in the earlier one for what is gone.
  - `beforePlace` and `afterPlace` locate the declaration in each version. Each holds its source `path` relative to the package, `line` and `column` counting from 1. An addition has `beforePlace` set to `null`, a removal `afterPlace` set to `null`.
  - `tier`: `breaking`, `weaker`, `unknown`, `note`, or `added`, which are [the five groups](/docs/comparing-contracts#read-the-output) in their order.
  - `detail`: what changed, by its `kind`; see below.
  - `canStemFromCompilers`: `true` where two compilers read the versions and no text of the source shows the change.
- `unchangedFunctionCount` and `unchangedTypeCount`: how many functions and types of both versions did not change.
- `projectFolders` appears when the later version is the project. Its `after` is the absolute folder of the current project. Its `before` is the absolute folder you named with [`--against`](/docs/comparing-contracts#compare-two-checkouts), or `null` for a published base.
- `versionRaise` is `null` for two published versions, two local checkouts or a [specific release](/docs/comparing-contracts#compare-with-a-specific-release) chosen with `--against-version`. When `bell diff` picks the newest published version for a project, `least` is what the changes ask for where each unknown one harms no caller, and `most` where each breaks one. Both hold the `level`, `major`, `minor`, or `patch`; the `version` it leads to from the published one, or `null` past the largest number a version holds; and `isReached`, whether the version of the project is there already.
- `failsOnWeaker`: whether the call held `--fail-on-weaker`.

The `kind` of a `detail` is one of these:

- `added` and `removed`: the function or the type itself. An added function also holds `isInKnownTrait`, which is `true` where a trait of both versions declares it, so that whoever implements the trait may have to write it.
- `generics-renamed`: its parameters have other names, in `renames` with `before` and `after`. `pathBefore` is its path in the earlier version.
- `part-added`, `part-removed`, and `part-changed`: one part of it. `part` holds the `kind` of the part, such as `signature`, `bound`, `clause`, `field`, or `variant`, and its `name` or `null`. `before` and `after` are its texts, `null` where the kind says it all. The `reading` of a changed one is `written`, or `resolved` where the source says the same and a name in it stands for something else.
- `promise-changed`: a `promise`, `termination`, `io`, or `body`, went from the step `before` to the step `after`.
- `contract-unread`: the contract of the function could not be read whole in one of the versions, so its clauses are not compared.

```json
{
  "kind": "compared",
  "name": "acme__slots",
  "before": {
    "version": "1.0.0",
    "compiler": {
      "distribution": "rattle-foundation",
      "version": "0.1.0-preview.4",
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "target": "x86_64-linux"
    },
    "origin": "version-build"
  },
  "after": {
    "version": "1.0.1",
    "compiler": {
      "distribution": "rattle-foundation",
      "version": "0.1.0-preview.4",
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "target": "x86_64-linux"
    },
    "origin": "project-build"
  },
  "changes": [
    {
      "subject": "function",
      "path": "acme__slots::put",
      "beforePlace": { "path": "src/lib.rt", "line": 7, "column": 8 },
      "afterPlace": { "path": "src/lib.rt", "line": 12, "column": 8 },
      "tier": "weaker",
      "detail": {
        "kind": "part-added",
        "part": { "kind": "clause", "name": "requires" },
        "after": "slot < 8"
      },
      "canStemFromCompilers": false
    }
  ],
  "unchangedFunctionCount": 11,
  "unchangedTypeCount": 1,
  "versionRaise": {
    "least": { "level": "major", "version": "2.0.0", "isReached": false },
    "most": { "level": "major", "version": "2.0.0", "isReached": false }
  },
  "failsOnWeaker": false
}
```

A newer `bell` can tell more kinds apart, so let a script pass over a `kind` it does not know.

### The contracts of an update

The result of [bell update](/docs/installing#contracts-that-got-weaker) holds in `contracts` what the comparison says of each package that moved, also with `--dry-run`. Its `packages` hold one entry for each, sorted by name, also for one whose contracts did not change:

- `name`, `previousVersion`, and `version`: the package, the version it left, and the one it took.
- `comparison`: its `kind` is `compared` or `not-compared`.
- `diffCommand`: the call of [bell diff](/docs/comparing-contracts) for the two versions.

One that is `compared` holds `before`, `after`, `changes`, `unchangedFunctionCount`, and `unchangedTypeCount`, as the result of `bell diff` does. All five tiers stand in `changes`, so a script picks those it asks for: `breaking`, `weaker`, and `unknown` are the ones the report lists.

One that is `not-compared` tells nothing about its contracts, so never read it as unchanged. It holds:

- `versionWithoutContracts`: the version whose contracts this run did not get, the earlier one where it got neither.
- `cause`: `offline` for a run that asked nobody, `pending` for a document that is on its way, `none` where the registry has none, `not-found` where it does not know the version, or `request-failed` where it did not answer.
- `reason` and `fix`: two texts for a person, why there is no comparison and what to run.

`heldBack` is `null` without [`--no-weaker-contracts`](/docs/installing#take-no-weaker-contract). With it, it lists each package the option kept from the version the update would take, mostly a newer one, and is empty where it kept none:

- `name`, `lockedVersion`, `tookVersion`, and `heldBackVersion`: the package, the version the lockfile held before, the one the update took, and the one it takes without the option.
- `causes`: the versions left out that keep it back, at least one, each in the form of an entry of `packages`. One of another `name` means that this package has to move with the one held back. Where the locked version of a package could not be compared, one entry stands for all of its versions.
- `isCauseKnown`: `false` where nothing tells which version left out keeps the package back. Then `causes` holds every version left out, and the first command `bell` tries for `updateCommand` names the package of each.
- `fixedAdvisories`: the [security advisories](#security-advisories) the update fixes without the option and leaves with it. Each stands with the `name` and `version` it reaches and the `advisory` itself. The `name` can be another package, one that `heldBackVersion` drops or moves. An advisory stands at one entry of `heldBack`, or at each where nothing ties it to one.
- `updateCommand`: a command that takes `heldBackVersion` on the project `updateCommandProject` names.
- `updateCommandProject`: `updated` for the project the update leaves, against which `bell` tried the command. `previous` for the project from before the update, where no command that `bell` tried takes the version on the updated one. Then `updateCommand` is the call you made, without `--no-weaker-contracts`, `--dry-run` and `--check`.

```json
{
  "contracts": { "packages": [] },
  "heldBack": [
    {
      "name": "json",
      "lockedVersion": "1.0.0",
      "tookVersion": "1.0.0",
      "heldBackVersion": "1.1.0",
      "causes": [
        {
          "name": "json",
          "previousVersion": "1.0.0",
          "version": "1.1.0",
          "comparison": {
            "kind": "not-compared",
            "reason": "The registry has not made the contracts of json 1.1.0 yet.",
            "versionWithoutContracts": "1.1.0",
            "cause": "pending",
            "fix": "Run `bell diff json@1.0.0 json@1.1.0`, which builds the contracts the registry lacks."
          },
          "diffCommand": "bell diff json@1.0.0 json@1.1.0"
        }
      ],
      "isCauseKnown": true,
      "fixedAdvisories": [],
      "updateCommand": "bell update json",
      "updateCommandProject": "updated"
    }
  ]
}
```

## What a package offers

The result of [bell docs](/docs/documenting) holds:

- `document`: the [contracts document](/docs/contracts-document#the-fields-of-the-document), whose page explains each of its fields. The `state` of the route is not among them.
- `origin`: `registry` for the document of the registry, `version-build` for one this machine built from the published source, and `project-build` for one it built through the project, of the project itself or of a package it has installed. In a built one every function has empty `findings`, since [nobody was asked](/docs/documenting#where-the-document-comes-from).
- `path`: the path of the call, `null` without one. `document` then holds only what the path names, with everything below it.
- `file`: the absolute path of the file `--format` wrote, in the chosen folder with `--output-dir`. Without `--format` it is `null`.

With [`bell docs --list`](/docs/documenting#list-the-paths), the result keeps `origin` and `path`. In place of `document` and `file`, it holds the document's `name`, `version` and `compiler`, and an array `entries`. Each entry has a `kind` of `module`, `type`, `trait` or `function` and a `path` that selects it, such as `acme__shapes::Square::width`. An empty list is a success.

With [`bell docs --contract-coverage`](/docs/documenting#check-contract-coverage), the result keeps `origin`, `path`, `name`, `version` and `compiler` as for `--list`. It includes two fields in place of `entries`.

- `coverage` counts public functions. Its `total` is the sum of `withClauses`, `withoutClauses` and `incomplete`. An incomplete contract counts only in `incomplete`, even when the document holds some clauses.
- `gaps` lists each function without clauses or with an incomplete contract in document order. Each has the function's `path`, `compilerPath`, declaration `place` and a `reason` of `no-clauses` or `incomplete`.

For the project itself, `projectFolder` gives the absolute folder for declaration paths. Other packages omit it, including a dependency with `origin` set to `project-build`. With [`--sarif`](/docs/documenting#save-a-sarif-report), `sarifFile` gives the absolute path of the saved report.

With `--fail-on-missing`, the result also holds `failOnMissing` set to `true`. A status of `2` or `3` keeps `ok` set to `true`.

## Found functions

The result of [bell functions](/docs/finding-packages#bell-functions) for `bell functions closest --returns "Option<usize>"`, with one of the seven findings:

```json
{
  "ok": true,
  "result": {
    "query": "closest",
    "takes": null,
    "returns": "option<usize>",
    "within": "function",
    "functions": [
      {
        "compilerPath": "levenshtein::closest",
        "path": "levenshtein::closest",
        "name": "closest",
        "place": { "path": "src/lib.rt", "line": 94, "column": 1 },
        "signature": "pub fn closest(word: &str, choices: &[&str], limit: usize) -> Option<usize>",
        "docComment": "Which of the choices is the closest to the word, if one is at most `limit` edits away. The first wins a tie.",
        "isComplete": true,
        "package": {
          "name": "levenshtein",
          "latestVersion": "0.1.1",
          "latestVersionCheckState": "accepted",
          "isLatestVersionDeprecated": false
        },
        "version": "0.1.1",
        "contract": {
          "standing": "proved",
          "clauseCount": 2,
          "clauses": [
            {
              "keyword": "ensures",
              "name": null,
              "text": "result ≡ specs.closest limit (specs.distances (specs.characters word.now) choices.now)"
            },
            {
              "keyword": "ensures",
              "name": "is_closest",
              "text": "specs.IsClosest limit (specs.distances (specs.characters word.now) choices.now) result"
            }
          ]
        },
        "findings": [{ "claim": "result-determined", "state": "proved" }]
      }
    ],
    "hasMoreFunctions": false,
    "isPartial": false
  }
}
```

- `query`, `takes`, and `returns`: what you asked for, in the form the registry compares, each `null` where the call left it out. A type ends where its first `_` stood.
- `within`: `function` or `clause`.
- `functions`: the closest match first. `compilerPath`, `path`, `name`, `place`, `signature`, `docComment`, and `isComplete` are the fields of a function in the [contracts document](/docs/contracts-document#a-function). A long text is cut and ends in an ellipsis.
  - `package`: the name of the package with its newest version that is published and not yanked, the [state of the platform check](/docs/platform-checks#the-states) of that version, and whether its owner deprecated it. `version` is the one the function was read from, which can be older.
  - `contract`: its `standing` is `none` for a function without a clause, and the object then holds nothing else. It is `proved` where Rattle proved every clause, `declared` for a function of a trait, whose clauses Rattle proves for each implementation, and `on-trust` where the body is of another language, so nobody proved the clauses. `clauseCount` counts all clauses, and `clauses` holds at most three of them.
  - `findings`: what Rattle proved or refuted of the function, without a counterexample; see [the findings](/docs/contracts-document#the-findings).
- `hasMoreFunctions`: whether more functions match than `functions` holds. It is also `true` where the list holds the 220 matches the registry offers at most, since more can match then.
- `isPartial`: whether something you asked for stands in more places than one search reads, so that a match can be missing.

## What a bisect finds

The result of [bell bisect](/docs/finding-a-broken-update) holds:

- `compiler`: the release of Rattle that made every proof.
- `earlier`: where the earlier lockfile comes from, by its `kind`: `commit`, with the full id in `commit`, or `file`, with the absolute `path`.
- `replacedStarts`: the packages that could not start at the version of the earlier lockfile, also those that the current one lacks. Each holds its `name`, that `earlierVersion`, the `startVersion` it took instead, and the `refusal`, a [reason](#versions-held-back) that keeps the earlier version out, or `null` where only the ranges of the packages, or the versions the platform accepted together, do.
- `states`: every set of versions that was tried, in that order. Its `versions` list each package that moved and that the set holds, with its `name` and its `version`; where `bell` found no versions that fit together, they list every package that moved. A package that is new in the project does not stand there, only in the `culprits` where it can be at fault. Its `kind` is one of these:
  - `proved`: a proof ran. `answer` is `accepted`, `refused`, `undecided`, or `uncheckable`, and `unproved` lists [the answer](#the-answer-for-a-package) for each package that is not accepted.
  - `not-proved`: no proof ran to an answer. `reason` says why, as a sentence.
- `outcome`: what the run found, by its `kind`; see below.

The `kind` of the `outcome` is one of these:

- `nothing-broken`: the project proves as it stands.
- `found`: an update broke the proof; its fields stand below.
- `project`: no update is at fault. `hasMovedPackages` is `true` where the project is refused with the earlier versions too, and `false` where no package moved.
- `current-unanswered` and `earlier-unanswered`: the proof with the current versions, or with the earlier ones, gave no answer.
- `earlier-unreachable`: the project is refused at the start, and `replacedStarts` names packages that could not start at their earlier version.
- `packages-unanswered`: the proofs that would name the package gave no answer. `names` lists those it can still be.
- `interrupted`: Ctrl-C ended the run.

An `outcome` of the kind `found` holds:

- `culprits`: what broke the proof. Several entries fail only together. Each holds:
  - `packages`: one package, or several that no proof told apart, each with its `name`, its `lastGoodVersion`, its `firstBadVersion`, and the `comparison` of the two. Each `lastGoodVersion` is the last one a proof accepted, for several packages not always in one proof. A `comparison` of the kind `compared` holds `before`, `after`, `changes`, `unchangedFunctionCount`, and `unchangedTypeCount`, as [a comparison of contracts](#what-a-comparison-of-contracts-finds) does. One of the kind `not-compared` holds the `reason`, a sentence.
  - `broughtAlong`: each further package that came into the project with the `packages`, whether it moved, is new, or stands at one version in both lockfiles, with its `name` and its `version`. It can be at fault as well, and has no last good version, since no proof without the `packages` accepted any version of it.
  - `unproved`: the answer for each package that is not accepted with the first bad version.
  - `leftOut`: the versions between the last good and the first bad one that say nothing, each with its `name`, its `version`, and a `reason`. Any of them can be the first bad one. They are of packages that moved; for any other one, nobody looked for versions between. The `reason` is one that [holds a version back](#versions-held-back), or of one of these kinds:
    - `unanswered`: its proof gave no answer, or an error ended the search for versions that fit beside it. `text` says why.
    - `passed-over`: it was not tried, since no versions of the packages it has to fit together with were found beside it.
    - `not-held`: it was not tried, since the last set of versions that proves does not hold its package.
- `openPartners`: the names of packages of which one more may belong to the culprits, since the proofs that would tell gave no answer. It lists none that a culprit names already, and is empty where that is settled.
- `restore`: the way back, by its `kind`:
  - `command`: the `command` to run. `addsDependencies` names the packages it makes direct dependencies of the project, and `movesAlong` lists what it moves beside the packages it names, each with its `name` and a `kind`: `moved`, with `leftVersion` and `tookVersion`; `added`, with `tookVersion`; or `removed`, with `leftVersion`.
  - `none`: `bell` found no call of `bell add` that brings the project back. The `refusal` says why: a reason that holds the version back, or the kind `no-graph` where no call it tried leads to versions that fit together and that a proof accepted, or `gave-up` where the search for them ended without an answer.
  - `unsettled`: an error or Ctrl-C came before the way back was known. `reason` says so, as a sentence.

Beside the kinds under [Versions held back](#versions-held-back), a reason here can be of the kind `yanked`, `unpublished`, or `not-listed`, for a version the registry does not list. None of these has a further field.

```json
{
  "compiler": {
    "distribution": "rattle-foundation",
    "version": "0.1.0-preview.4",
    "commit": "0123456789abcdef0123456789abcdef01234567",
    "target": "x86_64-linux"
  },
  "earlier": { "kind": "commit", "commit": "89abcdef0123456789abcdef0123456789abcdef" },
  "replacedStarts": [],
  "states": [
    {
      "kind": "proved",
      "versions": [
        { "name": "bells", "version": "1.0.0" },
        { "name": "echoes", "version": "1.0.0" },
        { "name": "greeting", "version": "1.0.0" }
      ],
      "answer": "accepted",
      "unproved": []
    }
  ],
  "outcome": {
    "kind": "found",
    "culprits": [
      {
        "packages": [
          {
            "name": "greeting",
            "lastGoodVersion": "1.1.0",
            "firstBadVersion": "1.2.0",
            "comparison": {
              "kind": "compared",
              "before": {
                "version": "1.1.0",
                "compiler": {
                  "distribution": "rattle-foundation",
                  "version": "0.1.0-preview.4",
                  "commit": "0123456789abcdef0123456789abcdef01234567",
                  "target": "x86_64-linux"
                },
                "origin": "version-build"
              },
              "after": {
                "version": "1.2.0",
                "compiler": {
                  "distribution": "rattle-foundation",
                  "version": "0.1.0-preview.4",
                  "commit": "0123456789abcdef0123456789abcdef01234567",
                  "target": "x86_64-linux"
                },
                "origin": "version-build"
              },
              "changes": [
                {
                  "subject": "function",
                  "path": "greeting::greeting_volume",
                  "tier": "unknown",
                  "detail": {
                    "kind": "part-changed",
                    "part": { "kind": "clause", "name": "ensures" },
                    "reading": "written",
                    "before": "result ≡ 1",
                    "after": "result < 3"
                  },
                  "canStemFromCompilers": false
                }
              ],
              "unchangedFunctionCount": 0,
              "unchangedTypeCount": 0
            }
          }
        ],
        "broughtAlong": [],
        "unproved": [
          {
            "name": "town_crier",
            "version": "1.0.0",
            "answer": {
              "state": "refused",
              "cause": {
                "kind": "goals-unproved",
                "goals": [
                  {
                    "place": { "path": "src/lib.rt", "line": 8, "column": 5 },
                    "functionName": "morning_volume",
                    "message": "returns : ⟦result ≡ 2⟧ where result = echo_volume.result + 1"
                  }
                ],
                "goalCount": 1
              }
            }
          }
        ],
        "leftOut": []
      }
    ],
    "openPartners": [],
    "restore": {
      "kind": "command",
      "command": "bell add greeting@1.1.0",
      "addsDependencies": [],
      "movesAlong": []
    }
  }
}
```

This example is shortened: `states` holds an entry for each set of versions, 6 in this run, and `unproved` also names `bells`, `echoes`, and `greeting`, each `undecided` with a cause of the kind `not-reached`, since the proof ended before it decided them.

A newer `bell` can tell more kinds apart here too, so let a script pass over a `kind` it does not know.

## Exit status

| Status | Outcome     |
| ------ | ----------- |
| `0`    | `ok: true`  |
| `1`    | `ok: false` |

A run that stops on a fault of `bell` itself, a bug, prints no outcome. Treat a run without an outcome line on stdout as failed.

Some commands have statuses of their own: [bell test](/docs/testing#exit-status), [bell check](/docs/checking#exit-status), [bell prove](/docs/proving#exit-status), [bell fmt](/docs/formatting#exit-status), [bell lint](/docs/linting#exit-status), [bell mutate](/docs/mutating#exit-status), [bell strength](/docs/contract-strength#exit-status), [bell diff](/docs/comparing-contracts#exit-status), [bell docs](/docs/documenting#check-contract-coverage), [bell bisect](/docs/finding-a-broken-update#exit-status), and [bell audit](/docs/installing#bell-audit). Such a status stands for what the command found. The command then prints `ok: true` and its result; `ok: false` stands for an error of the command alone.

[bell update --check](#changes-of-ranges) exits with 2 and `ok: true` when `wouldChangeLockfile` is `true` or `rangeChanges` holds an entry.

[bell pack --verify](#the-result-of-bell-pack) exits with 2 and `ok: true` when the saved file differs from the current package.

[bell publish --wait](#the-result-of-bell-publish) exits with 2 and `ok: true` after publication if it could not confirm acceptance.

`bell update -g` exits with 1 when a package failed, and prints `ok: true` and the outcome of every package. With `--dry-run` it does so when a package would fail, and `bell outdated -g` does the same. An error that ends the whole command, such as `kept-programs-busy`, prints `ok: false`.

`bell doctor` exits with 1 when it finds a problem, and prints `ok: true` and its result.

`bell store verify` does the same for [differences left unrepaired](#the-result-of-bell-store-verify).

`bell run` and `bell x` exit with the status of the program or the script they started, and print `ok: true` whatever that status is; see [Running](/docs/running#streams-signals-and-the-exit-status).
