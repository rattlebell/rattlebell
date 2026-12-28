# Starting a project

This page explains how `bell new` and `bell init` start a project, what each file of it is for, and what `bell init` does in a folder that has sources already.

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

Where something of that name stands already, `bell new` ends with `folder-exists` and changes nothing. When it cannot finish the project, it deletes the folder it made, so you can run the same command again.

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
| `rattlebell.json`               | The [manifest](/docs/manifest), which pins the newest release of the Rattle compiler. Its `description` and its `license`, `MIT`, are yours to change |
| `rattlebell.lock`               | The [lockfile](/docs/lockfile). Commit it, since an install in CI does not write one                                                                  |
| `src/lib.rt` or `src/main.rt`   | The [root file](/docs/manifest#root) of the library or the program                                                                                    |
| `proofs/Lib.antt`               | The root of the proofs, with a [default tactic](/docs/proving#--default-tactic) that tries every goal                                                 |
| `README.md`                     | What the package is and how to work on it. The page of a published package shows it                                                                   |
| `AGENTS.md`                     | How an AI agent works with `bell` in the project                                                                                                      |
| `.gitignore`                    | Leaves out `.rattlebell/`, where `bell` keeps its own files, and the tarballs of `bell pack`                                                          |
| `.github/workflows/package.yml` | The [workflow of GitHub Actions](/docs/ci#a-workflow-of-github-actions) that builds and proves on every push and publishes for a tag                  |

`bell new` makes no Git repository. A published package carries `README.md` and `AGENTS.md`, and neither `.gitignore` nor `.github/`; see [What a package carries](/docs/publishing#what-a-package-carries).

## bell init

```sh
bell init
```

`bell init` makes the current folder a project. The package takes the name of the folder, which has to be a crate name such as `my_thing`. A folder that holds a `rattlebell.json` is a project already, and `bell init` ends with `manifest-exists`.

It never overwrites a file: what stands in the folder stays as it is, and the output names it. It writes nothing through a link either. Where your own `.gitignore` stays, add `.rattlebell/` to it.

### In a folder without sources

The folder becomes a library, with the same files as after `bell new`. When a write fails, mend its cause and run `bell init` again: it writes what is missing.

### In a folder with sources

A folder has sources when `src/` holds a file or a folder whose name starts with no dot, or when a [program](/docs/manifest#programs) stands below `bins/`. `bell init` then writes two files:

- `rattlebell.json`, whose [root](/docs/manifest#root) is the root file that stands there, such as `src/main.rt`;
- `rattlebell.lock`.

The install also makes the folder `.rattlebell/`, so add that line to your `.gitignore`. To let a tactic try every goal of your sources, run `bell prove --default-tactic`; see [Proving](/docs/proving#--default-tactic).

## Without the registry

`bell new` and `bell init` ask the registry for the newest release of the compiler. When it does not answer or lists none, they write the project without a pin and say why, and `bell toolchain install` sets the pin later. When the install fails, the files of the project stay, and the output says why. Mend that, then run `bell install`.

## The JSON result

With `--json`, both commands answer the same fields:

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
    "rattle": "rattle-foundation@0.1.0-preview.3",
    "pinError": null
  }
}
```

- `files`: the paths relative to the folder, `written` for what `bell` wrote and `kept` for what stood in the place of such a file and stays as it was.
- `rattle` and `pinError`: the pin and `null`, or `null` and the error that says why the project has no pin.
- `installError`: the error that ended the install, or `null`. The command succeeds with either error.

See [JSON output](/docs/json-output).

## Errors

- `folder-exists`: a folder, a file, or a link stands where `bell new` would make its folder. The fix is another name, or `bell init` in that folder.
- `manifest-exists`: the folder holds a `rattlebell.json` already. The fix is to edit that file.
- `invalid-package-name`: the name, or for `bell init` the name of the folder, is no [package name](/docs/package-names).

Every error code is listed in [Errors](/docs/errors).
