# Proving

This page explains how `bell prove` shows the open goals of your project while you write its contracts and proofs, and how to read what it prints.

`bell prove` tries every goal of the project and of the packages it depends on, and prints each one that stays open. It gives no verdict: it keeps its folder between two runs to be faster, and what an earlier run left there can take part in what it shows. The verdict comes from [bell check](/docs/checking) alone, which starts from an empty folder. So work with `bell prove`, and run `bell check` before you publish. Neither says whether a contract is worth its proof; [bell lint](/docs/linting) finds one that promises nothing. Neither runs a test; [Testing](/docs/testing#what-a-test-shows-and-what-a-proof-shows) says what each of the two shows.

## bell prove

```sh
bell prove [--default-tactic]
```

Run it in a project after `bell install`. It needs what `bell check` needs: the pinned toolchain with its [proof kit](/docs/toolchains#proof-kits), which it downloads when the store lacks them, and a machine that [runs the compiler](/docs/building#where-the-compiler-runs), directly or in Docker.

When the project holds other packages than `rattlebell.lock` locks, `bell prove` stops with `not-installed` before it proves; see [A current install](/docs/building#a-current-install).

## A first run

Take a package `spikes` without a folder `proofs/`, whose `src/lib.rt` is:

```text
pub fn answer() -> u8
    ensures { result ≡ 42 }
{
    42
}
```

`bell prove` names the goals nothing answers yet:

```text
  ✗ 1 of 1 package is not proved
    1 open goal

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    ■ refused    1    100 %

  ✗ spikes 1.0.0   1 open goal
    src/lib.rt:4:5 in answer: returns : ⟦result ≡ 42⟧ where result = 42
      known: this-call

  Only bell check gives the verdict, and bell test runs the tests
```

Since the project has no `proofs/Lib.antt`, a line on stderr names `--default-tactic`, which writes one. Once the code and its proofs hold, `bell prove` ends with:

```text
  ✓ No goal open

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    1 of 1 package proved

  Only bell check gives the verdict, and bell test runs the tests

  Next   bell check   get the verdict
```

## Read the output

The bar counts packages by their answer, and each package without a proof stands below it with its cause. An accepted one is named only with `--verbose`, or where its proof takes something on trust.

- **An open goal** is something the contract, a loop, or an operation of a function needs and nothing proves yet. It stands with its place, its function, its name, and, after a colon, what it says. An answer in `proofs/` bears the name of the function and that of the goal, so `returns` of `answer` is `answer-returns`. Where the goal is false, fix the code, its contract, or an invariant; otherwise answer it in `proofs/`. A goal of an [internal crate](/docs/manifest#internal-crates) stands at a place such as `crates/codec/src/lib.rt:4:5`, and its answer goes into the `proofs/` of that crate, `crates/codec/proofs/`.
- **A rejected source** is a mistake: a misspelled name, a syntax error, or a type error, in `src/`, `specs/`, or `proofs/`. It stands with its place. Mend it first, since it may keep the proof from reaching the goals behind it.
- **A package above** one with an open goal or a mistake has no proof either, and names the package it waits for.

Below an open goal stands what the proof system says of it, here for `midpoint(a: u32, b: u32)`, which adds `a` to `b` and requires `a ≤ b`, in a project with a [default tactic](#--default-tactic):

```text
src/lib.rt:4:5 in midpoint: overflow_add-result : (args.a + args.b) < (2 ^ 32)
  fails at a = 2147483648, b = 2147483648
  known: this-call, args, requires, ranges
```

- **`fails at`** names values for which everything known at the goal holds and the goal does not. The default tactic finds them as it tries the goal, so a project without one never shows this line. They hint that the code, its contract, or an invariant lacks something, here a bound on `a` and `b`. They do not show that a run of the program reaches them: an invariant that says too little admits values no run has. Where the toolchain says why they mean less than that, its reason follows in brackets. It names whole numbers alone, so more values can belong to them, and a goal without this line can be false all the same.
- **`known`** names the facts a proof of the goal may use, each name once. With `--verbose`, each fact stands whole and starts a line of its own, such as `known: requires : ⟦a ≤ b⟧ where a = args.a, b = args.b`.

[The JSON result](#the-json-result) holds more: what the proof takes from `proofs/Invariants.antt`, what the prover said of its attempt, and texts to paste into `proofs/`.

During the proof, `bell prove` passes on the tool's own messages. Use `--verbose` to see routine output too, including when the tool reuses steps of an earlier proof. That text has no fixed form.

The line below the headline counts the open goals of all packages, and beside them the packages without a proof for another cause.

When a compiler step stops listing errors, `bell prove` says how many it listed and how many it found. The goal count then covers only the goals it reported. One error can hold several goals. Fix the ones in view and run the proof again to see what remains.

The proof can end at what it found in one package before it decided the others, such as your dependencies. A line below the packages then counts those, and `--verbose` names them. Nothing is wrong with them: the count of the causes leaves them out, with `--json` they are `undecided` with the cause `not-reached`, and a run that finds nothing decides them.

In [VS Code](/docs/vscode#proofs-in-problems), run **rattlebell: Show open goals in Problems (bell prove)** to jump to a goal and read the hints the proof system gives for it.

On GitHub Actions, `bell prove` shows the same [annotations](/docs/ci#checking-the-proofs) as `bell check` for the findings it lists.

## --default-tactic

A default tactic tries every goal that `proofs/` does not answer, so you write only the proofs it does not find. `--default-tactic` sets one: when the project has no `proofs/Lib.antt`, it writes this file, then proves:

```text
from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where
pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
```

A `proofs/Lib.antt` that exists stays as it is, and a line on stderr says so; add the last line to it yourself. The file is part of your sources, so commit it.

A default tactic holds for one crate alone, so each crate has a file of its own:

- `--default-tactic` also writes `crates/<name>/proofs/Lib.antt` for each [internal crate](/docs/manifest#internal-crates) that lacks one.
- It writes none for a [program below `bins/`](/docs/manifest#programs): copy the file to `bins/<program>/proofs/Lib.antt`.

In `specs/`, `lemmas/` and `proofs/`, use files that end in lowercase `.antt`. A file or folder whose name starts with a dot stays out of the proof. `bell prove` and `bell check` name files such as `More.ANTT` and `Answers.antt.txt` that look like proofs but are skipped. This includes the files of each program below `bins/` and of each internal crate below `crates/`.

`bell` reads no link. When `proofs/Lib.antt` or the folder `proofs/` is a link, a line on stderr says so, no proof behind it counts, and `--default-tactic` writes nothing there. Put the files themselves in its place.

## Exit status

| Status | Outcome                                                                                             |
| ------ | --------------------------------------------------------------------------------------------------- |
| `0`    | Every package is proved.                                                                            |
| `1`    | A source is rejected, a package has no answer for another cause, or the command ends with an error. |
| `2`    | Goals are open, and nothing else is wrong.                                                          |

A run that finds a mistake and open goals prints both, and ends with `1`.

## The JSON result

When the compiler lists only some errors, `result.truncatedErrors` gives the [counts from the compiler](/docs/checking#the-json-result).

With `--json`, the result holds `packages`, one entry per package with its `name`, its `version`, and its `answer`, in the form of [bell check](/docs/checking#the-json-result). Each open goal also holds what the proof system says of it:

```json
{
  "ok": true,
  "result": {
    "projectFolder": "/work/spikes",
    "packages": [
      {
        "name": "spikes",
        "version": "1.0.0",
        "answer": {
          "state": "refused",
          "cause": {
            "kind": "goals-unproved",
            "goals": [
              {
                "place": { "path": "src/lib.rt", "line": 4, "column": 5 },
                "functionName": "answer",
                "message": "returns : ⟦result ≡ 42⟧ where result = 42",
                "brokenBy": null,
                "facts": [{ "name": "this-call", "text": "ThisCall" }],
                "givens": [],
                "notes": [],
                "pastes": [
                  {
                    "purpose": "default-tactic",
                    "destination": { "kind": "file", "path": "proofs/Lib.antt" },
                    "text": "pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic\n"
                  },
                  {
                    "purpose": "answer",
                    "destination": { "kind": "folder", "path": "proofs" },
                    "text": "from RattleGenerated.Prelude use ThisTarget\nmod proofs ⦃this_target : ThisTarget⦄ where\nfrom Rattle.spikes.crate.needs use answer-returns-goal\npub answer-returns {𝓁} : answer-returns-goal {𝓁}\n-- A tactic sees inside an `unfoldable` spec only with the line `unfolding NAME` here.\nanswer-returns known = grind_qf\n"
                  }
                ]
              }
            ],
            "goalCount": 1
          }
        }
      }
    ]
  }
}
```

[What is known of an open goal](/docs/json-output#what-is-known-of-an-open-goal) explains each of these fields, and why one can be absent. The result names no `provenance`, since it is no verdict. `ok` is `true` also when a source is rejected, with the exit status `1`; it is `false` only for an error of the command. See [JSON output](/docs/json-output).

## Where it keeps its files

`bell prove` works outside the project and keeps its folder for the next run, beside [that of bell build](/docs/building#where-it-keeps-its-files), at `<RATTLEBELL_HOME>/store/.work/<sha256>/prove/`. `bell check` never reads it, so you can edit and prove while a check runs. Only one `bell prove` at a time works on a project: a second one ends with [project-busy](/docs/errors#work-folder-errors) and leaves the work of the first alone. You can remove the folder while no `bell prove` runs; the next run then starts anew.

On an x86-64 Linux machine with 4 CPUs, the first run on a small program with two dependencies took about 20 s, and a second one in the same folder about 12 s.

Ctrl-C stops the proof, and nothing runs after it.
