# Manifest

This page describes `rattlebell.json`, the manifest of a package, with every key, its meaning, and its default.

Every project has one `rattlebell.json` in its root folder. `bell new` creates it in a new folder, and `bell init` in the current one, with the newest release of the Rattle compiler that can prove as its [rattle](#rattle); see [Starting a project](/docs/starting-a-project). `bell init --from` takes the fields from the project file of another Rattle tool; see [Moving to rattlebell](/docs/moving-to-rattlebell). A key the manifest does not know is refused, so a typo fails loudly instead of being ignored.

`rattlebell.json` is the only manifest of a project: `bell` writes no `Rattle.json` there and reads one only for `bell init --from`, so `cargo rattle` run by hand in a project needs one you write yourself.

In each JSON object, write a key only once. If a merge leaves two `dependencies` keys, combine their entries under one key. `bell` reports both lines before it changes the project or packs it. A UTF-8 byte order mark at the start of the file is allowed and stays out of the package.

## Example

```json
{
  "name": "acme__file_path",
  "version": "1.2.0",
  "description": "Paths of files, parsed and joined without surprises.",
  "license": "MIT OR Apache-2.0",
  "repository": "https://github.com/acme/file_path",
  "readme": "docs/OVERVIEW.md",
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

## Completion in an editor

A JSON Schema of `rattlebell.json` lets an editor complete the keys, show their descriptions, and mark a mistyped key. For VS Code, add this to the `settings.json` of your user, or to `.vscode/settings.json` of the project:

```json
{
  "json.schemas": [
    {
      "fileMatch": ["rattlebell.json"],
      "url": "https://raw.githubusercontent.com/rattlebell/rattlebell/main/packages/contract/schema/rattlebell.json"
    }
  ]
}
```

It needs no extension. The [extension for VS Code](/docs/vscode) brings the schema with it, and completes package names and version ranges too.

A `$schema` key in `rattlebell.json` is no way to do it: `bell` refuses it like any key it does not know.

The editor does not find every fault, such as a range that does not parse, a license that is no SPDX expression, a URL without a valid host, or a name in two lists of dependencies. The next `bell` command that reads the manifest names those.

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

### readme

The Markdown file the package page shows as the README, as a path from the root of the package, such as `docs/OVERVIEW.md`. Defaults to `null`: the page then shows the `README.md` at the root of the package, and no README when the package carries none. No value hides a `README.md` the package carries: the page shows either that file or the one the key names. See [The README of a package](/docs/finding-packages#the-readme-of-a-package).

The package has to [carry](/docs/publishing#what-a-package-carries) the file, and its name has to end in `.md`, in lower case. Write the plain path, `docs/OVERVIEW.md` and not `./docs/OVERVIEW.md`, in the upper and lower case the file has on disk. `bell pack`, `bell publish`, and the registry refuse any other value with `invalid-manifest`.

A `bell` before version 0.9.0 cannot build a project that installs a version whose `rattlebell.json` names this key, because it refuses a key it does not know in an installed package too.

### keywords

A list of keywords that help people find the package. Defaults to `[]`. The package page and `bell info` show them.

The registry indexes the first 16 distinct keywords in their normal form: NFKC, lower case, trimmed, and each run of spaces one hyphen, so `Machine Learning` and `machine-learning` are one keyword. A keyword in normal form has up to 50 letters, digits, and `-` `_` `.` `+` `#`, and starts with a letter or a digit, such as `parser`, `c++`, or `c#`. The registry shows any other keyword but does not index it, and none past the first 16.

A reader finds the package by an indexed keyword on the search page, `/packages?keyword=parser`, with `bell search --keyword parser`, and from the package page, where each indexed keyword links to its search.

### root

The root file of the main crate, the one named like the package. Defaults to `src/lib.rt`. Beside its main crate, a package can bring [programs](#programs) and [internal crates](#internal-crates). The tools of Rattle take four paths:

- `src/lib.rt` and `src/lib.rs` make a library;
- `src/main.rt` and `src/main.rs` make a program.

Only the selected root goes into a build or a proof. If you also have one of the other three files, `bell` names it in a notice. The archive still includes it. To turn a library into a program, set `"root": "src/main.rt"`. To keep the library and add a program, put the program in a folder such as `bins/serve/src/main.rt`.

The manifest takes any other path inside the package too, but such a package does not build: `bell build` ends with `build-failed`, and the package and each one above it are [uncheckable](/docs/checking#the-four-answers).

### targets

A list of targets of the package. Defaults to `[]`.

### proof

What the publisher declares about the proofs of the crate. The website shows it as declared and not verified: the registry checks none of it. The platform checks the proofs by a build of its own; see [Platform checks](/docs/platform-checks). Defaults to `null`. Its fields:

- `proved`: Whether the publisher declares the crate proved, `true` or `false`. Required.
- `unprovedModules`: The modules without a proof. Defaults to `[]`.
- `axioms`: The axioms the proofs rest on. Defaults to `[]`.

The declaration speaks for the whole package, its [internal crates](#internal-crates) included. In both lists, write a module of an internal crate with the name of its crate in front, such as `acme__http___codec.net`.

One entry in `unprovedModules` or `axioms` makes the package, and each one above it, `uncheckable` for `bell check` and for the platform, since the proof system checks neither. Such a package installs only through [unsafeDependencies](#unsafedependencies); see [The states](/docs/platform-checks#the-states).

### minimumReleaseAgeHours

The minimum age in hours of a version before it is installed. A version younger than this is not installed, unless `minimumReleaseAgeExclude` names its package or the version closes a security advisory. Defaults to `72`. The value is an integer from 0 through 2329610472, the largest age whose end still fits a Date for every `publishedAt` the schema accepts, and a larger value is refused as an invalid manifest. See [Minimum release age](/docs/dependencies#minimum-release-age).

### minimumReleaseAgeExclude

The packages the minimum release age does not hold back. Each entry is a package name, or `scope__*` for every package of a scope. Defaults to `[]`. [bell add --allow-young](/docs/dependencies#take-a-young-version-now) writes the entries a young version needs, and you remove them again by hand.

### private

`true` marks a package that is never published, such as an application. `bell publish`, `bell publish --dry-run`, and `bell pack` refuse it with `private-package-refused` before they pack anything, and the registry refuses it too. Defaults to `false`.

With `false` the package publishes as usual. A published `rattlebell.json` never carries the key: `bell publish` and `bell pack` leave `"private": false` out of the `rattlebell.json` they pack, while the file in the project keeps it.

The key does not make a [private package](/docs/publishing#private-packages), which is published, but only for the members of its scope. For that, leave the key out and run `bell publish --private`.

### rattle

The pin: the release of the Rattle compiler that builds and checks the project, as its distribution and its version joined by `@`, such as `rattle-foundation@0.1.0-preview.3`. The distribution `rattle-foundation` is the [Rattle Foundation](https://github.com/rattle-foundation/rattle), the only one a project can pin. Defaults to `null`.

`bell new` and `bell init` write the newest release the registry lists with a [proof kit](/docs/toolchains#proof-kits), or the newest one while none has a kit. When the registry does not answer or lists none, they write the manifest without a pin and say why; see [Starting a project](/docs/starting-a-project#without-the-registry). `bell toolchain install` sets the pin then, and changes it later; `bell toolchain ls` lists the releases. See [Toolchains](/docs/toolchains). The commit and the hashes of the release stand in [rattlebell.lock](/docs/lockfile#toolchain).

The pin also decides which versions an install takes: the ones the platform accepted with this Rattle; see [The Rattle that counts](/docs/installing#the-rattle-that-counts).

The key belongs to the project alone. A published `rattlebell.json` never carries it: `bell publish` and `bell pack` leave it out of the `rattlebell.json` they pack. Only the pin of the root project counts, so a path dependency that names its own `rattle`, of any form, is built with the toolchain of the root project.

A pin that is a commit alone, the form `bell` read before version 0.9.0, ends every command that reads it with `invalid-manifest`; see [Moving a project](/docs/installing#moving-a-project-of-bell-before-090).

### scripts

The scripts of the project: shell commands that `bell run` starts by their names. Each key is the name of a script, and each value its command. See [bell run](/docs/running#scripts). An example:

```json
{
  "scripts": {
    "dev": "bell run --bin serve -- --port 8000",
    "docs:build": "mkdocs build"
  }
}
```

- A name has up to 64 characters: letters, digits, `-`, `_`, `.`, and `:`, with a letter or a digit first.
- A command is one line that is not blank. It holds no control character but a tab, and none that reorders the text on the screen.

Anything else ends with `invalid-manifest`. Defaults to `{}`.

The key belongs to the project alone. A published `rattlebell.json` never carries it: `bell publish` and `bell pack` leave it out of the `rattlebell.json` they pack. The scripts of a dependency never count, those of a path dependency included.

A `bell` older than the key refuses a `rattlebell.json` that holds it, and its fix says to remove the key. So everyone who works on the project needs a `bell` that knows it, and so does its CI.

### dependencies

The dependencies of the package, at most 64 entries. Each key is a package name, and each value is either a semver range of the registry, such as `"^2.1.0"`, or a path for local work, such as `{ "path": "../foo" }`. The `path` is the folder of another package on this machine, relative to the folder of this manifest. The path form may also name a `version`, such as `{ "path": "../foo", "version": "^1.0.0" }`. The `version` is a range the package in the folder must satisfy, which `bell publish` publishes in place of the path. A publish refuses a path dependency without a `version`. Defaults to `{}`. See [Dependencies](/docs/dependencies).

### unsafeDependencies

The dependencies the project builds with although the platform has not accepted them, or not with the pinned `rattle`, or not together with the other versions of the graph. An entry covers its own package only, and no package above it. Each key is a package name, and each value is a semver range of the registry, such as `"^2.1.0"`, never a path. An entry never takes a version the platform refused. A name stands in one of `dependencies`, `unsafeDependencies`, and `failedProofDependencies` only. `bell add <name> --unsafe` writes an entry here. A published `rattlebell.json` carries the entries in `dependencies`. Defaults to `{}`. See [rattle](#rattle) and [Platform checks](/docs/platform-checks#unsafe-dependencies).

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

- A program uses the `dependencies` of the package. Where the root is a library, it uses that too, by the name of its crate, such as `use acme__http::listen;`, and it can use the [internal crates](#internal-crates) of the package.
- Its contracts and proofs stand in its own folder, in `specs/`, `lemmas/`, and `proofs/`, as those of the root stand beside `src/`.
- A name has up to 64 characters: lower-case letters and digits, in segments joined by single underscores.
- A package whose root file is `src/main.rt` is a program too, named like the package without its scope, so `http` for `@acme/http`. No folder below `bins/` can take that name.
- A package has at most 32 programs, the one of its root file included.

Each command that [runs the compiler](/docs/building#where-the-compiler-runs), and the platform, take every program of the package, and [bell run](/docs/running#several-programs) starts one of them. So what looks like a program and is none is an error of the package: a folder without a root file, or with both, a `.rt` or `.rs` file right in `bins/`, a name no program can have, or a link. Any other file, such as a `README.md`, and a name that starts with a dot are left alone.

The programs of a package you depend on are no part of your project, so a build, a proof, a lint run, a mutation run, and a publish leave them out. `bell run <name>` builds and starts [one of a direct dependency](/docs/running#a-program-of-a-dependency). [bell x](/docs/published-programs) runs a program of a published package.

## Internal crates

A package can divide its code into internal crates, which no other package can use. Each folder below `crates/` is one, with `src/lib.rt` or `src/lib.rs` as its root file. The folder names the crate, and no key of the manifest does:

```text
rattlebell.json
src/lib.rt
crates/codec/src/lib.rt
crates/codec/specs/Lib.antt
crates/codec/proofs/Lib.antt
crates/wire/src/lib.rt
bins/serve/src/main.rt
```

The name of an internal crate is that of the package and that of the folder, joined by three underscores: `crates/codec` of `@acme/http` is the crate `acme__http___codec`. A source writes that name, and can give it a short one:

```text
use acme__http___codec as codec;
```

- Its own sources call it `crate`, since the whole name holds in the crates that use it alone.
- Its contracts and proofs stand in its own folder, in `specs/`, `lemmas/`, and `proofs/`. A proof imports them by the name of the crate, such as `Rattle.acme__http___codec.specs`.
- The name of the folder is lower-case letters and digits, in segments joined by single underscores.
- The whole name, such as `acme__http___codec`, has at most 64 characters.
- The `dependencies` of the package count for all of its crates, so an internal crate can use each of them.
- A package you pack or publish has at most 32 internal crates, and the platform holds it to that too. On your machine, a build, a check, and a proof set no limit.

Each command that [runs the compiler](/docs/building#where-the-compiler-runs), and the platform, take every internal crate of the package, also one that nothing uses. An internal crate has no version, no check, and no answer of its own: it belongs to its package in all of them.

A `bell` before version 0.16.0 knows no internal crates. It installs a version whose main crate uses one, and the build then ends with an error of the compiler.

### Which crate can use which

`bell` reads from the sources which internal crates a crate uses, so you declare it nowhere. A crate uses `acme__http___codec` when one of its `.rt`, `.rs`, or `.antt` files holds that name outside a comment and a string.

- The main crate, each internal crate, and each [program](#programs) can use the internal crates of the package.
- An internal crate can use the main crate too, where that is a library that does not use it, directly or through another crate. So two programs can share code that builds on the library, in a folder such as `crates/support`.
- Internal crates that use each other in a circle are an error of the package, which names each step with its place.
- Where a macro expands to the name of an internal crate, write the name once in the crate that calls the macro, such as in a `use`. `bell` does not see it otherwise.

### What a dependent package sees

A package that depends on yours sees your main crate alone, and the compiler refuses `use acme__http___codec` there. What an internal crate holds reaches it only where your main crate hands it on:

- a type or a function by a line such as `pub use acme__http___codec::Frame;` in `src/`;
- a spec by a line such as `pub from Rattle.acme__http___codec.specs use total` in `specs/`.

A contract of your main crate can name a spec of an internal crate without that line, and a dependent package still proves with it. It needs the line only to write the name of the spec itself.

A project builds and proves only those internal crates of a dependency that its main crate uses, directly or through another one.

### What is no internal crate

What looks like an internal crate and is none is an error of the package:

- a folder without a root file, or with both;
- a folder with `src/main.rt` or `src/main.rs`, which belongs below `bins/`;
- a folder with a `crates/` or a `bins/` of its own;
- a name no internal crate can have;
- a `.rt`, `.rs`, or `.antt` file right in `crates/`;
- a link.

Any other file, such as a `README.md`, and a name that starts with a dot are left alone.

A folder below `crates/` with a `rattlebell.json` of its own is a package of its own and no internal crate. Your package uses it as a [path dependency](/docs/dependencies#path-dependencies), and a publish [leaves it out](/docs/publishing#what-a-package-carries).

To make a package of an internal crate:

1. Create a `rattlebell.json` in its folder, with a name of its own such as `acme__codec` and the dependencies it uses.
2. Add it to the `dependencies` of each package that uses it, such as `"acme__codec": { "path": "crates/codec", "version": "^1.0.0" }`.
3. Write the new name in the sources, `acme__codec` in place of `acme__http___codec`.

For the way back, remove its `rattlebell.json` and the path dependency, move its own dependencies into those of the package around it, and write the name with three underscores again.
