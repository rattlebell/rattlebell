# Environment variables

This page lists the environment variables `bell` reads, including the ones you set in the table, the [proxy settings](#network-proxies) and the ones GitHub Actions sets.

| Variable                   | What it sets                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `RATTLEBELL_TOKEN`         | A token that stands before the stored login, for a run in CI.                             |
| `RATTLEBELL_READ_TOKEN`    | A read token, with which `bell` reads the private packages of one scope.                  |
| `RATTLEBELL_REGISTRY`      | The registry, when `--registry` is left out.                                              |
| `RATTLEBELL_HOME`          | The folder of the store, the toolchains, and the credentials, by default `~/.rattlebell`. |
| `RATTLEBELL_BIN_DIR`       | The folder of the commands `bell add -g` keeps, by default `~/.local/bin`.                |
| `RATTLEBELL_OFFLINE`       | Set to `1` to send no request, as with `--offline`.                                       |
| `RATTLEBELL_PLAIN`         | Set to `1` for plain lines on a terminal, as with `--plain`.                              |
| `RATTLEBELL_ANIMATION`     | Set to `off` for plain lines on a terminal, in place of the animated line.                |
| `RATTLEBELL_UPDATE_NOTICE` | Set to `off` to stop the check for a newer `bell` and its notice.                         |

## RATTLEBELL_TOKEN

A token that stands before the stored login, for a run in CI. Set it to a CI token created on the page `/account` of the website; see [Logging in](/docs/logging-in). An empty value counts as not set. How a job of GitHub Actions publishes without it is explained in [CI](/docs/ci#publishing-without-a-stored-token).

## RATTLEBELL_READ_TOKEN

A read token of a scope, with which `bell` reads the [private packages](/docs/publishing#private-packages) of that scope, such as in CI. For reading it stands before `RATTLEBELL_TOKEN` and the stored login; [Logging in](/docs/logging-in#tokens-that-read-private-packages) says what that hides. It publishes nothing. An empty value counts as not set.

## RATTLEBELL_REGISTRY

The registry, when `--registry` is left out. With neither set, `bell` uses `https://rattlebell.com`. `bell run --registry <url> <name>` sets the variable for the [script](/docs/running#variables-of-a-script) it starts, so each `bell` in the script takes the registry of the call.

## RATTLEBELL_HOME

An empty value uses the default folder. If the shell leaves a literal `~` at the start of the path, `bell` refuses it. Use an absolute path or unset the variable.

The folder of the store, the toolchains, and the credentials, by default `~/.rattlebell`. A relative path counts from the folder the command runs in. Installed toolchains live under `<RATTLEBELL_HOME>/compilers/`, the programs of [bell x](/docs/published-programs) and [bell add -g](/docs/published-programs#keep-a-program-as-a-command) under `<RATTLEBELL_HOME>/programs/`, and the records of what `bell add -g` keeps under `<RATTLEBELL_HOME>/kept-programs/`. The install with [curl](/docs/install-the-cli#curl) or [PowerShell](/docs/install-the-cli#powershell) keeps `bell` itself under `<RATTLEBELL_HOME>/cli/`. See [Installing](/docs/installing) and [Toolchains](/docs/toolchains).

## RATTLEBELL_BIN_DIR

The folder in which [bell add -g](/docs/published-programs#keep-a-program-as-a-command) makes the commands it keeps, by default `~/.local/bin`. A relative path counts from the folder the command runs in, and an empty value counts as not set. The script of the install with [curl](/docs/install-the-cli#curl) or [PowerShell](/docs/install-the-cli#powershell) reads the variable too, and puts `bell` itself into that folder.

A change of the variable moves no command that is kept already: `bell update -g` and `bell remove -g` find each one where it was made. To move the commands of a package, run `bell remove -g <name>`, then `bell add -g <name>` with the new value.

## RATTLEBELL_OFFLINE

Set to `1`, every command works as with `--offline`: `bell` sends no request and takes everything from your machine; see [Offline](/docs/offline). An empty value, `0`, `false`, and `off` count as not set, and every other value counts as `1`. `--no-offline` uses the network for one call all the same. `bell run --offline <name>` sets the variable for the [script](/docs/running#variables-of-a-script) it starts, and `--no-offline` takes it away from the script.

## RATTLEBELL_PLAIN

Set to `1` for [plain output](/docs/commands#output) on a terminal. This turns off colors, signs, bars and animation and keeps questions interactive. An empty value, `0`, `false` and `off` leave the usual display in place. Every other value enables plain output. For one call, `--plain` and `--no-plain` override the variable. Pipes, files and CI still get plain text, and `--json` still gives JSON.

## RATTLEBELL_ANIMATION

Set to `off` for plain lines on a terminal, in place of the animated line that shows what a command does now. Every other value leaves the line animated. See [Commands](/docs/commands#output).

## RATTLEBELL_UPDATE_NOTICE

`bell` asks npm for the newest version of the CLI with `GET https://registry.npmjs.org/-/package/rattlebell/dist-tags`, beside the command it runs and never waiting for the answer. When npm holds a newer version than the one that runs, `bell` writes one line on stderr that says how to [update your install](/docs/install-the-cli#update): the command, or for the standalone binary the page to download it from. The request goes out at most once an hour, and the line comes at most once in 12 hours. A request that the end of a quick command cuts off does not count, so the next command asks again; one that failed by itself counts.

`bell --version` keeps to no such limit: it asks on every call, waits up to 2 seconds for the answer once the version is printed, and names a newer version each time.

`bell` never asks in CI, [offline](/docs/offline), under `--json`, when stderr is no terminal, for `bell completion`, or for `bell doctor`. The request carries nothing beyond what an HTTP client sends. The answer is kept in `update-check.json` in `RATTLEBELL_HOME`. Set `RATTLEBELL_UPDATE_NOTICE` to `off` to switch off both the request and the line, for `bell --version` too.

## RATTLEBELL_RUNNING_SCRIPTS

`bell run` sets it for a [script](/docs/running#scripts) to the list of the scripts that run. A `bell run` inside the script reads it, to refuse a script that calls itself and to keep Ctrl+C from reaching its program twice. You never set it.

## Network proxies

When your network needs a proxy, set `HTTPS_PROXY` for HTTPS and `HTTP_PROXY` for HTTP. Put the hosts that a request should reach directly in `NO_PROXY`, separated by commas. The lowercase spellings `https_proxy`, `http_proxy` and `no_proxy` take precedence over their uppercase forms.

```sh
HTTPS_PROXY=http://proxy.example.com:8080 NO_PROXY=localhost,127.0.0.1 bell search json
```

`bell` uses the [proxy support of Node.js](https://nodejs.org/docs/latest-v24.x/api/http.html#built-in-proxy-support) for the registry, downloads and the [update notice](#rattlebell_update_notice). When Node.js has [setGlobalProxyFromEnv](https://nodejs.org/docs/latest-v24.x/api/http.html#httpsetglobalproxyfromenvproxyenv), as it does from 24.14.0 in the 24.x line, `bell` enables it on the first request. Set `NODE_USE_ENV_PROXY=0` to leave the choice to Node.js.

On an older Node.js that supports `NODE_USE_ENV_PROXY`, start `bell` with `NODE_USE_ENV_PROXY=1` to let Node.js enable the proxy at startup. [Offline](/docs/offline), `bell` sends no request.

## Variables of the environment

`bell` also follows three variables that many tools read.

| Variable   | What it does                                                                                                                                                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CI`       | Set to anything but an empty value, `0`, or `false`: `bell install` and `bell toolchain install` freeze the lockfile, a terminal gets plain lines, and `bell` marks its downloads of packages as [downloads of CI](/docs/downloads#downloads-of-ci). |
| `NO_COLOR` | Takes every color `bell` prints; each state keeps its sign, such as `✓` or `✗`.                                                                                                                                                                      |
| `TERM`     | Set to `dumb`: a terminal gets plain lines.                                                                                                                                                                                                          |

The [commands that run the toolchain](/docs/building#where-the-compiler-runs), such as `bell build`, look for `python3` and `docker` on the `PATH`, and `bell x` looks for `docker` where it runs a program [in Docker](/docs/published-programs#in-docker). A program of the toolchain gets the `PATH` and no other variable of your shell. The program `bell run` or `bell x` starts gets the variables of your shell, but none whose name starts with `RATTLEBELL_`; see [Running](/docs/running#variables-of-the-program). A script `bell run` starts gets [those too](/docs/running#variables-of-a-script). A command `bell add -g` keeps starts without `bell` and gets them all.

`bell add -g` and `bell update -g` also look on the `PATH` for another command [of the same name](/docs/published-programs#when-a-name-is-taken).

## Variables of GitHub Actions

GitHub Actions sets these in a job; you set none of them yourself:

- `ACTIONS_ID_TOKEN_REQUEST_URL` and `ACTIONS_ID_TOKEN_REQUEST_TOKEN`, set in a job with the permission `id-token: write`, from which `bell publish` requests the OIDC token of the job when it has no token.
- `GITHUB_ACTIONS`, set to `true` in every job, so that `bell publish` names the ways to publish from a job when it finds no token, and `bell lint` [annotates the lines of the sources](/docs/linting#in-ci).

See [CI](/docs/ci#publishing-without-a-stored-token).
