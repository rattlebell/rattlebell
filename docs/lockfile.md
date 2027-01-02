# Lockfile

This page describes how `rattlebell.lock` records the versions and hashes of packages from the registry, the paths of local packages and the toolchain of the project.

Each key may appear only once in the same object. After a merge, `bell` reports the two lines of a repeated key so you can check what each side changed. It accepts a UTF-8 byte order mark at the start of the file.

## What it holds

`bell install` always writes `rattlebell.lock` beside `rattlebell.json`. Commit it with your project.

The lockfile holds one entry per package of the whole graph of dependencies, by its crate name, since a build holds each crate name once. It holds no entry for the root package, the project itself, and none for an [internal crate](/docs/manifest#internal-crates), which comes with its package. Each entry is one of:

- a package of the registry, with its version, its integrity, and the names of its dependencies;
- a path dependency, with its path relative to the folder of the lockfile and the names of its dependencies.

When `rattlebell.json` holds [overrides](/docs/dependencies), the lockfile also records the overrides it was resolved under. A frozen install refuses a lockfile whose overrides differ from those of `rattlebell.json`.

A version the lockfile holds stays when it is [yanked](/docs/unpublishing#yanking): the install takes it and reports it with the message of its yank.

The locked versions are ones the platform accepted together, apart from the packages of `unsafeDependencies` and `failedProofDependencies`. A locked version stays while that holds, also when a newer accepted graph exists; `bell update` moves it. See [Versions accepted together](/docs/platform-checks#versions-accepted-together).

## Integrity

The integrity of a package of the registry is the SHA-256 of its tarball, written as `sha256-` followed by the hash in base64. Every tarball is verified against its integrity before it is unpacked; a tarball that does not match is refused.

## toolchain

A project that pins a release of the Rattle compiler with the key [rattle](/docs/manifest#rattle) has one more entry at the top level of the lockfile, `toolchain`. The pin names the release, and the entry says which bytes it is:

```json
"toolchain": {
  "compiler": {
    "distribution": "rattle-foundation",
    "version": "0.1.0-preview.3",
    "commit": "5e4eded2ac5599c3f13a62d70219694c4853e85e",
    "target": "x86_64-linux"
  },
  "compilerIntegrity": "sha256-...",
  "buildIntegrity": "sha256-...",
  "proofKitIntegrity": "sha256-..."
}
```

- `compiler.distribution` and `compiler.version`: the release, as the pin names it.
- `compiler.commit`: the commit of the repository of the distribution the release was built from.
- `compiler.target`: the machine the compiler runs on, `x86_64-linux`.
- `compilerIntegrity`: the SHA-256 of the executable of the compiler.
- `buildIntegrity`: the SHA-256 of the build archive, which `bell build` needs.
- `proofKitIntegrity`: the SHA-256 of the [proof kit](/docs/toolchains#proof-kits), which some commands need too, or `null` when the registry listed none.

Each hash has the form of the integrity of a tarball. An archive that does not match its hash is refused.

`bell install`, `bell add`, `bell update`, `bell remove`, and `bell toolchain install` write the entry. It stays while the pin names its release. Without a pin the lockfile holds none. A frozen install refuses a lockfile whose `toolchain` does not fit the pin. See [Toolchains](/docs/toolchains).

## macToolchain

A project in which somebody [installed a toolchain for a Mac](/docs/toolchains#install-one-for-a-mac) has the entry `macToolchain` below `toolchain`. It has the same fields, with these differences:

- `compiler.target` is `aarch64-darwin`. The distribution, the version, and the commit are those of `toolchain`.
- `proofKitIntegrity` is `null`, since nothing is proved with this toolchain.

The entry follows the pin as `toolchain` does. When the registry lists no toolchain for a Mac of a new pin, the command that changes the lockfile drops the entry and says so. A frozen install refuses a lockfile whose `macToolchain` is not of the release of its `toolchain`.

A lockfile with this entry has the [format](#the-format) `3`. A `bell` that reads the format `2` alone refuses it and says to update, so everyone who works on the project needs a newer one, and so does its CI.

## The format

The key `formatVersion` names the format of the file: `2`, or `3` for a file with a [macToolchain](#mactoolchain). A lockfile of another format ends every command that reads it with `invalid-lockfile`:

- Format `1` is the one `bell` wrote before version 0.9.0. See [Moving a project](/docs/installing#moving-a-project-of-bell-before-090).
- A higher format comes from a newer `bell`. Update yours; see [Install the CLI](/docs/install-the-cli).

## Merge conflicts

When two branches add different dependencies, resolve any conflict in `rattlebell.json` first. Leave Git's conflict markers in `rattlebell.lock` and run `bell install` outside CI. Review the resulting lockfile before staging it.

`bell` reads each side as a complete lockfile. It uses both sets of locked versions as the starting point for the usual install. A dependency that still fits stays locked even if a newer version is available. The install drops packages the merged project no longer needs.

If both sides lock a package differently, resolve that entry by hand. With Git's `diff3` or `zdiff3` markers, `bell` can take a change of registry version when it can read the common base and one side still matches it. Different hashes for one version, different sources, toolchains or overrides, and incomplete markers all need a decision by hand.

A frozen install leaves conflicts in place. To resolve one explicitly, run `bell install --no-frozen-lockfile`. Other commands that read the lockfile ask you to finish the merge first.

## Frozen lockfile

A frozen lockfile is used as it stands: the install fails instead of changing it. In CI, that is when the environment sets `CI`, the lockfile is frozen unless an explicit flag lifts that:

```sh
bell install --no-frozen-lockfile
```

Outside CI, `bell install --frozen-lockfile` freezes it. See [Installing](/docs/installing), and [CI](/docs/ci) for a whole run in CI.

For packages from the registry, a frozen install checks the status of each locked version even when the store already holds it. If a version fails the [platform checks](/docs/platform-checks#what-an-install-takes), `bell` stops before it writes anything. Only with [--offline](/docs/offline) does it go by what the registry said when the store last loaded each document.

For a [path dependency](/docs/dependencies#path-dependencies), the version and the sources come from the folder on disk. If you edit `../strings/src/lib.rt`, a frozen install still links `../strings` and the next build uses your edit. If you move the package to `../other` and update its path in `rattlebell.json`, the lockfile needs a new path. A frozen install then fails with `lockfile-frozen`. The same happens if you add a dependency to `strings`.

A range beside the path in `rattlebell.json` still applies. With `"version": "^2.1.0"`, changing just the local version from `2.1.0` to `2.1.1` leaves the lockfile valid. At `3.0.0` the install fails with `version-unsatisfied`.

The freeze binds `bell install` alone. `bell add`, `bell remove`, and `bell update` exist to change the lockfile, so they write it in CI too.
