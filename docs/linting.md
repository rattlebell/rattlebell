# Linting

This page explains how `bell lint` shows the lints of the compiler for your project, what a lint of a contract means, and what the command does in CI.

A lint is advice: the compiler takes the code and warns of it all the same. Some lints are about the code, such as a function nothing calls. The others are about a contract that says less than it seems to, such as one that is true whatever the function does. A proof of such a contract is worth little, and [bell check](/docs/checking) still accepts the package, since the contract does hold. So `bell lint` shows the contracts first.

## bell lint

```sh
bell lint
bell lint --allow-code-warnings
```

Run it in a project after `bell install`. `bell lint` compiles the project as far as its types, then asks the compiler for the lints of the project, of its [internal crates](/docs/manifest#internal-crates), and of its [programs below `bins/`](/docs/manifest#programs). It never lints a dependency, and it proves nothing. It does warn where your code calls a `#[deprecated]` function of a dependency, or drops the result of a `#[must_use]` one. For the functions of the standard library the compiler has no such lint.

It needs the pinned toolchain with its [proof kit](/docs/toolchains#proof-kits), which it downloads when the store lacks them, and a machine that [runs the compiler](/docs/building#where-the-compiler-runs), directly or in Docker.

When the project holds other packages than `rattlebell.lock` locks, it stops with `not-installed`; see [A current install](/docs/building#a-current-install). When the compiler rejects a source, of the project or of a package it depends on, it ends with [build-failed](/docs/errors#toolchain-errors) and names each error at its place, since there is no lint of a source that does not compile. It reads the contracts as a proof does, so it also rejects some sources that `bell build` takes and [bell check](/docs/checking) refuses, such as a constant that loses bits in a cast: `const LOW: u8 = 0x1234_u16 as u8;`.

In VS Code, [show lints in Problems](/docs/vscode#lints-in-problems) to jump from a finding to its source.

## Read the output

Take a package `mixer`, whose `src/lib.rt` is:

```text
pub fn louder(volume: u8, step: u8) -> u8
    requires { volume + step ≤ 255 }
    ensures { ⊤ }
{
    volume + step
}

fn quieter(volume: u8) -> u8
{
    volume / 2
}
```

`bell lint` shows each lint with its place, its name, and what the compiler says, and below it what the compiler suggests, where it does:

```text
  ✗ Contracts that say less than they seem to: 1 lint
    src/lib.rt:3:14 always_true: this `ensures` clause of `louder` is true whatever `louder` does,
    so it promises nothing: it is just `⊤`
    Suggestion: say what `louder` gives a caller, for example `result ≡ …` for what it returns; or
    remove the clause
    Where one is meant so, #[allow(NAME, reason = "WHY")] on its function silences the lint, but
    not without a reason

  ▲ Code: 1 lint
    src/lib.rt:8:4 dead_code: function `quieter` is never used
```

The lints stand in up to three groups:

1. **Contracts that say less than they seem to**: the lints of a contract.
2. **Denied by the project**: the lints of the code that the source raises to an error, such as with `#![deny(unused_variables)]`.
3. **Code**: the other lints of the code.

## The lints of a contract

| Lint                      | What it says of the contract                                                                       |
| ------------------------- | -------------------------------------------------------------------------------------------------- |
| `always_true`             | An `ensures` is true whatever the function does, so it promises nothing.                           |
| `unmet_requires`          | No call can meet a `requires`, so anything is provable of the function.                            |
| `io_without_always`       | The function has an `io` clause and no `always io`, so it allows any input and output.             |
| `blind_equality`          | An `ensures` compares values of a type no clause can look into, such as a cell: any two are equal. |
| `shadowed_constant`       | A pattern names a constant of the crate, so it binds a new variable instead.                       |
| `unqualified_constructor` | A pattern holds a bare name such as `Green`, which binds a variable and tests nothing.             |

The compiler of the pinned toolchain decides which lints there are, and a newer one can bring more.

Where a contract is meant so, put `#[allow(always_true, reason = "…")]` on its function, or on the `impl`, the trait, or the module around it. The compiler takes no such `allow` without a reason.

## Exit status

| Status | Outcome                                                                                   |
| ------ | ----------------------------------------------------------------------------------------- |
| `0`    | There is no lint, or only warnings on code with `--allow-code-warnings`.                  |
| `1`    | The command ends with an error, such as a source the compiler rejects, and shows no lint. |
| `2`    | There is a lint of a contract, or one the project denies.                                 |
| `3`    | There are only other lints of the code, without `--allow-code-warnings`.                  |

`bell lint` never shows a part of the lints: where it cannot read them all, it ends with `1`.

## In CI

Use `bell lint --allow-code-warnings` to turn only exit status 3 into 0. You still see every warning and suggestion. A lint on a contract still fails the step even when the compiler calls it a warning.

[CI](/docs/ci#linting) shows the step of a workflow that fails for a contract or a lint the project denies, and lets the other lints of the code pass.

In a job of GitHub Actions, `bell lint` also annotates the lines of the sources, so a lint shows at its line among the changed files of a pull request: as an error where it makes the command end with 2, and as a warning otherwise. GitHub keeps up to 10 errors and 10 warnings of a step, and the contracts come first; the log of the step names every lint. With `--json` there are no annotations, since stderr then holds JSON alone.

## Save a SARIF report

```sh
bell lint --sarif reports/lints.sarif
bell lint --sarif reports/lints.sarif --overwrite
```

For a tool that reads [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/sarif-v2.1.0-os.html), save all the lints of a run in one file. The report keeps the compiler's rule names and suggestions. It marks a contract lint or a denied lint as an error and other findings as warnings. A source location starts at the project folder (`SRCROOT`), with lines and columns from 1. Each Unicode code point takes one column.

The path of the report starts at the folder where you ran `bell`. Missing folders are created once the report is ready. Choose a new file or add `--overwrite` to replace one.

The report also covers a clean run and a run that ends with 2 or 3. A warning you let pass with `--allow-code-warnings` stays in the report. Where the compiler rejects a source there is no lint report, so any earlier file stays in place. In CI, collect the file from a fresh folder.

## The JSON result

With `--json`, the result holds the lints of the contracts first, then those of the code. Within both, the lints of the main crate and of the internal crates, each crate after those it uses, come before those of each program. Those of one crate stand in the order the compiler names them; `subject` and `level` tell the groups above apart:

```json
{
  "ok": true,
  "result": {
    "projectName": "mixer",
    "projectFolder": "/home/jane/mixer",
    "lints": [
      {
        "name": "always_true",
        "subject": "contract",
        "level": "warning",
        "message": "this `ensures` clause of `louder` is true whatever `louder` does, so it promises nothing: it is just `⊤`",
        "suggestion": "say what `louder` gives a caller, for example `result ≡ …` for what it returns; or remove the clause",
        "place": { "path": "src/lib.rt", "line": 3, "column": 14 }
      },
      {
        "name": "dead_code",
        "subject": "code",
        "level": "warning",
        "message": "function `quieter` is never used",
        "suggestion": null,
        "place": { "path": "src/lib.rt", "line": 8, "column": 4 }
      }
    ]
  }
}
```

With `--allow-code-warnings`, the result also holds `allowCodeWarnings` set to `true`. With `--sarif`, `sarifFile` holds the absolute path of the report. Each lint has the same fields either way.

- `subject` is `contract` or `code`.
- `level` is the word of the compiler: `error` for a lint the source denies, else `warning`. A lint of a contract is always a `warning`, and still ends the command with 2.
- `suggestion` is `null` where the compiler suggests nothing beside the message.
- `path` is relative to `projectFolder`. `place` is `null` where the compiler names a place outside the project.

`ok` is `true` also with lints; it is `false` only for an error of the command. See [JSON output](/docs/json-output).

## Where it keeps its files

`bell lint` works outside the project and keeps its folder for the next run, beside [that of bell build](/docs/building#where-it-keeps-its-files). Only one `bell lint` at a time works on a project: a second one ends with [project-busy](/docs/errors#work-folder-errors). It runs beside a `bell build`, a `bell check`, and a `bell prove`.

On an x86-64 Linux machine with 4 CPUs, the lints of a package with two functions took about 1 s.
