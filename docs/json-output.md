# JSON output

This page explains the contract of `--json` for a script or an AI agent: which line goes where, every kind of event, the outcome, and the exit status.

## Turn it on

`--json` is a global option: it works with every command, before the command or after it.

```sh
bell --json install
bell install --json
```

## Where each line goes

With `--json`, `bell` writes two streams:

- **stdout** holds the outcome alone: one line of JSON, written once when the command ends.
- **stderr** holds the events: one line of JSON for each event, written while the command runs.

So a script reads stdout for the answer and may read stderr line by line to follow the run. Without `--json`, the events go to stderr as text, the result of a success goes to stdout as text, and an error goes to stderr with its fix prompt. On a terminal, the text of an activity is one animated line; see [Commands](/docs/commands#output).

## Events

An event is an object with a `kind`. There are four kinds.

### notice

A sentence for the reader, such as what `bell login` says when the environment already holds a token:

```json
{
  "kind": "notice",
  "text": "RATTLEBELL_TOKEN is set, so bell uses it before the token this login stores for as long as it stays set."
}
```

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

```json
{ "kind": "activity", "label": "Uploading @acme/file_path 1.2.0, 18432 bytes", "progress": null }
```

### compiler-output

One line the Rattle compiler printed during `bell build`, or Bazel during `bell check`, with the stream it printed it to. `bell prove` sends the lines of Bazel or of the trial only when a run of either gives no answer. See [Building](/docs/building), [Checking](/docs/checking), and [Proving](/docs/proving).

```json
{ "kind": "compiler-output", "stream": "stdout", "line": "a line rattle printed" }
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
    "packages": [
      {
        "name": "file_path",
        "owner": "jane_doe",
        "description": "Paths of files, parsed and joined without surprises.",
        "latestVersion": "1.2.0",
        "latestVersionPlatformCheckState": "accepted",
        "updatedAt": "2026-11-02T09:14:00.000Z",
        "weeklyDownloads": 214
      }
    ]
  }
}
```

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

## Versions held back

The result of `bell install` and of `bell update` names in `passedOver` each package with the versions the command passed over, each with its `reason`. The result of `bell add` and of `bell remove` holds the same under `install`.

A `reason` of the kind `not-accepted` says that the platform has not accepted the version for this project. Its `state` is `pending`, `undecided`, `refused`, `not-checked`, or `accepted-elsewhere`, for a version accepted only with another Rattle than [the one that counts](/docs/installing#the-rattle-that-counts). With that last state alone it also names two commits: `acceptedRattle`, the Rattle the version is proved with, and `judgedRattle`, the one the project pins:

```json
{
  "kind": "not-accepted",
  "state": "accepted-elsewhere",
  "acceptedRattle": "fedcba9876543210fedcba9876543210fedcba98",
  "judgedRattle": "0123456789abcdef0123456789abcdef01234567"
}
```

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

## The list of a dependency

`list` names the list of [rattlebell.json](/docs/manifest) a package stands in: `dependencies`, `unsafeDependencies`, or `failedProofDependencies`. It stands in:

- each entry of `added` in the result of `bell add`;
- each entry of `dependencies` in the result of `bell ls`;
- the result of `bell why`, `null` when the project does not list the package itself;
- each entry of `platform.unsafe` in the result of `bell install` and `bell update`, and under `install` in that of `bell add` and `bell remove`. `platform.unsafe` holds the packages of `unsafeDependencies` and of `failedProofDependencies`.

Where `isUnsafe` stands beside it, that is `true` for `unsafeDependencies` alone.

## A change of the pin

The result of `bell toolchain install` lists what a [change of the pin](/docs/toolchains#bell-toolchain-install) leaves without a known proof. Both lists are empty when the pin stays:

- `unproved`: each locked package that is not proved with the new Rattle, with its `name`, its `version`, and a `reason` of a kind above, or of the kind `not-listed` or `unpublished` for a version its registry does not offer any more.
- `unchecked`: each locked package whose index document did not load, with its `name` and the `error` of that load.

## What a check refused

Each refused entry of `packages` in the result of `bell check` carries a `refusal` with a `kind`: `goal-failed`, `dependency-refused`, `assumption-open`, or `source-rejected`. See [The JSON result](/docs/checking#the-json-result) for the fields of each.

- Beside a refusal of the kind `goal-failed`, `goals` lists every goal of the failed step, at most 100, each with its `goal` and its `place`. The first one is the goal of the `refusal`. An older `bell` prints no `goals`, so read it as optional.
- `source-rejected` is a mistake or a hole in a file of the package, with the `message` of Rattle and its `place`. `bell check` alone gives it: no answer of the registry holds this kind.

```json
{
  "name": "app",
  "version": "1.0.0",
  "state": "refused",
  "refusal": {
    "kind": "source-rejected",
    "message": "`lbt` is not in scope",
    "place": { "path": "specs/Lib.antt", "line": 7, "column": 20 }
  }
}
```

## What a check was made with

The result of `bell check` names beside `packages` the `target` every crate was built for, and in `provenance` what the answers were made with: `checkRule`, `toolchainIntegrity`, `proofKitIntegrity`, and `bellVersion`. An older `bell` prints neither, so read both as optional. See [The JSON result](/docs/checking#the-json-result).

## Exit status

| Status | Outcome     |
| ------ | ----------- |
| `0`    | `ok: true`  |
| `1`    | `ok: false` |

A run that stops on a fault of `bell` itself, a bug, prints no outcome. Treat a run without an outcome line on stdout as failed.

### The exit status of bell check

`bell check` adds two statuses for a check that ran, each with `ok: true` and the result of every package:

| Status | Outcome                                                        |
| ------ | -------------------------------------------------------------- |
| `2`    | `ok: true`, and a package is refused.                          |
| `3`    | `ok: true`, no package is refused, and a package is undecided. |

See [Checking](/docs/checking#exit-status).

A fault of the machine in a check in Docker keeps `ok: true` once the build runs, with `result.hostFault` beside `packages`; see [Checking](/docs/checking#a-fault-of-the-machine).

### The exit status of bell prove

`bell prove` prints `ok: true` and the result of the trial for these statuses too:

| Status | Outcome                                                           |
| ------ | ----------------------------------------------------------------- |
| `1`    | `ok: true`, and Rattle names a mistake.                           |
| `2`    | `ok: true`, goals or holes are open, and Rattle names no mistake. |

So read `ok` to tell a mistake in the project from an error of the command. See [Proving](/docs/proving#exit-status).
