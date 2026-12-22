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

One line the Rattle compiler printed during `bell build`, or Bazel during `bell check`, with the stream it printed it to. See [Building](/docs/building) and [Checking](/docs/checking).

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

The result of `bell install` and of `bell update` names in `passedOver` each package with the versions the command passed over, each with its `reason`. The result of `bell add` and of `bell remove` holds the same under `install`. Two kinds of `reason` come from the rule that a graph holds only versions the platform [accepted together](/docs/platform-checks#versions-accepted-together):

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

- `combinationRefusal`, in each entry of `platform.unsafe` in the same results: why the locked version of a package still needs its entry in `unsafeDependencies`, although the platform accepted it.
- `newestCombinationRefusal`, in each entry of `packages` in the result of `bell outdated`: why this rule holds the newest version back.

## A fault of the machine in bell check

The result of `bell check` holds `hostFault` beside `packages` when a fault of the machine ended a step of a check in Docker, such as a lack of memory. It has the `code`, the `message`, and the `fix` of an error, while `ok` stays `true`, since the packages the build decided keep their results. Without such a fault the field is absent. See [Checking](/docs/checking#a-fault-of-the-machine).

```json
{
  "ok": true,
  "result": {
    "packages": [
      {
        "name": "app",
        "version": "1.0.0",
        "state": "undecided",
        "cause": { "kind": "bazel-ended", "end": { "kind": "exited", "exitCode": 37 } }
      }
    ],
    "hostFault": {
      "code": "docker-build-aborted",
      "message": "In the container, Bazel ended abnormally.",
      "fix": "Most likely Docker has too little memory; [...]"
    }
  }
}
```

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
