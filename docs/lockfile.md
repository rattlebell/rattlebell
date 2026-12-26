# Lockfile

This page describes `rattlebell.lock`, the file that pins every package of the graph to one version and one hash, and the Rattle compiler of the project to its hashes.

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
- `proofKitIntegrity`: the SHA-256 of the proof kit, which `bell check` and `bell prove` need too, or `null` when the registry listed none.

Each hash has the form of the integrity of a tarball. An archive that does not match its hash is refused.

`bell install`, `bell add`, `bell update`, `bell remove`, and `bell toolchain install` write the entry. It stays while the pin names its release. Without a pin the lockfile holds none. A frozen install refuses a lockfile whose `toolchain` does not fit the pin. See [Toolchains](/docs/toolchains).

## The format

The key `formatVersion` names the format of the file, `2`. A lockfile of another format ends every command that reads it with `invalid-lockfile`:

- Format `1` is the one `bell` wrote before version 0.9.0. Run `bell install --no-frozen-lockfile`, which resolves every dependency anew and writes the file in the new format, then commit it. The same command replaces a pin of that time; see [Installing](/docs/installing).
- A higher format comes from a newer `bell`. Update yours; see [Install the CLI](/docs/install-the-cli).

## Frozen lockfile

A frozen lockfile is used as it stands: the install fails instead of changing it. In CI, that is when the environment sets `CI`, the lockfile is frozen unless an explicit flag lifts that:

```sh
bell install --no-frozen-lockfile
```

Outside CI, `bell install --frozen-lockfile` freezes it. See [Installing](/docs/installing), and [CI](/docs/ci) for a whole run in CI.

A frozen install still asks the registry about each locked package, also when the store holds it already, and fails before it writes anything when one does not pass the platform checks. See [Platform checks](/docs/platform-checks#what-an-install-takes).

The freeze binds `bell install` alone. `bell add`, `bell remove`, and `bell update` exist to change the lockfile, so they write it in CI too.
