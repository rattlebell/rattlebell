# Dependencies

This page explains how dependencies are declared, how their ranges resolve, how `bell tree` shows the whole graph of them, and which new versions the minimum release age holds back.

## Declaring a dependency

The dependencies of a package stand under `dependencies` in [rattlebell.json](/docs/manifest). Add and remove them with `bell add` and `bell remove`, which change `rattlebell.json` and then install:

```sh
bell add file_path
bell add @acme/strings@^2.1.0
bell remove file_path
```

`bell add <name>[@<range>]...` takes one or more names, each with an optional range. `bell remove <name>...` takes one or more names.

Both read the project again right before they write it, so an edit you make to `rattlebell.json` while they resolve stays, and they resolve again for it. When the edit leaves `rattlebell.json` invalid, they end with its error and write neither `rattlebell.json` nor `rattlebell.lock`.

Where the toolchain is on your machine, `bell add` also warns when a package it brings in or moves may do more to your machine than before, such as IO. It adds the package all the same. See [Capabilities](/docs/capabilities#the-warning-of-a-gained-capability).

## Resolving ranges

A range resolves to the newest version of the registry that matches it and is not [yanked](/docs/unpublishing#yanking); a version the lockfile holds stays, also when it is yanked. A version the platform has not accepted, or accepted only with another compiler than the one your project pins, is no candidate, unless your project lists the package in `unsafeDependencies`, which `bell add <name> --unsafe` does, or, for one refused version, in [failedProofDependencies](/docs/platform-checks#a-version-whose-proof-failed); see [The Rattle that counts](/docs/installing#the-rattle-that-counts) and [Platform checks](/docs/platform-checks#what-an-install-takes). The versions of the graph must also be ones the platform accepted together, so a range can resolve to an older version than its newest; see [Versions accepted together](/docs/platform-checks#versions-accepted-together). All ranges on one name resolve to one version over the whole graph of dependencies, because a build holds each crate name once. When no single version satisfies every range on a name, the install fails with a named conflict, the error `resolution-conflict`, which can suggest an [override](#overrides). When versions satisfy the ranges, but the platform accepted no such graph, it fails with `version-not-accepted`; see [When no accepted graph exists](/docs/platform-checks#when-no-accepted-graph-exists).

The search for these versions tries at most 20,000 of them. When it reaches that bound, the install fails with `resolution-gave-up`: it found no versions that fit together, and it did not prove that there are none. The message names the packages that contradicted each other most. Narrow the range on one of them in `rattlebell.json`, so that fewer versions fit, or force one range for the whole graph with an [override](#overrides); `bell info <name>` lists the versions of a package.

A newer version inside a range can still break the proof of your project. `bell update` warns where one [promises less](/docs/installing#contracts-that-got-weaker) than the locked version. When several packages moved at once and `bell check` now refuses the project, [bell bisect](/docs/finding-a-broken-update) finds the one at fault.

## Overrides

When two dependencies ask for ranges on one name that share no version, the install stops with `resolution-conflict`. bell tries the declared ranges as overrides, starting with the one that admits the newest published version. It suggests a range only if the whole project resolves with it. If none works, change the ranges or choose other versions of the packages that ask for them.

An override under `overrides` in [rattlebell.json](/docs/manifest) gives the range the resolver takes for a name in place of every range the graph declares on it.

```json
{
  "dependencies": {
    "file_path": "^1.2.0",
    "acme__glob": "^3.0.0"
  },
  "overrides": {
    "acme__strings": "^2.1.0"
  }
}
```

An override applies only to a name the graph declares; it adds no dependency. The minimum release age holds for an overridden package as for any other. An override changes a range and waives no platform check: inside its range, a version is still taken only with the versions the platform [accepted it with](/docs/platform-checks#versions-accepted-together). Only the manifest of your project counts: an override in the manifest of a dependency has no effect, and `bell pack` and `bell publish` pack your `rattlebell.json` without its overrides. The lockfile records the overrides it was resolved under; see [Lockfile](/docs/lockfile).

An override forces a version that a dependency did not declare, so it can break that dependency. Take it as the way out until the publisher of the dependency widens its range.

## Why a package is in the graph

A package deep in the graph can decide the version of a name for every package, and a `resolution-conflict` can name packages you never added. `bell why <name>` shows every chain of dependencies from your project to a package, shortest first, with the locked version or path of each package on the way:

```sh
$ bell why itoa
itoa 0.4.0 is in the graph of my_app through 2 chains
my_app → serde 1.2.3 → itoa 0.4.0
my_app → @acme/strings 2.1.0 → serde 1.2.3 → itoa 0.4.0
```

To see a few explanations in the usual order, run `bell why itoa --limit 3`. It stops when it knows whether a fourth chain exists. Use this on projects where shared dependencies create many ways to reach the same package.

For just one explanation, run `bell why itoa --shortest`. It follows a shortest chain without listing all the others, which can save time when many packages share dependencies. Where several chains are equally short, it takes the first by package name, the same one as `bell audit`.

It reads only `rattlebell.json` and [rattlebell.lock](/docs/lockfile) and sends no request to the registry, so run `bell install` first. A name the lockfile does not hold fails with the error `not-in-graph`. With `--json`, the result holds the chains as data, each from a direct dependency of the project to the package, with the locked entry of each package.

## The whole tree

`bell tree` shows the whole graph of dependencies: the direct dependencies of your project by name, and below each package the packages it depends on, each with its locked version or path. On a terminal it draws a tree; in a pipe or in CI, it prints one line for each way from the project down to where a branch ends:

```sh
$ bell tree
my_app → @acme/strings 2.1.0 → serde 1.2.3 → itoa 0.4.0
my_app → @acme/strings 2.1.0 → serde 1.2.3 → text 2.0.3 (in unsafeDependencies)
my_app → serde 1.2.3 (shown above)
my_app → text 2.0.3 (in unsafeDependencies)
```

A package whose platform check your project waives carries the list that waives it at every place it stands: `(in unsafeDependencies)` for an [unsafe dependency](/docs/platform-checks#unsafe-dependencies), and `(in failedProofDependencies)` for [a version whose proof failed](/docs/platform-checks#a-version-whose-proof-failed). `not installed` stands in place of the version when `rattlebell.lock` holds no entry for the package.

The dependencies of a package are drawn once. Later references end in `(shown above)`.

`--depth <levels>` draws only so many levels, and `--depth 1` the direct dependencies alone. A package whose dependencies the depth cuts off says so on its line, such as `(2 dependencies not shown)`:

```sh
$ bell tree --depth 1
my_app → @acme/strings 2.1.0 (1 dependency not shown)
my_app → serde 1.2.3 (2 dependencies not shown)
my_app → text 2.0.3 (in unsafeDependencies)
```

With a depth limit, a shared package expands on a shortest path from the start. If a longer path reaches it first and has room for more levels, `(shown below)` points to that expansion. This keeps every package within the requested depth visible in both the text and the DOT graph.

To see what one package brings in, give its name, even for an indirect dependency. The tree starts at that package. `--depth` counts the levels below it.

```sh
$ bell tree serde --depth 1
serde 1.2.3 → itoa 0.4.0
serde 1.2.3 → text 2.0.3 (in unsafeDependencies)
```

The list beside `text` still says which check **your project** waives. To see how `serde` itself came in, use `bell why serde`.

Like `bell why`, `bell tree` reads only `rattlebell.json` and `rattlebell.lock` and sends no request to the registry, so run `bell install` first. With `--json`, the result holds the whole selected graph even with `--depth`. See [The graph of a project](/docs/json-output#the-graph-of-a-project).

### Find the packages that depend on one package

Use `bell tree <name> --invert` before updating a dependency to see which packages use it. Each arrow points from a package to one that depends on it. A branch reaches the project when it comes to a direct dependency.

```sh
$ bell tree itoa --invert
itoa 0.4.0 → serde 1.2.3 → my_app
itoa 0.4.0 → serde 1.2.3 → @acme/strings 2.1.0 → my_app
```

Use `--depth 1` for direct users alone. The tree expands a shared package once, even when many chains lead through it. Use [bell why](#why-a-package-is-in-the-graph) to read every chain from the project instead.

### Draw the graph

Use `bell tree --dot` to see which packages share a dependency. Save the graph as text or pipe it to Graphviz to draw a picture.

```sh
bell tree --dot > dependencies.dot
bell tree --dot | dot -Tsvg -o dependencies.svg
bell tree @acme/strings --depth 2 --dot | dot -Tsvg -o strings.svg
```

Only the last two examples need Graphviz. Each box gives a package with its version or path, and each arrow goes from a package to one it depends on. With `--invert` the arrows point the other way, towards the project. A thicker border marks the start. With `--depth`, the level of a shared package is its shortest distance from the start. A box at the last level says how many dependencies the drawing leaves out there.

## Minimum release age

A version younger than `minimumReleaseAgeHours` (72 hours by default) is not installed, unless it is [the fix of a security advisory](#the-fix-of-a-security-advisory). This keeps a freshly published, possibly malicious version out of your build until it had time to be noticed. To take new versions of a package at once, name the package in `minimumReleaseAgeExclude`, or name every package of a scope as `scope__*`:

```json
{
  "minimumReleaseAgeHours": 72,
  "minimumReleaseAgeExclude": ["file_path", "acme__*"]
}
```

When a newer version is proved and only its age holds it back, `bell` says so, with the time an install takes it from. An install that takes an older version ends with how to take the newer one now:

```text
  ▲ Passed over versions of 1 package
    took foo 1.2.0, passed over 1.3.0 (proved, but younger than the minimum release age until
    2026-12-28T09:57:00.922Z, in 42 hours)

  ▲ 1 version is younger than the minimum release age
    To take foo 1.3.0 now, run bell add --allow-young foo@^1.2.0.
```

Where `bell add --allow-young` cannot take every version held back, as for a package further down the graph, the notice names the entries for `minimumReleaseAgeExclude` instead, and the commands to run after you added them. The advice stands once, whatever the number of packages, and its entries cover each dependency that is too young as well: for two or more packages of one scope it names the scope, as `"acme__*"`.

When no version of a range is old enough and none is the fix of an advisory, the install fails with `release-age-unmet`, which names the newest proved version, the time an install takes it from, and how to take it now.

A young version the platform has not accepted is named with its state instead, such as `(its check at the platform still runs)`: neither its age nor an entry in `minimumReleaseAgeExclude` lets it in.

### The fix of a security advisory

The version that closes a [security advisory](/docs/advisories) skips the minimum release age. Where `bell` would otherwise keep or take a version an advisory reaches, it takes the nearest newer version none reaches, however young that is, and says so:

```text
▲ Skipped the minimum release age to close an advisory: 1 package
  json 1.0.1, published 3 hours ago, closes RATTLEBELL-2026-0001 (high): A crafted path escapes the
  folder it is joined to.
```

It needs no `--allow-young` and no entry in `minimumReleaseAgeExclude`, and `bell` writes none. The severity of the advisory makes no difference. The exception holds in every command that chooses versions, such as `bell add`, `bell update`, [bell audit --fix](/docs/installing#bell-audit---fix), a `bell install` without a lockfile, and [bell x](/docs/published-programs). An install from a lockfile moves nothing. [Security](/docs/security#advisories) says what the exception costs.

It holds for that one version alone:

- **Only in place of an affected version.** Once the affected versions are yanked, the fix skips the age only where the lockfile or this machine still holds one of them. [A new install](/docs/advisories#a-weakness-nobody-knows-yet) would take none of them, so the fix waits there.
- **Only the nearest fix.** A second young version behind it waits, and so does each young version of a package no advisory reaches. A newer version that is old enough and that no advisory reaches goes first.
- **Every other rule stays.** The fix has to be in the range, not yanked, and accepted by the platform with its proofs. An entry in `unsafeDependencies` or `failedProofDependencies` does not stand in for the proof here.
- **The registry has to say so.** Where it sends [no word on advisories](/docs/advisories#a-registry-without-advisories), nothing skips the age.
- **A withdrawn advisory lifts nothing.** A frozen install still takes the version your lockfile holds, and no longer names it. An install that chooses versions judges it by its age again: it moves to another version, or ends with `release-age-unmet` where the range holds no other.

A fix can need a young version of another package. That one waits, since no advisory reaches its package, and the fix waits with it. The output then names what holds the fix back, and until when:

```text
▲ Closes an advisory, but waits for the minimum release age: 1 package
  json 1.0.1 closes RATTLEBELL-2026-0001 (high). An install takes it together with text 1.1.0, which
  is too young, from 2026-01-03T14:00:00.000Z, in 3 days.
```

### Take a young version now

`bell add --allow-young` takes the young version and writes the entries it needs into `minimumReleaseAgeExclude` of `rattlebell.json` itself:

```sh
bell add --allow-young file_path
```

The entries are the ones an error would propose, so they cover each dependency that is too young as well, and the output names them. They stay in `rattlebell.json` until you remove them, and lift the age of these packages for every later install too. No other command adds an entry.

- **Only where a package needs it.** `bell` takes the newest version of a package you name where that version, or one it depends on, is too young by its age, also where the lockfile holds an older one, and also where `minimumReleaseAgeExclude` lets the young version in already. For every other package the call does what `bell add` does without the option, and it writes only the entries that `minimumReleaseAgeExclude` lacks.
- **It lifts the age alone.** A version that is yanked, refused, or not accepted stays out. Beside `--unsafe` or `--allow-failed-proof`, each option lifts its own rule.
- **A failed add leaves no entry.** `bell` writes `rattlebell.json` and `rattlebell.lock` once it found the versions and downloaded them. Where only the links into the project fail after that, such as on a full disk, both files stay as written, and `bell install` finishes the work.

For a program you run without a project, [bell x --allow-young](/docs/published-programs#a-version-younger-than-72-hours) lifts the age for one call and writes nothing.

## Path dependencies

For local work, point a dependency at another package on this machine.

```sh
bell add --path ../strings
```

Give the folder relative to your current directory or as an absolute path. bell reads the name from the `rattlebell.json` in that folder, writes a path relative to your project's manifest, and installs the dependencies of both packages. Use a separate call for each folder.

For a new dependency, bell writes the path alone. If the project already declares a range for that name, bell keeps it as `version` and checks it against the local package. A dependency moves from `unsafeDependencies` or `failedProofDependencies` to `dependencies` and loses its waiver. For example, switching `acme__strings` from the registry range `^2.1.0` to the folder above gives this entry.

```json
{
  "dependencies": {
    "acme__strings": { "path": "../strings", "version": "^2.1.0" }
  }
}
```

The path is relative to the folder of `rattlebell.json`. A local build and `bell install` take the package from the folder.

With `version`, `bell install` and `bell publish` check that the package in the folder satisfies the range, and refuse with `version-unsatisfied` when it does not. `bell publish` packs the range in place of the path: the `rattlebell.json` inside the published package names `"acme__strings": "^2.1.0"`, while the file on disk keeps its path. So a repository of several packages publishes each of them without editing its manifest.

Without `version`, a publish refuses the path dependency. See [Publishing](/docs/publishing).
