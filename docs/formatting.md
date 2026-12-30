# Formatting

This page explains how `bell fmt` formats the sources of your project, how CI checks them, and how an editor calls it.

## bell fmt

```sh
bell fmt [--check] [--diff] [--stdin [<file>]]
```

`bell fmt` formats the Rattle sources (`.rt` and `.rs`) and the AnTT sources (`.antt`) of a project with the two formatters its [pinned toolchain](/docs/toolchains#the-pin) ships. So everyone who works on the project, and its CI, formats with the same ones. It names each file it changed:

```text
✓ Formatted 2 of 5 files
  proofs/Lib.antt
  src/lib.rt
```

It needs `rattlebell.json` with a pin and `rattlebell.lock`, but no current install: it reads no installed package, so it also works right after a pull. When the store lacks the toolchain, it downloads the build archive first, and never the [proof kit](/docs/toolchains#proof-kits).

A file keeps its owner and its permissions, and is replaced whole or not at all. Two kinds of files are written in place instead: one with a second hard link, and one whose owner or group you may not give to a new file. When you save a file while the formatter works on it, your text stays, and `bell fmt` names the file so that you run it again.

## What it formats

`bell fmt` takes every file with one of the three extensions in the folders `src/`, `specs/`, `lemmas/`, and `proofs/` of the project, and in the same folders of each [program](/docs/manifest#programs) below `bins/` and each [internal crate](/docs/manifest#internal-crates) below `crates/`. It leaves alone:

- the installed packages, and dependencies by path, which are projects of their own, also one in a folder below `crates/` with its own `rattlebell.json`;
- links, and what they lead to;
- files and folders whose name starts with a dot, such as a draft `proofs/.Draft.antt`;
- files elsewhere in the project, such as an example in `docs/`.

A file the formatter refuses, such as one with a syntax error, stays as it is. The output names it with its place and the reason, and the other files are formatted all the same.

## AnTT files it skips

Where the formatter for AnTT breaks a line depends on the fixities of the operators in it, which it reads off the modules a file uses. When it does not know an operator, `bell fmt` leaves the file as it is and names it with the reason. This fails no run, since nothing is wrong with the file.

- The operators of the library come with every toolchain.
- Those of the logic of Rattle come with the proof kit. When the store holds it, `bell fmt` uses it. `bell toolchain install --proof-kit` installs it, and so does the first command that needs it, such as `bell check`.
- Those that the specs of a package define itself, `bell fmt` does not know yet, with the proof kit or without it.

So two machines can skip different files, when only one of them holds the proof kit.

## Line ends

A Rattle file keeps its line ends: one with those of Windows (CRLF) has them afterwards too. A Rattle file that mixes both kinds is refused. An AnTT file takes LF alone, and one with CRLF is refused.

## Preview the changes

```sh
bell fmt --diff
bell fmt --diff > format.patch
```

`--diff` prints a unified diff and leaves your sources alone. Paths in the patch start at the project root. A line starting with `-` shows the old text and one starting with `+` shows its replacement. If the formatter would change nothing, the patch is empty.

The exit status is the same as for `--check`, so a patch with changes usually comes with status 2. If a file is refused or skipped, the reason goes to stderr and the patch still shows the changes to the other files. Check the status before using the patch.

## Check in CI

```sh
bell fmt --check
```

`--check` writes nothing. It lists the files that `bell fmt` would change, and its exit status says whether there are any. In CI, one step is enough:

```yaml
- name: Check the format
  run: bell fmt --check
```

It needs no `bell install` before it.

In a GitHub Actions job, `--check` and `--diff` mark the first line that needs formatting in each file. A file the formatter refuses also gets an error, at the reported position when there is one. A skipped file gets a warning on the step. The annotations go to stderr, so the patch on stdout stays the same. `--json`, `--stdin` and a run that writes files produce no annotations.

## Exit status

| Status | Outcome                                                                                                           |
| ------ | ----------------------------------------------------------------------------------------------------------------- |
| `0`    | Every file is formatted, or was skipped.                                                                          |
| `1`    | The formatter refuses a file, a file changed while the formatter worked on it, or the command ends with an error. |
| `2`    | With `--check` or `--diff`, files need formatting and nothing else is wrong.                                      |

## Format in an editor

In [VS Code](/docs/vscode#format-the-open-file), choose **rattlebell: Format the open file (bell fmt)**. For another editor, send the text of the open file to `bell fmt --stdin`.

```sh
bell fmt --stdin src/lib.rt < src/lib.rt
```

With `--stdin`, `bell fmt` formats the text on stdin and prints the result on stdout, and nothing else there. It writes no file of the project. An editor calls it in the folder of the project, sends the text of its buffer, and replaces the buffer with what it reads when the exit status is 0.

The name behind `--stdin` only says the language, by its extension: the file is not read and need not exist. Without a name, the text is Rattle.

A text the formatter refuses or cannot format ends with [format-failed](/docs/errors#format-errors) and the exit status 1. Stdout then stays empty, and stderr names the place and the reason, so an editor never replaces its buffer with a broken text.

With `--check` beside it, `bell fmt --stdin` prints nothing: it exits with 0 when the text is formatted, and with 2 when it is not.

`bell fmt --diff --stdin src/lib.rt` reads stdin and uses `src/lib.rt` as the name in the patch. Without a file name it uses `stdin`.

## The JSON result

With `--json`, the result for a project holds:

- `source`: `project`.
- `projectFolder` is the absolute folder of the project. Each file path below is relative to that folder.
- `isCheck` is true with `--check` or `--diff`.
- `fileCount`: how many sources the project has.
- `changed` lists the paths of the files it changed, or would change with `--check` or `--diff`.
- `firstDifferences`, with `--check` or `--diff`, holds the `path` and first differing `line` of each file in `changed`. Lines start at 1 in the original file. An insertion after a final newline points to the last existing line. An empty file uses line 1.
- `failed`: the files that stay as they are and need you. Each has a `path` and a `kind`: `rejected` for one the formatter refuses, with its `message` and its `place`, a `line` and a `column`, or `null` for a fault of the whole file; and `changed-meanwhile` for one that changed while the formatter worked on it.
- `skipped`: the files the formatter cannot format, each with its `path` and a `message`.
- `hasProofKit`: whether the formatter had the proof kit.

```json
{
  "ok": true,
  "result": {
    "source": "project",
    "projectFolder": "/work/app",
    "isCheck": true,
    "fileCount": 5,
    "changed": ["src/lib.rt"],
    "firstDifferences": [{ "path": "src/lib.rt", "line": 4 }],
    "failed": [],
    "skipped": [],
    "hasProofKit": true
  }
}
```

With `--stdin`, it holds `source` as `stdin`, `isCheck`, `isChanged`, which says whether the text changed, and `text`, the formatted text.

With `--diff`, both forms also hold `diff`, the full patch as text or an empty string when nothing would change.

`ok` is `true` also when files are refused or not formatted; it is `false` only for an error of the command. See [JSON output](/docs/json-output#exit-status).

## Where it runs

The formatters run where the compiler does, directly on your machine or in Docker; see [Where the compiler runs](/docs/building#where-the-compiler-runs). They get copies of your sources in a new folder in the store, which `bell` deletes afterwards. So any number of runs can go on side by side.

## What it costs

One run of `bell fmt --check`, with the toolchain in the store, measured on an x86-64 Linux machine with 4 CPUs:

| Sources of the project        | Directly | In Docker |
| ----------------------------- | -------- | --------- |
| 1 Rattle file                 | 0.19 s   | 0.37 s    |
| 1 Rattle file and 1 AnTT file | 0.19 s   | 0.54 s    |
| 101 Rattle and 100 AnTT files | 0.31 s   | 0.65 s    |

Most of it is the start of `bell` and, in Docker, that of the container. Each language has its own formatter, and so its own container.

No Mac was measured. Docker emulates an x86-64 processor on Apple silicon, so expect a run to take longer there. To measure your machine, run in a project:

```sh
time bell fmt --check
```
