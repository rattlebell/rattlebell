# Lockfile

This page describes `rattlebell.lock`, the file that pins every package of the graph to one version and one hash.

## What it holds

`bell install` always writes `rattlebell.lock` beside `rattlebell.json`. Commit it with your project.

The lockfile holds one entry per crate name of the whole graph of dependencies, since a build holds each crate name once. It holds no entry for the root package, the project itself. Each entry is one of:

- a package of the registry, with its version, its integrity, and the names of its dependencies;
- a path dependency, with its path relative to the folder of the lockfile and the names of its dependencies.

When `rattlebell.json` holds [overrides](/docs/dependencies), the lockfile also records the overrides it was resolved under. A frozen install refuses a lockfile whose overrides differ from those of `rattlebell.json`.

A version the lockfile holds stays when it is [yanked](/docs/unpublishing#yanking): the install takes it and reports it with the message of its yank.

The locked versions are ones the platform accepted together, apart from the packages of `unsafeDependencies` and `failedProofDependencies`. A locked version stays while that holds, also when a newer accepted graph exists; `bell update` moves it. See [Versions accepted together](/docs/platform-checks#versions-accepted-together).

## Integrity

The integrity of a package of the registry is the SHA-256 of its tarball, written as `sha256-` followed by the hash in base64. Every tarball is verified against its integrity before it is unpacked; a tarball that does not match is refused.

## toolchain

A project that pins a toolchain with the key [rattle](/docs/manifest#rattle) has one more entry at the top level of the lockfile, `toolchain`, with three fields:

- `rattle`: the commit of the Rattle repository, as the pin names it.
- `target`: the target of the archive, `x86_64-linux`.
- `integrity`: the SHA-256 of the archive, in the form of the integrity of a tarball.

The entry is written only for a project that pins a toolchain; without a pin the lockfile holds none. `bell toolchain install` writes it, and with a frozen lockfile installs the archive it names. See [Toolchains](/docs/toolchains).

### Tested toolchain

A project that installed a [tested toolchain](/docs/toolchains#tested-toolchains) has the entry `testedToolchain`, beside `toolchain` when the project pins a toolchain too. It holds the same three fields, with the target `aarch64-darwin`, and `port`: the `repository`, the `commit`, and the `license` of the port that built it, and `programLicense`, the license of the code the port puts into each program. Read them in a review as you would a new dependency. Only `bell toolchain install --target aarch64-darwin` writes the entry, and a `bell` from before the tested toolchains refuses the lockfile that holds it.

## Frozen lockfile

A frozen lockfile is used as it stands: the install fails instead of changing it. In CI, that is when the environment sets `CI`, the lockfile is frozen unless an explicit flag lifts that:

```sh
bell install --no-frozen-lockfile
```

Outside CI, `bell install --frozen-lockfile` freezes it. See [Installing](/docs/installing), and [CI](/docs/ci) for a whole run in CI.

A frozen install still asks the registry about each locked package, also when the store holds it already, and fails before it writes anything when one does not pass the platform checks. See [Platform checks](/docs/platform-checks#what-an-install-takes).

The freeze binds `bell install` alone. `bell add`, `bell remove`, and `bell update` exist to change the lockfile, so they write it in CI too.
