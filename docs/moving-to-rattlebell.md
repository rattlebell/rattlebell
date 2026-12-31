# Moving to rattlebell

This page explains how `bell init --from` creates `rattlebell.json` from the project file of another Rattle tool, what it takes over, and what it leaves for you to decide.

If you use Cargo for Rust and want to start a Rattle project, see [Coming from Cargo](/docs/from-cargo) for the commands and the differences in version ranges.

## One command

Run it in the folder of the package:

```sh
bell init --from Rattle.json
```

Without a file, `bell init --from` takes the first of these files the current folder holds, and names the others it found:

| File                       | Tool                            |
| -------------------------- | ------------------------------- |
| `maraca.toml`, `Seed.toml` | Maraca                          |
| `rattlery.json`            | Rattlery                        |
| `Rattle.json`              | cargo-rattle                    |
| `BUILD.bazel`, `BUILD`     | Bazel, with the rules of Rattle |

The command writes `rattlebell.json`, installs the dependencies it took, and writes `rattlebell.lock`. It changes no file of the other tool, so both can stand side by side until you are done, and it adds none of the files a [new project](/docs/starting-a-project#the-files) starts with. As every `bell init`, it stops when the folder holds a `rattlebell.json` already or when a link stands in the place of its sources, and it pins the newest release of the Rattle compiler; see [Starting a project](/docs/starting-a-project#the-compiler).

It reads some files beside the one you name: `rattle.toml` for `Rattle.json`, and for a package of Bazel or Rattlery the `BUILD.bazel`, `rattlery.json`, `rtly.toml`, and `rattle.toml` in its folder and the nearest `MODULE.bazel` at or above it. It runs none of them. Of a `BUILD.bazel` it reads the values that are written out, and lists each one that only Bazel can work out, such as a `select` or a `glob`.

## What it takes over

| Key of `rattlebell.json` | cargo-rattle                                            | Maraca                                      | Rattlery and Bazel                                                 |
| ------------------------ | ------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------ |
| `name`                   | the crate of the current folder                         | `crate_name`, else `name`                   | the name of the `rattle_library`, else of the `rattle_binary`      |
| `version`                | `version`, else `rattle.toml`                           | `version`                                   | `version` of `rattlery.json`, else of `module`, else `rattle.toml` |
| `description`, `license` | the keys of the same name, else `rattle.toml`           | the keys of the same name                   | `rattlery.json`, else `rattle.toml`                                |
| `repository`             | `repository`, else `rattle.toml`                        | `repository`                                | `rattle.toml`, else the address in `rattlery.json`                 |
| `keywords`               | none                                                    | `keywords`                                  | `rattlery.json`                                                    |
| `readme`                 | none                                                    | `readme`                                    | none                                                               |
| `root`                   | the file in `src/`                                      | `root`, else the file its `kind` stands for | `root`, else the file in `src/`                                    |
| `dependencies`           | the `deps` of the crate, with `packages` and `requires` | `[dependencies]`                            | `deps`, with `MODULE.bazel`, `rattlery.json`, and `rtly.toml`      |

A range keeps its meaning. A bare version such as `1.2.0` becomes `^1.2.0`. Of cargo-rattle, `0.0.3` becomes `~0.0.3`, since that tool also takes `0.0.4` for it.

`rattlebell.json` describes one package, and the import takes its main crate. Where the other file holds several crates, `bell` takes the one of the current folder and lists the others. One with a folder of its own becomes a package of its own by a call there that names the file, such as `bell init --from ../../Rattle.json` in `crates/util`, or an [internal crate](/docs/manifest#internal-crates) by hand. One in the same folder, such as a program beside the library, [moves by hand](#after-the-import), so `bell` also lists its settings and each dependency it has and the package lacks.

A value the file lacks gets a default you should look at: the version `0.1.0`, a description made from the name, and the license `LicenseRef-undecided`. `bell` never fills in a license nobody gave.

## Which dependencies it writes

A package can have another name on rattlebell than elsewhere, and a name alone proves nothing: anybody can publish a package under a name that is still free. So `bell` writes a dependency of a registry only when all of this holds:

- The other file names an owner on GitHub for it, such as `github.com/acme/bits`. In a `MODULE.bazel`, a `git_override` or an `archive_override` names one.
- rattlebell holds exactly one package of that crate name whose verified owner is the same one: `bits` or `@acme/bits`.
- One of its published versions lies in the range. Where the file states no range, `bell` takes the newest version an install would take: proved, and as old as the [minimum release age](/docs/dependencies#minimum-release-age) asks, unless it is the fix of an advisory.

Every other dependency stays out of `rattlebell.json` and is listed as undecided, with the reason and with the packages that may be meant. Look at each one, then run the `bell add` it names. What the package page says of its repository never decides, because its publisher writes that text.

A dependency on a folder, such as `{ path = "../strings" }`, becomes a [path dependency](/docs/manifest#dependencies). Where that folder has no `rattlebell.json` yet, `bell` says so and names the call to run there: `bell init --from` for a folder with a project file of its own, and the same call with the path of the file for another crate of the file it read.

The crates of the toolchain, such as `std` and `alloc`, need no entry.

## What is left at the end

The command ends with what it did not settle, each list only where it has an entry:

- **To decide in rattlebell.json**: a key whose value you should look at, and why, such as a default or a setting of the other tool that comes close to a key. `unproved` and `axioms` come close to [proof](/docs/manifest#proof), and the cooldown of Maraca to [minimumReleaseAgeHours](/docs/manifest#minimumreleaseagehours).
- **Left out until you decide**: the undecided dependencies, as above.
- **Not imported**: the other crates of the file, each with its folder.
- **Without a counterpart in rattlebell.json**: each key of the other files `rattlebell.json` has no place for, such as dependencies of tests, features, and workspaces.
- **Not read, since only the other tool evaluates it**: each place of a file `bell` could not read, with its line.

Of a `BUILD.bazel`, only `load`, `exports_files`, and a text that stands alone, such as the docstring of the file, are not listed, since they say nothing about the package.

With `--json`, the same lists stand in `imported`; see [JSON output](/docs/json-output#an-import).

When the registry does not answer, `bell` writes the manifest all the same, and the dependencies it could not look up are undecided. When the install does not finish, such as for a path dependency whose folder has no `rattlebell.json` yet, the manifest stays too, and the output says why.

## After the import

Settle what the command listed, then build and prove:

```sh
bell build
bell check
```

Where the output says that the install did not finish, run `bell install` first. The install makes the folder `.rattlebell/`, so add that line to your `.gitignore`.

A program beside a library in one folder moves to a folder of its own, `bins/<name>/src/main.rt`; see [Programs](/docs/manifest#programs). Once everything builds, delete the files of the other tool, or keep them for the people who still use it.
