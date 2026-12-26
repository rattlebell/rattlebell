# Manifest

This page describes `rattlebell.json`, the manifest of a package, with every key, its meaning, and its default.

Every project has one `rattlebell.json` in its root folder. `bell init` creates it, with the name of the folder as the name of the package and the newest release of the Rattle compiler as its [rattle](#rattle). A key the manifest does not know is refused, so a typo fails loudly instead of being ignored.

## Example

```json
{
  "name": "acme__file_path",
  "version": "1.2.0",
  "description": "Paths of files, parsed and joined without surprises.",
  "license": "MIT OR Apache-2.0",
  "repository": "https://github.com/acme/file_path",
  "keywords": ["path", "file"],
  "root": "src/lib.rt",
  "targets": [],
  "proof": {
    "proved": false,
    "unprovedModules": ["join"],
    "axioms": []
  },
  "minimumReleaseAgeHours": 72,
  "minimumReleaseAgeExclude": ["acme__*"],
  "rattle": "rattle-foundation@0.1.0-preview.3",
  "dependencies": {
    "text_utf8": "^2.1.0",
    "acme__strings": { "path": "../strings", "version": "^2.1.0" }
  }
}
```

## Keys

### name

Required. The name of the package, which is also the name of its crate. Write the crate name, such as `acme__file_path` for the package shown as `@acme/file_path`. See [Package names](/docs/package-names).

### version

Required. The version of the package, a semantic version such as `1.2.0`. A published version number is never used again; see [Publishing](/docs/publishing).

### description

Required. A description of the package in at most 300 characters.

### license

Required. The license of the package as an SPDX expression, such as `MIT` or `MIT OR Apache-2.0`.

### repository

The URL of the source repository of the package. Defaults to `null`.

The package page links an `https` or `http` URL and shows a URL of any other scheme, such as `git+ssh`, as text. `bell info` prints it as written.

### keywords

A list of keywords that help people find the package. Defaults to `[]`. The package page and `bell info` show them.

The registry indexes the first 16 distinct keywords in their normal form: NFKC, lower case, trimmed, and each run of spaces one hyphen, so `Machine Learning` and `machine-learning` are one keyword. A keyword in normal form has up to 50 letters, digits, and `-` `_` `.` `+` `#`, and starts with a letter or a digit, such as `parser`, `c++`, or `c#`. The registry shows any other keyword but does not index it, and none past the first 16.

A reader finds the package by an indexed keyword on the search page, `/packages?keyword=parser`, with `bell search --keyword parser`, and from the package page, where each indexed keyword links to its search.

### root

The root file of the crate. Defaults to `src/lib.rt`. One package is one crate, beside which it can bring [programs](#programs). The tools of Rattle take four paths:

- `src/lib.rt` and `src/lib.rs` make a library;
- `src/main.rt` and `src/main.rs` make a program.

The manifest takes any other path inside the package too, but such a package does not build: `bell build` ends with `build-failed`, and the package and each one above it are [uncheckable](/docs/checking#the-four-answers).

### targets

A list of targets of the package. Defaults to `[]`.

### proof

What the publisher declares about the proofs of the crate. The website shows it as declared and not verified: the registry checks none of it. The platform checks the proofs by a build of its own; see [Platform checks](/docs/platform-checks). Defaults to `null`. Its fields:

- `proved`: required, `true` or `false`.
- `unprovedModules`: the modules without a proof. Defaults to `[]`.
- `axioms`: the axioms the proofs rest on. Defaults to `[]`.

One entry in `unprovedModules` or `axioms` makes the package, and each one above it, `uncheckable` for `bell check` and for the platform, since the proof system checks neither. Such a package installs only through [unsafeDependencies](#unsafedependencies); see [The states](/docs/platform-checks#the-states).

### minimumReleaseAgeHours

The minimum age in hours of a version before it is installed. A version younger than this is not installed, unless `minimumReleaseAgeExclude` names its package. Defaults to `72`. The value is an integer from 0 through 2329610472, the largest age whose end still fits a Date for every `publishedAt` the schema accepts, and a larger value is refused as an invalid manifest. See [Dependencies](/docs/dependencies).

### minimumReleaseAgeExclude

The packages the minimum release age does not hold back. Each entry is a package name, or `scope__*` for every package of a scope. Defaults to `[]`.

### private

`true` marks a package that is never published, such as an application. `bell publish`, `bell publish --dry-run`, and `bell pack` refuse it with `private-package-refused` before they pack anything, and the registry refuses it too. Defaults to `false`.

With `false` the package publishes as usual. A published `rattlebell.json` never carries the key: `bell publish` and `bell pack` leave `"private": false` out of the `rattlebell.json` they pack, while the file in the project keeps it.

### rattle

The pin: the release of the Rattle compiler that builds and checks the project, as its distribution and its version joined by `@`, such as `rattle-foundation@0.1.0-preview.3`. The distribution `rattle-foundation` is the [Rattle Foundation](https://github.com/rattle-foundation/rattle), the only one a project can pin. Defaults to `null`.

`bell init` writes the newest release the registry lists. When the registry does not answer or lists none, `bell init` writes the manifest without a pin and says why. `bell toolchain install` sets the pin then, and changes it later; `bell toolchain ls` lists the releases. See [Toolchains](/docs/toolchains). The commit and the hashes of the release stand in [rattlebell.lock](/docs/lockfile#toolchain).

The pin also decides which versions an install takes: the ones the platform accepted with this Rattle; see [The Rattle that counts](/docs/installing#the-rattle-that-counts).

The key belongs to the project alone. A published `rattlebell.json` never carries it: `bell publish` and `bell pack` leave it out of the `rattlebell.json` they pack. Only the pin of the root project counts, so a path dependency that names its own `rattle`, of any form, is built with the toolchain of the root project.

A pin that is a commit alone, the form `bell` read before version 0.9.0, ends every command that reads it with `invalid-manifest`; see [Moving a project](/docs/installing#moving-a-project-of-bell-before-090).

### dependencies

The dependencies of the package, at most 64 entries. Each key is a package name, and each value is either a semver range of the registry, such as `"^2.1.0"`, or `{ "path": "../foo" }`, the folder of another package on this machine relative to the folder of this manifest, for local work. The path form may also name a `"version"`, such as `{ "path": "../foo", "version": "^1.0.0" }`: a range the package in the folder must satisfy, which `bell publish` publishes in place of the path. A publish refuses a path dependency without a `"version"`. Defaults to `{}`. See [Dependencies](/docs/dependencies).

### unsafeDependencies

The dependencies the project builds with although the platform has not accepted them, or not with the pinned [rattle](#rattle), or not together with the other versions of the graph. An entry covers its own package only, and no package above it. Each key is a package name, and each value is a semver range of the registry, such as `"^2.1.0"`, never a path. An entry never takes a version the platform refused. A name stands in one of `dependencies`, `unsafeDependencies`, and `failedProofDependencies` only. `bell add <name> --unsafe` writes an entry here. A published `rattlebell.json` carries the entries in `dependencies`. Defaults to `{}`. See [Platform checks](/docs/platform-checks#unsafe-dependencies).

### failedProofDependencies

The dependencies the project builds with although the platform refused their proofs. Each key is a package name, and each value is one exact version, such as `"2.1.0"`, never a range or a path. An entry covers its own package at that version only. `bell add <name>@<version> --allow-failed-proof` writes an entry here, once a person typed the name of the package. `bell pack` and `bell publish` refuse a project that holds an entry. Defaults to `{}`. See [Platform checks](/docs/platform-checks#a-version-whose-proof-failed).

### overrides

Ranges that replace the ranges of the graph. Each key is a package name, and each value is a semver range of the registry, such as `"^2.1.0"`. For a name it holds, the resolver takes this range in place of every range the graph declares on that name, the dependencies of the project itself included. Only the manifest of the project counts: an override in the manifest of a dependency has no effect. An override is always a range of the registry, never a path. It waives no platform check: a version inside its range is still bound to the versions the platform [accepted it with](/docs/platform-checks#versions-accepted-together). `bell pack` and `bell publish` pack `rattlebell.json` without `overrides`. Defaults to `{}`. See [Dependencies](/docs/dependencies).

## Programs

A package can bring programs beside its root, such as the command line tool of a library. Each folder below `bins/` is one, with `src/main.rt` or `src/main.rs` as its root file. The folder names the program, and no key of the manifest does:

```text
rattlebell.json
src/lib.rt
bins/migrate/src/main.rt
bins/serve/src/main.rt
bins/serve/proofs/Lib.antt
```

- A program uses the `dependencies` of the package. Where the root is a library, it uses that too, by the name of its crate, such as `use acme__http::listen;`.
- Its contracts and proofs stand in its own folder, in `specs/`, `lemmas/`, and `proofs/`, as those of the root stand beside `src/`.
- A name has up to 64 characters: lower-case letters and digits, in segments joined by single underscores.
- A package whose root file is `src/main.rt` is a program too, named like the package without its scope, so `http` for `@acme/http`. No folder below `bins/` can take that name.
- A package has at most 32 programs, the one of its root file included.

`bell build`, `bell check`, `bell prove`, and the platform take every program of the package, and [bell run](/docs/running#several-programs) starts one of them. So what looks like a program and is none is an error of the package: a folder without a root file, a `.rt` or `.rs` file right in `bins/`, a name no program can have, or a link. Any other file, such as a `README.md`, and a name that starts with a dot are left alone.

The programs of a package you depend on are no part of your project: nothing builds or proves them there.

## Rattle.json

`Rattle.json` is the manifest the tools of the Rattle Foundation read, such as the language server of an editor. You write `rattlebell.json` alone: each install writes `Rattle.json` beside it, with the project, its [programs](#programs), and every package of its graph. No command of `bell` reads it to build, check, or prove, and a published package never carries it.

The tools take no package outside the folder of the project, so each install also copies the sources of every package into `.rattlebell/rattle/<name>`. After an edit of a path dependency, or for a new program below `bins/`, run `bell install` for the editor to see it. Edit nothing in that folder: the next install replaces it.

You may commit `Rattle.json` or ignore it, since an install of the same graph writes the same file.

To take the file over, make one of these edits:

- add a setting of the tools that `bell` does not write;
- give a crate another folder;
- add or remove a library crate in the `deps` of a crate;
- lay the text out in another way.

The file is then yours, as is a link in its place: an install writes neither the file nor the copies, and says so. A changed version or a changed package alone does not make it yours, and the next install writes over it. To hand the file back, delete `Rattle.json` and run `bell install`.
