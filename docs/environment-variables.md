# Environment variables

This page lists the environment variables `bell` reads: the ones you set, in the table, three that many tools read, and the ones GitHub Actions sets.

| Variable                   | What it sets                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `RATTLEBELL_TOKEN`         | A token that stands before the stored login, for a run in CI.                                                     |
| `RATTLEBELL_REGISTRY`      | The registry, when `--registry` is left out.                                                                      |
| `RATTLEBELL_HOME`          | The folder of the store, the toolchains, and the credentials, by default `~/.rattlebell`.                         |
| `RATTLEBELL_ANIMATION`     | Set to `off` for plain lines on a terminal, in place of the animated line.                                        |
| `RATTLEBELL_UPDATE_NOTICE` | Set to `off` to stop the check for a newer `bell` and its notice.                                                 |
| `RATTLE_HOME`              | The folder of the Rattle tree that `bell build`, `bell check`, and `bell prove` use, before any pinned toolchain. |

## RATTLEBELL_TOKEN

A token that stands before the stored login, for a run in CI. Set it to a CI token created on the page `/account` of the website; see [Logging in](/docs/logging-in). An empty value counts as not set. How a job of GitHub Actions publishes without it is explained in [CI](/docs/ci#publishing-without-a-stored-token).

## RATTLEBELL_REGISTRY

The registry, when `--registry` is left out. With neither set, `bell` uses `https://rattlebell.com`.

## RATTLEBELL_HOME

The folder of the store, the toolchains, and the credentials, by default `~/.rattlebell`. Installed toolchains live under `<RATTLEBELL_HOME>/toolchains/`, the tested ones under `<RATTLEBELL_HOME>/tested-toolchains/`, and the [install with curl](/docs/install-the-cli#curl) keeps `bell` itself under `<RATTLEBELL_HOME>/cli/`. See [Installing](/docs/installing) and [Toolchains](/docs/toolchains).

## RATTLEBELL_ANIMATION

Set to `off` for plain lines on a terminal, in place of the animated line that shows what a command does now. Every other value leaves the line animated. See [Commands](/docs/commands#output).

## RATTLEBELL_UPDATE_NOTICE

`bell` asks npm for the newest version of the CLI with `GET https://registry.npmjs.org/-/package/rattlebell/dist-tags`, beside the command it runs and never waiting for the answer. When npm holds a newer version than the one that runs, `bell` writes one line on stderr that names the command that [updates your install](/docs/install-the-cli#update). The request and the line each come at most once in 12 hours.

`bell --version` keeps to no such limit: it asks on every call, waits up to 2 seconds for the answer once the version is printed, and names a newer version each time.

`bell` never asks in CI, under `--json`, when stderr is no terminal, or for `bell completion`. The request carries nothing beyond what an HTTP client sends. The answer is kept in `update-check.json` in `RATTLEBELL_HOME`. Set `RATTLEBELL_UPDATE_NOTICE` to `off` to switch off both the request and the line, for `bell --version` too.

## RATTLE_HOME

The folder of a Rattle checkout whose compiler you bootstrapped. When it is set, `bell build` takes the compiler and the library crates of Rattle from it and ignores the toolchain the project pins. A build with `--target aarch64-darwin` does not read it. See [Building](/docs/building).

### RATTLE_HOME for bell check and bell prove

`bell check` and `bell prove` take their whole Rattle tree from `RATTLE_HOME` too, before any proof kit of the pinned toolchain. The checkout then also needs the results recorded with `bazel build --define checked=record`. See [Checking](/docs/checking#the-rattle-tree). With `RATTLE_HOME` set, `bell prove` starts Bazel on every round; see [What a round costs](/docs/proving#what-a-round-costs).

## Variables of the environment

`bell` also follows three variables that many tools read.

| Variable   | What it does                                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| `CI`       | Set to anything but an empty value, `0`, or `false`: `bell install` freezes the lockfile, and a terminal gets plain lines. |
| `NO_COLOR` | Takes the colors of the animated line.                                                                                     |
| `TERM`     | Set to `dumb`: a terminal gets plain lines.                                                                                |

## Variables of GitHub Actions

GitHub Actions sets these in a job, and `bell publish` reads them when it has no token; you set none of them yourself:

- `ACTIONS_ID_TOKEN_REQUEST_URL` and `ACTIONS_ID_TOKEN_REQUEST_TOKEN`, set in a job with the permission `id-token: write`, from which `bell publish` requests the OIDC token of the job.
- `GITHUB_ACTIONS`, set to `true` in every job, so that `bell publish` names the ways to publish from a job when it finds no token.

See [CI](/docs/ci#publishing-without-a-stored-token).
