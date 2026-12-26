# Package index for cargo-rattle

This page describes the package index of rattlebell for `cargo-rattle`, the build tool of the [Rattle Foundation](https://github.com/rattle-foundation/rattle): its files, which versions stand in it, and the field that rattlebell adds to each version. The registry does not serve the index yet.

The files follow `rfcs/0000-package-index.md` of the repository of the Foundation at its release `v0.1.0-preview.3`, and the reader of that release where it differs from the text. `bell` does not read this index.

## The files

| Path                                                             | Content                                                    |
| ---------------------------------------------------------------- | ---------------------------------------------------------- |
| `/index/config.json`                                             | `{"schema":1}`, the version of the format                  |
| `/index/packages/<first two characters of the name>/<name>.json` | The versions of one package, one JSON record per line      |
| `/registry/cargo-archives/<name>/<version>.zip`                  | The archive of a version, as `cargo rattle pack` writes it |

`<name>` is the crate name, such as `http` or `acme__http` for `@acme/http`; see [Package names](/docs/package-names). The address to pass as `--index` ends in `/index/`. A package without a version in the index has no file.

## Which versions stand in it

A published version stands in the index while the platform accepts it. The check that counts is the one with the newest compiler of the Rattle Foundation that has an answer. A version the platform refused, cannot check, came to no answer on, or has not checked is left out, and a version that stops being accepted leaves the index. An unpublished version leaves it too.

The format cannot name every version and every package, and `cargo-rattle` cannot take every archive, so these are left out as well:

- a version other than three numbers of at most nine digits, such as `1.0.0-rc.1`;
- a package whose name has fewer than 3 or more than 64 characters, is `rattle`, `cargo`, or `antt`, or is the name of a device of Windows, such as `con`;
- a version that requires such a version or such a package;
- a version without an archive for `cargo-rattle`, or with one over 32 MiB.

## The record of a version

Each version is one line of the file, the oldest version first. Spread over several lines for reading, a record looks like this:

```json
{
  "t": "version",
  "vers": "1.2.0",
  "url": "https://rattlebell.com/registry/cargo-archives/acme__http/1.2.0.zip",
  "sha256": "42399664f7f9fe233a4ff76a217884808cc9ddaf4b60676aebb36cc1ec3fdc7a",
  "size": 48211,
  "crates": ["acme__http"],
  "requires": { "acme__ascii": "0.2.0" },
  "license": "Apache-2.0",
  "rattlebell_check": {
    "state": "accepted",
    "compiler": {
      "distribution": "rattle-foundation",
      "version": "0.1.0-preview.3",
      "commit": "5e4eded2ac5599c3f13a62d70219694c4853e85e"
    },
    "proof_system": { "name": "cargo-rattle", "method_version": 1 }
  }
}
```

Every field but the last belongs to the format. `sha256` and `size` are those of the archive. `requires` is the one of the `Rattle.json` in the archive: the least version of each direct dependency, not the range of `rattlebell.json`.

## A yanked version

A [yanked](/docs/unpublishing#yanking) version keeps its record, and a second one follows it:

```json
{ "t": "yank", "vers": "1.2.0", "reason": "unsound contract of parse" }
```

`cargo-rattle` then takes the version only when you name it, and warns; a project that holds it already still builds. `reason` is the message of the yank. The format takes at most 280 characters there, none that is invisible, and no space at the beginning or the end, so another message reads `Yanked by the publisher`.

## The field rattlebell_check

`rattlebell_check` is a field of rattlebell and no part of the format of the Foundation. A reader that does not know it passes over it, as `cargo-rattle` does. It says which check of the platform accepted the version:

| Part                          | Meaning                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------- |
| `state`                       | The answer of the check: `accepted`, since no other version stands in the index |
| `compiler.distribution`       | Who released the compiler of the check: `rattle-foundation`                     |
| `compiler.version`            | The version of the compiler                                                     |
| `compiler.commit`             | The commit the compiler was built from, in full                                 |
| `proof_system.name`           | What ran the proof                                                              |
| `proof_system.method_version` | A whole number that rises only when what `accepted` means changes               |

`proof_system` is `null` where the registry does not name it.

The field speaks of its own version alone, not of the versions in `requires`. The platform checks each of those by itself, so one may be missing from the index: `cargo rattle update` then takes the next compatible version that stands in it, and refuses when there is none. The field is the word of the registry about a check it ran, not a proof: `cargo rattle prove` runs the proofs of a project on your own machine.
