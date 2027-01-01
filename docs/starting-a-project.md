# Starting a project

This page explains how `bell new` and `bell init` start a project, what each file of it is for, and what `bell init` does in a folder that has sources or the project file of another tool already.

## bell new

```sh
bell new [--bin] <name>
```

`bell new` makes a folder with a whole project in it, which `bell check` accepts as it stands:

```sh
bell new my_thing
cd my_thing
bell check
```

The name is a [package name](/docs/package-names), as `my_thing`, `@acme/thing`, or `acme__thing`. The folder is named like the crate, so `@acme/thing` stands in `acme__thing`.

Where something of that name stands already, `bell new` ends with `folder-exists` and changes nothing. When it cannot finish the project, the folder it made stays, and the error names it: look at what it holds and delete it before you run the same command again.

### A library or a program

Without an option, the project is a library with the root file `src/lib.rt`. With `--bin` it is a program with `src/main.rt`, which `bell run` starts:

```sh
bell new --bin my_program
cd my_program
bell run
```

Both hold a function with a contract, which the first `bell check` proves. The first `bell check` or `bell prove` downloads the compiler with its proof kit, about 3.3 GB on the disk; see [Toolchains](/docs/toolchains#proof-kits).

## The files

| File                            | What it is                                                                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rattlebell.json`               | The [manifest](/docs/manifest), which pins a [release of the Rattle compiler](#the-compiler). Set its `description` and its `license`, which is `MIT` |
| `rattlebell.lock`               | The [lockfile](/docs/lockfile). Commit it, since an install in CI does not write one                                                                  |
| `src/lib.rt` or `src/main.rt`   | The [root file](/docs/manifest#root) of the library or the program                                                                                    |
| `proofs/Lib.antt`               | The root of the proofs, with a [default tactic](/docs/proving#--default-tactic) that tries every goal                                                 |
| `README.md`                     | What the package is and how to work on it. The page of a published package shows it                                                                   |
| `AGENTS.md`                     | How an AI agent works with `bell` in the project                                                                                                      |
| `.gitignore`                    | Leaves out `.rattlebell/`, where `bell` keeps its own files, and the tarballs of `bell pack`                                                          |
| `.gitattributes`                | Has Git check out each text with LF, also Git for Windows, since the prover refuses an AnTT file with CRLF                                            |
| `.github/workflows/package.yml` | The [workflow of GitHub Actions](/docs/ci#a-workflow-of-github-actions) that builds, tests, and proves on every push and publishes for a tag          |

`bell new` makes no Git repository. A published package carries `README.md` and `AGENTS.md`, and none of `.gitignore`, `.gitattributes`, and `.github/`; see [What a package carries](/docs/publishing#what-a-package-carries).

## bell init

```sh
bell init
```

`bell init` makes the current folder a project. The package takes the name of the folder, which has to be a crate name such as `my_thing`. A folder that holds a `rattlebell.json` is a project already, and `bell init` ends with `manifest-exists`.

It never overwrites a file: what stands in the folder stays as it is, and the output names it. It writes nothing through a link either, and the output then names the link. Where `src` or the root file is a link, `bell init` ends with `project-folder-linked` and writes nothing at all, since no `bell` command reads a source through a link. A `rattlebell.lock` that stands there is installed from as it is. Where it does not fit the new manifest, the project stands without a finished install, and the output says what does not fit and how to write the lockfile anew. Where your own `.gitignore` stays, add `.rattlebell/` to it.

### In a folder without sources

The folder becomes a library, with the same files as after `bell new`. When a write fails, mend its cause and run `bell init` again: it writes what is missing.

### In a folder with sources

A folder has sources when `src/` holds a file or a folder whose name starts with no dot, or when a [program](/docs/manifest#programs) stands below `bins/` or an [internal crate](/docs/manifest#internal-crates) below `crates/`, or what looks like one, such as `bins/serve.rt`. `bell init` then writes two files:

- `rattlebell.json`, whose [root](/docs/manifest#root) is the root file that stands there, such as `src/main.rt`;
- `rattlebell.lock`, unless one stands there, which stays as it is.

The install also makes the folder `.rattlebell/`, so add that line to your `.gitignore`. To let a tactic try every goal of your sources, run `bell prove --default-tactic`; see [Proving](/docs/proving#--default-tactic).

In the folder of an internal crate, such as `crates/codec/`, `bell init` makes a package of its own of that crate. The output then says what the package around it has to change to go on using it.

### From the project file of another tool

```sh
bell init --from [<file>]
```

`bell init --from` reads the project file of another Rattle tool, such as the `Rattle.json` of cargo-rattle, and takes the name, the root, the dependencies, and the other fields from it instead of from the folder. It writes the same two files as in a folder with sources, and ends with what it leaves for you to decide. [Moving to rattlebell](/docs/moving-to-rattlebell) says which files it reads and what it takes over.

## The compiler

`bell new` and `bell init` pin the newest release of the compiler that the registry lists with a [proof kit](/docs/toolchains#proof-kits), which `bell check` needs. While no release has one, they pin the newest release and say that it cannot prove yet. The project builds then. Once `bell toolchain ls` shows a proof kit for it, run `bell toolchain install`, which locks the kit, then `bell check`.

## Without the registry

When the registry does not answer or lists no release, `bell new` and `bell init` write the project without a pin and say why, and `bell toolchain install` sets the pin later. With [--offline](/docs/offline), they take the pin from the list of the toolchains your machine holds, and write the project without one where it holds none. When the install fails, the files of the project stay, and the output says why. Mend that, then run `bell install`.

## The JSON result

With `--json`, both commands answer these fields:

```json
{
  "ok": true,
  "result": {
    "folderPath": "/work/my_thing",
    "manifestPath": "/work/my_thing/rattlebell.json",
    "name": "my_thing",
    "version": "0.1.0",
    "root": "src/lib.rt",
    "files": {
      "written": [
        ".gitattributes",
        "README.md",
        "AGENTS.md",
        ".github/workflows/package.yml",
        "proofs/Lib.antt",
        "src/lib.rt",
        "rattlebell.json",
        "rattlebell.lock"
      ],
      "kept": [".gitignore"]
    },
    "installError": null,
    "youngFixes": [],
    "waitingFixes": [],
    "rattle": "rattle-foundation@0.1.0-preview.3",
    "hasProofKit": true,
    "pinError": null
  }
}
```

- `files`: the paths relative to the folder, `written` for what `bell` wrote and `kept` for what stood in the place of such a file and stays as it was, such as a link on the way to it.
- `rattle` and `pinError`: the pin and `null`, or `null` and the error that says why the project has no pin.
- `hasProofKit`: whether the registry lists the pinned release with a proof kit; `false` also without a pin.
- `installError`: the error that ended the install, or `null`. The command succeeds with either error.
- `youngFixes` and `waitingFixes`: the [fixes of advisories](/docs/json-output#fixes-that-skip-the-minimum-release-age) the install took although they are young, and those that still wait. Both are empty where the install failed.

The result of `bell init` also holds `imported`: what `bell init --from` read and what it left to decide, and `null` without `--from`; see [An import](/docs/json-output#an-import).

See [JSON output](/docs/json-output).

What `folder-exists` and `manifest-exists` stand for, and their fixes, is in [New project errors](/docs/errors#new-project-errors).
