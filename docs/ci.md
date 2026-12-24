# CI

This page explains how to run `bell` in a CI system: the CI token, publishing through a trusted publisher, the frozen lockfile, the cache of the store, and complete workflows of GitHub Actions.

The CI system runs the same `bell` as your machine. It differs in three things: it cannot approve a device code, so it takes a CI token, or in GitHub Actions publishes through a trusted publisher; it should install exactly what the lockfile pins; and it starts each run with an empty store.

## The CI token

A CI token comes from the page `/account` of the website. Give it a label and a lifetime in days, from 1 to 365, by default 90. The page shows the token once, right after you create it: copy it into a secret of the CI system then. The registry keeps only a hash of it.

A CI token may publish, and nothing else of an account:

- `bell publish` takes it.
- `bell unpublish` refuses it with `token-kind-refused`; unpublish with the login of a person instead.
- `bell whoami` refuses it with `token-kind-refused` too, so it is no way to test a CI token.

`bell install`, `bell search`, and `bell info` read the registry without any token.

The page `/account` lists every token of the account with the time it expires, and revokes one. A token that expired or was revoked fails with `unauthenticated`; create a new one. How `bell login` gets the token of a person is explained in [Logging in](/docs/logging-in).

## RATTLEBELL_TOKEN

Pass the CI token to `bell` in the environment variable `RATTLEBELL_TOKEN`. It stands before the stored login, and `bell` writes it nowhere. An empty value counts as not set, such as the empty text a CI system sets when its secret is missing, as GitHub Actions does on a pull request from a fork. What `bell publish` does then is explained in [Publishing without a stored token](#publishing-without-a-stored-token).

See [Environment variables](/docs/environment-variables).

## Publishing without a stored token

A job of GitHub Actions can publish with no token in a secret, through a trusted publisher of the package. What a trusted publisher is, who adds one, and what a job must match is explained in [Trusted publishing](/docs/trusted-publishing); this section explains what the job needs and what `bell publish` does in it.

The job needs the permission `id-token: write`, which lets it ask GitHub for its OIDC token. It needs no secret and no `RATTLEBELL_TOKEN`. When the trusted publisher names an environment, the job must run in it: set `environment` on the job, as the comment in the workflow below shows. See [What a job must match](/docs/trusted-publishing#what-a-job-must-match).

`bell publish` takes the first token it finds, in this order:

1. `RATTLEBELL_TOKEN`, when it is set and not empty.
2. The stored login of the registry, from `bell login`.
3. The OIDC token of the job, when the job has the permission `id-token: write`.

So a self-hosted runner with a stored login publishes with that login until `bell logout` removes it. Without any of the three, `bell publish` fails with `not-logged-in`.

For the third, `bell publish` asks GitHub for the OIDC token of the job, exchanges it at the registry for the token of the trusted publisher, and publishes with it; nothing stores that token, see [Security](/docs/security#tokens). A job that matches no trusted publisher of the package fails with `no-trusted-publisher`.

The OIDC token names an audience, the origin of the registry `bell` publishes to, and the registry refuses a token issued for any other with `oidc-token-refused`. For a registry other than the default, pass its public origin with `--registry` or `RATTLEBELL_REGISTRY`.

A job on `pull_request` from a fork gets no OIDC token, so it cannot publish this way. A job on `pull_request_target` runs in your repository, also for a pull request from a fork, and gets one when its workflow grants `id-token: write`. The registry matches the workflow file, not the event, so never check out or run the code of a fork in a job that has `id-token: write`.

This workflow builds the package and publishes it for a tag such as `v1.2.0`, so a tag whose build fails publishes nothing. When you add it, remove the step `Publish` and the secret `RATTLEBELL_TOKEN` from the [workflow below](#a-workflow-of-github-actions), which then only checks every push and pull request; else both publish the same version, and the later one fails with `version-exists`:

```yaml
name: Publish

on:
  push:
    tags: ['v*']

permissions:
  id-token: write
  contents: read

jobs:
  publish:
    runs-on: ubuntu-latest
    # Only when the trusted publisher names an environment:
    # environment: release
    steps:
      - uses: actions/checkout@v7

      - uses: actions/setup-node@v7
        with:
          node-version: 24

      - name: Install bell
        run: npm install --global rattlebell

      - name: Install dependencies
        run: bell install

      # Your step: a built Rattle compiler must stand at $RATTLE_HOME/build/rattle.
      - name: Set up the Rattle compiler
        run: echo "RATTLE_HOME=$HOME/rattle" >> "$GITHUB_ENV"

      - name: Build
        run: bell build

      - name: Publish
        run: bell publish
```

## The frozen lockfile

In CI, `bell install` uses `rattlebell.lock` as it stands. It is frozen when the environment sets `CI` to any value but an empty one, `0`, or `false`; GitHub Actions sets `CI=true`. A frozen install fails with `lockfile-frozen` when `rattlebell.lock` is missing or no longer fits `rattlebell.json`, instead of changing it, and with `version-not-accepted` when a locked version does not pass the [platform checks](/docs/platform-checks#what-an-install-takes). Run `bell install` on your machine and commit the new lockfile. The install asks the registry about each locked package, also when a cache restored the store, so a run in CI needs the registry.

To let a run in CI change the lockfile, lift the freeze:

```sh
bell install --no-frozen-lockfile
```

See [Lockfile](/docs/lockfile#frozen-lockfile).

## Caching the store

The store is the folder `store` in `RATTLEBELL_HOME`, by default `~/.rattlebell/store`. A run that restores it from a cache downloads only the packages the cache lacks.

Cache the folder `store` alone, not all of `RATTLEBELL_HOME`: the folder also holds `credentials.json`, the token of a `bell login`. `RATTLEBELL_TOKEN` writes nothing there.

`bell` checks each tarball against the integrity of the lockfile when it adds the package to the store, and takes a package that is already in the store as it stands. A restored cache is therefore trusted as it is. Key it by the hash of `rattlebell.lock`, as the example below does.

## Building

`bell build` needs the Rattle compiler at `$RATTLE_HOME/build/rattle`, the folder `rattle` of a checkout of the Rattle repository in which the compiler was built. `bell` does not install the compiler: the CI system needs a step of its own that puts it there. Without it, `bell build` fails with `compiler-not-found`. See [Building](/docs/building).

## Checking the proofs

To prove the package in CI, run `bell check`, not `bell prove`. `bell prove` is for the person who writes the proofs: it shows the open goals in seconds and gives no verdict, so a job that passes on it has proved nothing. `bell check` runs the whole verified build and needs the proof kit of the pinned toolchain, from `bell toolchain install --proof-kit`. See [Checking](/docs/checking) and [Proving](/docs/proving).

## Exit status

Every command of `bell` exits with status 0 when it succeeds and 1 when it fails, so a failed step fails the job. `bell check` adds two: 2 when a package is refused, and 3 when none is refused and one is undecided. `bell prove` adds 2 when goals or holes are open, and its 1 comes with a result when Rattle names a mistake. Each of these fails the job; see [Checking](/docs/checking#exit-status) and [Proving](/docs/proving#exit-status). With `--json`, the outcome is one line of JSON on stdout; see [JSON output](/docs/json-output).

## A workflow of GitHub Actions

This workflow installs and builds on every push and pull request, checks the package with `bell publish --dry-run`, and publishes for a tag such as `v1.2.0`. A version number is published once, so raise `version` in `rattlebell.json` with `bell version` before you push the tag; see [Publishing](/docs/publishing).

Store the CI token as the secret `RATTLEBELL_TOKEN` of the repository.

```yaml
name: Package

on:
  push:
    branches: [main]
    tags: ['v*']
  pull_request:

jobs:
  package:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7

      - uses: actions/setup-node@v7
        with:
          node-version: 24

      - name: Install bell
        run: npm install --global rattlebell

      - uses: actions/cache@v4
        with:
          path: ~/.rattlebell/store
          key: rattlebell-store-${{ runner.os }}-${{ hashFiles('rattlebell.lock') }}
          restore-keys: rattlebell-store-${{ runner.os }}-

      - name: Install dependencies
        run: bell install

      # Your step: a built Rattle compiler must stand at $RATTLE_HOME/build/rattle.
      - name: Set up the Rattle compiler
        run: echo "RATTLE_HOME=$HOME/rattle" >> "$GITHUB_ENV"

      - name: Build
        run: bell build

      - name: Check the package
        if: ${{ !startsWith(github.ref, 'refs/tags/v') }}
        run: bell publish --dry-run

      - name: Publish
        if: ${{ startsWith(github.ref, 'refs/tags/v') }}
        run: bell publish
        env:
          RATTLEBELL_TOKEN: ${{ secrets.RATTLEBELL_TOKEN }}
```

One step depends on what is not there yet: **Set up the Rattle compiler** only sets `RATTLE_HOME`. Put a built compiler there in your own way.
