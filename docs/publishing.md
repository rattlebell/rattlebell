# Publishing

This page explains what `bell publish` packs, the limits of a package, and the checks a publish must pass.

## bell publish

```sh
bell publish
```

`bell publish` packs the project and publishes it to the registry. You need to be [logged in](/docs/logging-in), or to publish from a job of GitHub Actions through a [trusted publisher](/docs/ci#publishing-without-a-stored-token) of the package, and the name must be yours: see [Package names](/docs/package-names).

## Raise the version

```sh
bell version patch
```

A version number is published once, so each publish of a change starts with a new version. `bell version` raises `version` in [rattlebell.json](/docs/manifest) and prints the old and the new version:

- `bell version patch` raises `1.2.3` to `1.2.4`, for a fix;
- `bell version minor` raises `1.2.3` to `1.3.0`, for a new feature;
- `bell version major` raises `1.2.3` to `2.0.0`, for a breaking change;
- `bell version 2.0.0-rc.1` sets the version you name, which must be greater than the current one.

A prerelease raises to its release: `bell version minor` raises `1.3.0-rc.1` to `1.3.0`. `bell version` changes only rattlebell.json; it creates no git commit and no tag.

## Check before you publish

```sh
bell publish --dry-run
```

With `--dry-run`, `bell publish` packs and checks the package and publishes nothing. It prints the files the package would carry.

## Pack the package into a file

```sh
bell pack
```

`bell pack` writes the package into the current folder as `<name>-<version>.tgz`, named by the crate name, such as `acme__file_path-1.2.0.tgz`. The file holds the same bytes `bell publish` would send and passes the same checks. `bell pack` needs no login and sends nothing. It prints the name, the size, the integrity, and the files of the package.

If the file already exists, `bell pack` refuses and leaves it as it is. Run `bell pack --overwrite` to replace it.

A later `bell pack` or `bell publish` never carries the `.tgz` file, because the allowlist takes no `.tgz` file.

## What a package carries

A published package carries only the files the allowlist takes:

- Rattle and Rust sources: `.rt` and `.rs` files;
- `.antt` files;
- Markdown files: `.md`;
- license and notice files;
- `rattlebell.json`, `antt-project.json`, and `BUILD.bazel`.

Its [programs](/docs/manifest#programs) below `bins/` and its internal crates below `crates/` travel as sources, like the rest. It carries no binary, no script, and no symlink, and no `Rattle.json`.

A folder with a `rattlebell.json` of its own is another package, at any depth. The package carries nothing of it, and `bell pack` and `bell publish` name each such folder they left out. Publish it from its own folder. A build and a proof on your machine still read one below `src/`, `specs/`, `lemmas/`, or `proofs/`, so keep it out of these folders: the published version lacks its files. Where one of these files is the root file of the package, of a program, or of an internal crate, both commands refuse the package. A folder right below `bins/` or `crates/` with a `rattlebell.json` of its own is no program and no internal crate of this package.

`rattlebell.json` is packed without `overrides`, which only your project reads: a project that depends on the package resolves the ranges the package declares. See [Dependencies](/docs/dependencies). It is packed without the pin [rattle](/docs/manifest#rattle) too, since the project that installs the package picks the compiler, and without the [scripts](/docs/manifest#scripts), which only your project runs.

The pack moves `unsafeDependencies` into `dependencies`, so a project that installs the package needs a version of each of them that the platform accepted, or its own entry in `unsafeDependencies`. See [Platform checks](/docs/platform-checks#publishing-with-unsafe-dependencies).

## Limits

A package is at most 50 MB compressed, at most 250 MB unpacked, and holds at most 20,000 files.

## Checks

- A project with an entry in `failedProofDependencies` is refused with `version-not-accepted`; see [Platform checks](/docs/platform-checks#publishing-with-unsafe-dependencies).
- A manifest with `"private": true` is refused: a private package is never published. One with `"private": false` publishes, and the packed `rattlebell.json` leaves the key out. See [Manifest](/docs/manifest#private).
- A `readme` that names a file the package does not carry, or one that is no Markdown file, is refused with `invalid-manifest`. See [Manifest](/docs/manifest#readme).
- A path dependency without a range is refused. One that names a range, such as `{ "path": "../strings", "version": "^2.1.0" }`, is published as that range, once its folder holds a version the range takes; see [Dependencies](/docs/dependencies). `--dry-run` packs the same bytes a publish sends.
- A fault in the folder of the package is refused with `invalid-package-folder`; see [The folder of the package](#the-folder-of-the-package).
- Each dependency must have a published version that satisfies its range and is not [yanked](/docs/unpublishing#yanking).
- A version number is never used again, even after the version was [unpublished](/docs/unpublishing). To publish a change, raise `version` in [rattlebell.json](/docs/manifest) with `bell version`.

### The folder of the package

`bell pack` and `bell publish` read `crates/` and `bins/` before they pack, without a compiler, and refuse with `invalid-package-folder` what a published package may not hold, before a version number is spent:

- a folder in `crates/` or `bins/` without a root file or with two, or with a name no internal crate and no [program](/docs/manifest#programs) can have;
- a link in one of them, or a source file right in it;
- an internal crate whose whole name, such as `acme__http___codec` for `crates/codec` of `@acme/http`, has more than 64 characters;
- more than 32 internal crates, or more than 32 programs;
- internal crates that use each other in a circle;
- a package that would lack the root file of the package itself, of a program, or of an internal crate.

The message names every fault found. These checks prove nothing: run [bell prove](/docs/proving) before you publish.
