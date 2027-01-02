# CI

This page explains how to run `bell` in a CI system: the CI token, publishing through a trusted publisher, private packages, the frozen lockfile, the cache of the store, and complete workflows of GitHub Actions.

The CI system runs the same `bell` as your machine. It differs in three things: it cannot approve a device code, so it takes a CI token, or in GitHub Actions publishes through a trusted publisher; it should install exactly what the lockfile pins; and it starts each run with an empty store.

## The CI token

A CI token comes from the page `/account` of the website. Give it a label and a lifetime in days, from 1 to 365, by default 90. The page shows the token once, right after you create it: copy it into a secret of the CI system then. The registry keeps only a hash of it.

A CI token may publish, and nothing else of an account:

- `bell publish` takes it.
- `bell unpublish` refuses it with `token-kind-refused`; unpublish with the login of a person instead.
- `bell whoami` refuses it with `token-kind-refused` too, so it is no way to test a CI token.

`bell install`, `bell search`, and `bell info` read public packages without any token. A CI token reads no private package; a job takes a [read token](#private-packages) for that.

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

      - name: Build
        run: bell build

      - name: Publish
        run: bell publish
```

## Private packages

A job that installs [private packages](/docs/publishing#private-packages) needs a read token of their scope. An owner of the scope creates it on the website. Store it as the secret `RATTLEBELL_READ_TOKEN` of the repository, and give it to the steps that read packages alone:

```yaml
- name: Install dependencies
  run: bell install
  env:
    RATTLEBELL_READ_TOKEN: ${{ secrets.RATTLEBELL_READ_TOKEN }}
```

Besides `bell install`, a step with `bell audit`, `bell fetch`, or `bell diff` needs it too. `bell build`, `bell test`, and `bell check` work with what is installed, so leave it out there: they run or compile code of others.

A job that also publishes sets both variables. The CI token publishes and reads nothing private, and the read token reads and publishes nothing:

```yaml
- name: Publish
  run: bell publish --private --wait
  env:
    RATTLEBELL_TOKEN: ${{ secrets.RATTLEBELL_TOKEN }}
    RATTLEBELL_READ_TOKEN: ${{ secrets.RATTLEBELL_READ_TOKEN }}
```

- `--private` is needed for [the first version](/docs/publishing#publish-a-private-package) alone. Left in, it makes sure that no later one is published for everybody.
- Only `--wait` needs the read token here. Without the option, the CI token is enough.
- With a [trusted publisher](#publishing-without-a-stored-token), leave out `RATTLEBELL_TOKEN`. The token of the job reads nothing private either, so the read token stays.

A read token reads one scope, and `bell` reads with one token per run, so one install cannot read the private packages of two scopes through read tokens.

**Pull requests from forks.** GitHub gives them no secret, so an install of a private package fails there with `not-found`. Do not work around that with `pull_request_target`: the code of the fork could then read the token and the packages.

**The cache of a public repository.** A pull request from a fork can restore the caches of the branch it targets. A cached store then shows your private packages to whoever opens one. So in a public repository, leave [the cache of the store](#caching-the-store) out of every job that installs private packages.

## The frozen lockfile

In CI, `bell install` uses `rattlebell.lock` as it stands. It is frozen when the environment sets `CI` to any value but an empty one, `0`, or `false`. GitHub Actions sets `CI=true`. A frozen install fails with `lockfile-frozen` when `rattlebell.lock` is missing or no longer fits `rattlebell.json`, instead of changing it, and with `version-not-accepted` when a locked version does not pass the [platform checks](/docs/platform-checks#what-an-install-takes). Run `bell install` on your machine and commit the new lockfile.

When the cache restores a registry package to the store, `bell install` can skip the download of its tarball. It still asks the registry whether the locked version passes the platform checks. For a job without a network, see [Offline](/docs/offline#in-ci).

For a [path dependency](/docs/dependencies#path-dependencies), check out the same revision of the package at the same relative path. For example, if `app/rattlebell.json` names `../strings`, check out `app` and `strings` side by side. A frozen install uses the files it finds in `strings`.

To let a run in CI change the lockfile, lift the freeze:

```sh
bell install --no-frozen-lockfile
```

See [Lockfile](/docs/lockfile#frozen-lockfile).

## Auditing the locked packages

A frozen install still installs a version a [security advisory](/docs/advisories) reaches, and one its owner [yanked](/docs/unpublishing#yanking). To fail the job on either, add a step with [bell audit](/docs/installing#bell-audit). It needs only `rattlebell.json` and `rattlebell.lock`, so it can stand before `bell install`:

```yaml
- name: Audit the locked packages
  run: bell audit
```

It exits with 2 when an advisory reaches a locked version, or one is yanked, unpublished, not listed by its registry, or not accepted by the platform, and with 3 when it found only packages the project waives itself in `unsafeDependencies` or `failedProofDependencies`. To let these pass, accept the status 3:

```yaml
- name: Audit the locked packages
  run: bell audit || test $? -eq 3
```

Every advisory fails the job by default, whatever its severity. To fail only from a severity on, name it:

```yaml
- name: Audit the locked packages
  run: bell audit --severity high
```

An advisory below `high` is then still listed and does not change the status. To let waived packages pass too, add `|| test $? -eq 3` here as well.

An owner can yank a version or file an advisory at any time, so run the step on a schedule too, not only on a push.

[bell audit --fix](/docs/installing#bell-audit---fix) in a job goes on without a question and changes `rattlebell.lock` there, also where the lockfile is frozen. That is of use in a job that commits the changed lockfile, such as a scheduled one that opens a pull request with it. In a job that does not, the fix is lost with the runner, and the repository keeps the affected version. The command still exits with 2 where a finding is left, so commit the lockfile before the status ends the job.

## Caching the store

The store is the folder `store` in `RATTLEBELL_HOME`, by default `~/.rattlebell/store`. A run that restores it from a cache downloads only the packages the cache lacks. The folder also holds what `bell build` [keeps for its next run](/docs/building#where-it-keeps-its-files), so the cache carries that too; `bell check` reads none of it. And it holds the last answers of the registry, which only a run with [--offline](/docs/offline) reads.

Cache the folder `store` alone, not all of `RATTLEBELL_HOME`: the folder also holds `credentials.json`, the token of a `bell login`. `RATTLEBELL_TOKEN` and `RATTLEBELL_READ_TOKEN` write nothing there. In a public repository, cache no store that holds [private packages](#private-packages).

`bell` checks each tarball against the integrity of the lockfile when it adds the package to the store, and takes a package that is already in the store as it stands. A restored cache is therefore trusted as it is. Key it by the hash of `rattlebell.lock`, as the example below does.

Toolchains live outside that folder, in `~/.rattlebell/compilers`. The cache of the example does not hold them, so each run downloads what its commands need: the toolchain for `bell build`, and its proof kit too for a command that [needs it](/docs/toolchains#proof-kits), such as `bell check`. To cache them as well, add a second step with a key of its own, which you change with the pin:

```yaml
- uses: actions/cache@v4
  with:
    path: ~/.rattlebell/compilers
    key: rattlebell-compilers-${{ runner.os }}-rattle-foundation@0.1.0-preview.3
```

Each run then restores that cache in place of the download. With the proof kit it holds about 3.3 GB of files before compression, which count toward the cache storage of your repository. `bell` takes a restored toolchain as it stands too.

## Building

`bell build` takes the toolchain the lockfile names and downloads it when the machine lacks it, so it needs no step before it. The project must pin one: run `bell toolchain install` on your machine and commit `rattlebell.json` and `rattlebell.lock`.

[Where the compiler runs](/docs/building#where-the-compiler-runs) says what the runner needs.

On GitHub Actions, a build that fails with [compiler errors](/docs/json-output#compiler-errors-in-a-project) marks each error in your sources at its file, line and column. Errors of a dependency or without a location appear on the step. The same applies when the compiler rejects sources during `bell run`, `bell test`, `bell lint` or the reading of functions for `bell mutate`. With `--json`, read the errors in `error.rejectedSources` instead. The command writes no annotations in that mode.

## Checking the format

`bell fmt --check` fails the job when a source is not formatted, and changes nothing. It downloads the pinned toolchain when the machine lacks it, and needs no `bell install` before it. In GitHub Actions it marks the first line that needs formatting in each file. See [Formatting](/docs/formatting#check-in-ci).

## Running the tests

`bell test` runs the tests of the package and fails the job when one failed. It downloads the pinned toolchain when the machine lacks it, and never its proof kit. A test tries some inputs, so it takes the place of no proof; see [Testing](/docs/testing).

On GitHub Actions, `bell test` writes an [error annotation](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands#setting-an-error-message) for each failed test. The annotation points to the failing line when it belongs to your package. A failure in a dependency, one without a source location or a run that fails `--fail-on-empty` appears on the step. Use `--json` to read the results in a script without annotations.

If the job collects [JUnit reports](/docs/testing#save-a-junit-report), use `bell test --junit reports/tests.xml` in a fresh workspace. Collect the report even when a test fails and keep the exit status of `bell test`. The report can contain what a failed test printed.

To [split tests across jobs](/docs/testing#split-the-targets-across-jobs), run `bell test --shard 1/2` and `bell test --shard 2/2` in separate checkouts of the same revision. Keep both exit statuses. Give each job a separate report path if you collect JUnit files.

## Checking the proofs

To prove the package in CI, run `bell check`, not `bell prove`. `bell prove` is for the person who writes the proofs: it shows the open goals and gives no verdict. `bell check` downloads the proof kit of the pinned toolchain when the machine lacks it. The toolchain with its proof kit takes about 3.3 GB on the disk of the runner; see [Caching the store](#caching-the-store). See [Checking](/docs/checking) and [Proving](/docs/proving).

On GitHub Actions, `bell check` and `bell prove` write an error annotation for each open goal the proof lists and each source the compiler rejects. Findings in your project come first and point to the source line when the compiler gives a location. A finding in a dependency names that package on the step, even if your project has a file at the same path. The log still gives the full report. With `--json` there are no annotations.

To require a clause on each public function in the library, run [`bell docs --contract-coverage --fail-on-missing`](/docs/documenting#check-contract-coverage). It also fails if the compiler cannot read a whole contract or the selection includes no public functions. GitHub Actions shows each gap at the declaration in your project. Add [`--sarif reports/contracts.sarif`](/docs/documenting#save-a-sarif-report) to keep the findings and counts, including when the job fails.

To check whether public contracts allow different outcomes for the same inputs, run [bell strength](/docs/contract-strength#exit-status) with `--fail-on-loose`. The job accepts a deliberate choice marked with a reason. It fails on an unmarked choice, an open question or an empty result. Add [`--sarif reports/strength.sarif`](/docs/contract-strength#save-a-sarif-report) to keep the findings and exit status as an artifact.

To see which changes to the code pass the proof, a job of its own can run `bell mutate --fail-on-survivors`. On GitHub Actions, [bell mutate](/docs/mutating#use-in-ci) marks surviving and undecided changes in the source and a timeout on the step. The annotations are warnings by default and errors with `--fail-on-survivors`. Add [`--sarif reports/mutations.sarif`](/docs/mutating#save-a-sarif-report) to keep those findings and a count of the changes left untried.

Building, proving, linting, comparing or [documenting](/docs/documenting) contracts, and [bell capabilities](/docs/capabilities) hand the source of every package to the compiler, with the rights of the job, and a test runs code of those packages. `bell add`, `bell update`, and `bell audit --fix` hand it the changed packages where the runner holds the toolchain. So give a job that runs on a pull request from a fork no secret and no `id-token: write`; see [Security](/docs/security#building-and-proving-a-package).

## Comparing the contracts

`bell diff --fail-on-weaker` fails the job of a library when a contract promises less than in the newest published version, or asks for more. It exits with 3 when only unknown changes are left, which no comparison of texts can call safe. To let these pass, accept the status 3:

```yaml
- name: Compare the contracts
  run: bell diff --fail-on-weaker || test $? -eq 3
```

See [Comparing contracts](/docs/comparing-contracts#in-ci).

## Linting

`bell check` accepts a contract that promises nothing, since it holds. [bell lint](/docs/linting) finds such a contract, and shows it at its line in a pull request:

```yaml
- name: Lint
  run: bell lint --allow-code-warnings
```

The step fails for a lint of a contract, for one the project denies or for an error of the command. Other warnings on code still appear in the log and on the changed lines. Leave out `--allow-code-warnings` to fail the step for those warnings too.

To keep the whole list as an artifact, add [`--sarif reports/lints.sarif`](/docs/linting#save-a-sarif-report). Collect it even when a lint failed the step.

## Exit status

Every status other than 0 fails the job. `bell` exits with 0 when a command succeeds and 1 when it fails; some commands have [statuses of their own](/docs/json-output#exit-status). With `--json`, the outcome is one line of JSON on stdout; see [JSON output](/docs/json-output).

## A workflow of GitHub Actions

This workflow installs, builds, tests, and proves on every push and pull request, checks the package with `bell publish --dry-run`, and publishes for a tag such as `v1.2.0`. A version number is published once, so raise `version` in `rattlebell.json` with `bell version` before you push the tag; see [Publishing](/docs/publishing).

A project from `bell new`, or from `bell init` in a folder without sources, holds it already, as `.github/workflows/package.yml`; see [Starting a project](/docs/starting-a-project#the-files). In any other project, write it there yourself.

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

      - name: Build
        run: bell build

      - name: Test
        run: bell test

      - name: Prove
        run: bell check

      - name: Check the package
        if: ${{ !startsWith(github.ref, 'refs/tags/v') }}
        run: bell publish --dry-run

      - name: Publish
        if: ${{ startsWith(github.ref, 'refs/tags/v') }}
        run: bell publish
        env:
          RATTLEBELL_TOKEN: ${{ secrets.RATTLEBELL_TOKEN }}
```
