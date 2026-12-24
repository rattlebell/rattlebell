# Platform checker

This page explains how the registry checks a published version: the image it runs, the project it builds there, what keeps a build away from the credentials and the result, what it cannot keep away, and how you run the same check yourself.

The registry decides each [platform check](/docs/platform-checks) by a verified build. For each check it starts one container of the public image `ghcr.io/rattlebell/checker`, pinned by its digest, and the checker in that container runs `bell check` on a throwaway project.

## What the checker does

The checker starts as root and runs every `bell` command as the user `checker`. One check runs these steps:

1. It reads its settings from the environment of the container, and loads the check from the registry. The check must still be `pending`, and name the same package, version, and toolchain, its commit and its target, the container was started for.
2. It writes a throwaway project into the home of `checker`: a private `rattlebell.json` that pins the toolchain of the check with `rattle`, sets `minimumReleaseAgeHours` to `0`, and lists the version under check and every dependency version of the check in `failedProofDependencies`, each at its exact version, with no overrides, and an empty `src/lib.rt`.
3. It starts a registry origin on the loopback address of the container. The origin answers the archives of packages, toolchains, and proof kits from the storage of the registry, passes the API of the registry on to the registry, and answers everything else with 404. So a check takes the proof kit from that storage too, and never follows the [redirect to GitHub](/docs/toolchains#proof-kits) other downloads of a kit take.
4. As `checker`, it runs `bell toolchain install --proof-kit` and `bell install` against that origin. This is bell's own install, with its check of each archive against the integrity the index document and the toolchain list name.
5. It closes the origin, and runs `bell check --json` as `checker`, with a timeout that leaves room for the steps after it.
6. It kills every process of `checker`, the Bazel server among them.
7. It reads the one line of JSON `bell check` printed, and stores one answer for the check: `accepted`, `refused` with its refusal, or `undecided`. The answer carries the `provenance` of that line, what the check was made with; see [The JSON result](/docs/checking#the-json-result). An answer without such a line carries none.

Every package of the build stands in `failedProofDependencies`, because only an entry there lets a version into a build in every state, a refused one too; see [A version whose proof failed](/docs/platform-checks#a-version-whose-proof-failed). Exact versions leave the resolver one candidate per name, and with no override a graph that contradicts a declared range fails instead of being forced. The answer is the state `bell check` reports for the version under check:

- `accepted` when `bell check` accepts it.
- `refused` when `bell check` refuses it, by a failed goal, by a dependency refused in the same build, or by an [open assumption](/docs/checking#open-assumptions), and not through a rejected source alone, as below.
- `undecided` for everything else: `bell check` reports it undecided, or refuses it only through a [rejected source](/docs/checking#a-rejected-source), its own or that of a dependency it builds on, directly or through other refused dependencies, since the registry does not know a rejected source as a refusal; or names another target than the check or none, the toolchain, its proof kit, or a dependency version cannot be installed, the build holds other packages than the check names, `bell check` fails or prints what the checker cannot read, or the time runs out.

The registry counts `undecided` and a check with no answer alike: neither is an answer, so an older answer stands; see [The states](/docs/platform-checks#the-states).

## What the log says

The checker prints its log to stdout, one JSON object per line, each with its `time`, the `runId` of the check, and its `event`. Two events tell how long each part took:

- `command-ended` follows each `bell` command, with its `outcome` and its `durationMs`: the install of the toolchain and its proof kit, the install of the version under check, and `bell check`.
- `command-stderr` carries each line such a command printed to stderr. One line of `bell check` says how long each part of the [build](/docs/checking#bell-check) took; a check that builds twice prints one for each build.

```json
{
  "time": "2026-12-23T17:18:20.114Z",
  "runId": "b0c1",
  "event": "command-stderr",
  "command": "bell check --json --timeout 3550",
  "line": "{\"kind\":\"notice\",\"text\":\"Bazel took 34.6 s: 1.4 s to start, 4.9 s for fetches, 2.5 s for the analysis, 25.8 s for the actions.\"}"
}
```

## The isolation

The boundary between the checker and the build is the user ID. The checker runs as root; `bell install`, `bell check`, Bazel, and every build action run as `checker`, with the user ID 10001. It holds three things:

- **The credentials of the task.** They live in the environment of the checker alone. The kernel lets no other user read the environment of a root process, and `checker` starts with a short list of variables: `PATH`, `HOME`, `USER`, `TMPDIR`, `LANG`, `RATTLEBELL_HOME`, and `RATTLEBELL_REGISTRY` for the two installs alone. No credential is written to a file or passed as an argument.
- **The place of the answer.** Only root writes the answer, and only after every process of `checker` is dead.
- **The origin.** It is closed before the build starts, so the build cannot fetch an archive through it.

## What the container cannot rely on

The container runs without privileges, and two protections need them:

- **No user namespaces.** A container without privileges cannot create a user namespace, and Bazel's linux-sandbox needs one. Bazel then falls back to the processwrapper-sandbox, which hides no file and blocks neither the network nor other processes. Bazel names the sandbox it took in its last line, such as `4 processes: 4 processwrapper-sandbox`, and that line lands in the log of each check.
- **No network isolation.** The container reaches the network, and nothing inside it can keep a build action off it.

So a version that runs code in a build action can change what `bell check` reports, and so make itself accepted. Upstream states that a check of Rattle does not defend against hostile source, dependencies, or build files; see [What runs on the machine](/docs/checking#what-runs-on-the-machine). Under the processwrapper-sandbox any action can do it, through the build events or the output of `bell check`, which run as the same user. Under the linux-sandbox only the proving action of the version itself can, through its own exit and outputs. Under either, such code reaches neither the credentials of the task nor the place of the answer.

## What the image holds

The image builds from `apps/checker/Dockerfile` of this repository, on `node:24.21.0-trixie-slim` pinned by digest, for linux/amd64. It holds:

- the checker at `/opt/rattlebell/checker.mjs`, which the image starts through `tini` as root;
- `bell` at `/opt/rattlebell/bell.mjs`, built as the npm package `rattlebell` builds it, with its `package.json` in `/opt/rattlebell/bell/`, and as `bell` on the `PATH`;
- Bazelisk as `/usr/local/bin/bazel`, the linux_amd64 binary of the npm package `@bazel/bazelisk`, with its licence at `/opt/bazelisk/LICENSE`;
- Bazel 9.3.1 in the Bazelisk cache of `checker`, downloaded when the image was built and checked against its SHA-256, so a Rattle tree that names 9.3.1 in its `.bazelversion` needs no download of Bazel;
- `g++`, `unzip`, and `zip`, which [Bazel's Linux install guide](https://bazel.build/install/ubuntu) asks for, `ca-certificates`, and `tini`;
- the user `checker`, with the user ID and group ID 10001 and the home `/home/checker`;
- `LICENSE` and `NOTICE` of rattlebell, and the notices of the packages bundled into bell and into the checker, as `THIRD-PARTY-NOTICES-bell` and `THIRD-PARTY-NOTICES-checker`, all in `/opt/rattlebell/`.

It holds no Bazel modules and no Bazel rc. Each check downloads the Bazel modules the `MODULE.bazel` of the Rattle tree names, unless the proof kit carries them, but not the Rust toolchain of Rattle's prover, which no step runs; see [What Bazel downloads](/docs/checking#what-bazel-downloads). Bazel takes its default strategy, which takes the linux-sandbox wherever the kernel allows it.

The registry names the digest it pins. The label `org.opencontainers.image.revision` of the image names the commit it was built from.

## Running the same check

Run the check of a version yourself, with the image or with your own `bell`. Make a folder with a `rattlebell.json` that lists the version at its exact version in `failedProofDependencies`, holds no release age back, and pins the toolchain of the check:

```json
{
  "name": "platform_check_root",
  "version": "0.0.0",
  "description": "The check of one version.",
  "license": "Apache-2.0",
  "private": true,
  "minimumReleaseAgeHours": 0,
  "rattle": "0123456789abcdef0123456789abcdef01234567",
  "failedProofDependencies": {
    "file_path": "1.2.0"
  }
}
```

Add an empty `src/lib.rt`. To build with the versions the registry checked below it, list each of them the same way.

With your own `bell`, in that folder:

```sh
bell toolchain install --proof-kit
bell install
bell check
```

On macOS and on Linux on a processor other than x86-64, that `bell check` runs Bazel in this same image, pinned by a digest of its own; see [Check in Docker](/docs/checking#check-in-docker).

With the image, run each command as `checker`. Each run starts from the image again, so keep the project and the store of bell in folders of the machine, here `project` and `store`, both given to the user ID 10001, since `checker` writes into them:

```sh
docker run --rm --user checker --env HOME=/home/checker \
  --volume "$PWD/project:/home/checker/project" --volume "$PWD/store:/home/checker/.rattlebell" \
  --workdir /home/checker/project \
  --entrypoint bell ghcr.io/rattlebell/checker@sha256:<digest> toolchain install --proof-kit
```

Then the same with `install`, and with `check`. The check needs the network for the Bazel modules of the Rattle tree, unless the proof kit carries them.

A toolchain the registry lists without a proof kit ends `bell toolchain install --proof-kit` with `proof-kit-not-found`. For such a toolchain the checker answers `undecided`, and you run the check with a Rattle tree of your own in `RATTLE_HOME` and `bell toolchain install` without `--proof-kit`; see [The Rattle tree](/docs/checking#the-rattle-tree). Mount the tree into the container and pass `--env RATTLE_HOME=<its path in the container>`. The machine and the cost are those of any check; see [The machine](/docs/checking#the-machine).

Your own install downloads the kit as any other does, from GitHub or from the registry, so it can also end with `proof-kit-unavailable`, which says nothing about the check of the platform; run it again later.
