# Mutating

This page explains how `bell mutate` finds behavior that your contracts leave open, how to read what it prints, and how to bound a run.

A proof shows that the code keeps its contract. It does not show that the contract says enough: one that promises little accepts a wrong function as well as the right one. `bell mutate` tests the contracts. It changes the bodies of your functions in small ways, proves each changed version, and lists the changes the proof still accepts.

## bell mutate

```sh
bell mutate [<function or file>...] [--kind <kind>]... [--shard <index/count>] [--max-mutants <count>] [--timeout <seconds>] [--list | --fail-on-survivors] [--sarif <file> [--overwrite]]
```

Run it in a project after `bell install`. You can [list changes](#preview-the-changes) once the compiler can read the contracts. To try them, first make sure [bell prove](/docs/proving) shows no open goal. A run that tries changes proves the project as it stands first, and ends with [project-not-proved](/docs/errors#mutation-errors) when that proof is not accepted.

To try changes, you need a machine that [runs the compiler](/docs/building#where-the-compiler-runs), [a current install](/docs/building#a-current-install) and the pinned toolchain with its [proof kit](/docs/toolchains#proof-kits). The command downloads the toolchain and proof kit if the store lacks them.

`bell mutate` tries changes on copies and runs no changed program. You can keep editing your sources while it works. With `--sarif` it also writes a report at the path you choose.

## Preview the changes

```sh
bell mutate --list
bell mutate codec::encode_with --max-mutants 5 --list
```

Use `--list` to see which changes a run would select. It names each function and shows the place, kind and proposed edit. It also lists the functions [left out](#functions-it-leaves-out) and why. The compiler can read a contract even when the body fails to build. A list says nothing about which changes would compile or survive.

The list takes the same [functions and files](#choose-the-functions) as a run. With `--max-mutants` it takes one change per function in turn up to the limit and shows the full count too. A run can [try several together](#how-it-proves-several-changes-at-once) and may run out of time before reaching them all. Use [`--json`](/docs/json-output#what-a-mutation-run-finds) for the full text of each edit.

Listing needs a current install and the pinned compiler. It reads the contracts from a copy, runs no proof, and needs no proof kit. The [time limit](#bound-a-run) still applies to reading the contracts. A successful list exits with 0 even when it is empty. Leave out `--fail-on-survivors` when listing.

## Read the output

```text
  ▲ 1 change survived

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    ■ caught          32    91 %
    ■ survived         1     3 %
    ■ not compiled     2     6 %

  Survived
    src/codec.rt:60:44 in codec::encode_with: `*` became `/`

  A survivor shows a behavior the contract does not pin down, or a change that alters no behavior.
  It is no proof of a bug.
```

Each change has one of four outcomes:

- **Caught**: the proof refuses the changed version. That is the good case.
- **Survived**: the proof accepts the changed version.
- **Not compiled**: the compiler rejects the changed version, so it says nothing about the contract.
- **Undecided**: the build or the proof ended without an answer, such as at the time limit of one try or at a bug of the compiler. The output names the cause.

A change the run did not reach counts as untried. A line at the end says what left it out, and which option lets more in.

The survivors and the undecided changes stand with their places. `--verbose` also names each change that was caught, with the message that refused it, and each that did not compile.

### What a survivor means

A survivor is one of two things:

- **A behavior the contract does not pin down.** Both versions of the function keep the contract, so a caller who reads it cannot tell which one they get. Decide whether they should. If so, add a clause that only the right version keeps, and prove it.
- **An equivalent change.** The changed function does the same as before in everything a contract can speak of. The capacity given to `Vec::with_capacity` is such a case: it changes how much memory is reserved at first, and no result. Leave the contract as it is.

`bell mutate` cannot tell the two apart. In neither case is the survivor a proof of a bug: your code is the unchanged version, and that one is proved.

### What a caught change means

A caught change usually means that the contract pins down what the change broke. It can also have another cause: a hand-written proof in `proofs/` follows the code step by step, as the invariant of a loop does, and may no longer fit the changed code although the contract would still hold. So a caught change does not show that the contract pins the behavior, and a run without a survivor is no proof that a contract is complete.

In VS Code, [show the surviving and undecided changes in Problems](/docs/vscode#surviving-changes-in-problems).

## What it changes

| Kind         | Change                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `comparison` | `<` and `<=`, `>` and `>=`, `==` and `!=`, each into the other.                                                                                        |
| `arithmetic` | `+` and `-`, `*` and `/`, `<<` and `>>`, `&` and `\|`, each into the other, `%` into `/`, and `^` into `\|`; also in assignments such as `+=`.         |
| `constant`   | A whole number becomes one more, also in a pattern.                                                                                                    |
| `condition`  | The condition of an `if`, a `while`, or a guard becomes its opposite.                                                                                  |
| `statement`  | A statement is left out: one that ends with `;`, an `if` without `else`, a `for`, or a `while`. A `let`, a jump such as `return`, and an item stay.    |
| `result`     | The whole body becomes a plain value of the result type, such as `0`, `1`, `true`, `false`, `None`, `Ok(())`, an empty string, or an empty collection. |

It changes the body of a function alone, never its contract, its proofs with the invariants of its loops, or the logic inside a body, such as a `prove!` block.

## Functions it leaves out

`bell mutate` takes the functions of the project itself, with those of its [programs](/docs/manifest#programs) and [internal crates](/docs/manifest#internal-crates), never those of a package it depends on. The output lists those of them it does not change, by the reason:

- **No contract.** Nothing says what the function should do, so every change would survive. Marks alone, `total` or `never_panics`, are no contract here: they promise an end and say nothing about the answer. A function with only a `requires` counts as one with a contract, and its survivors say what it lacks.
- **No body in the source**, such as a method a trait only requires, a function a macro wrote, or one of another language.
- **A body `bell` cannot read.** This is a gap of `bell`, not a fault of the code.
- **Nothing to change**: the body holds none of the [kinds above](#what-it-changes).

## Choose the functions

Without an argument, `bell mutate` takes every function. An argument narrows it down:

```sh
bell mutate codec::encode_with src/hex.rt
```

- An argument that ends in `.rt` or `.rs` is a file, relative to the folder you are in. It takes every function in it.
- Any other argument is a function, by its whole path or by the end of it: `encode_with`, `codec::encode_with`. It takes every function whose path ends so.

An argument that matches nothing ends the run with [function-not-found](/docs/errors#mutation-errors) before the first proof, and the fix names the closest one.

## Choose the kinds of changes

Use `--kind` to spend a proof run on one [kind of change](#what-it-changes), for example the comparisons in a parser. Repeat it to take several kinds together.

```sh
bell mutate src/parser.rt --kind comparison --list
bell mutate src/parser.rt --kind comparison --kind condition --fail-on-survivors
```

A change counts once even if you repeat its kind. The order of the options leaves the order of changes alone. The filter applies before [splitting the run across jobs](#split-a-run-across-jobs) and before `--max-mutants`. Use the same kinds in every job. A function with changes only of another kind has no selected changes and no entry in the list of [functions left out](#functions-it-leaves-out).

## Bound a run

On a machine with four CPUs, 35 changes in 6 functions took 2 minutes, 298 changes in 35 functions 11 minutes, and 402 changes in 71 functions 23 minutes. A run over a large project can take hours, so two options bound it:

- `--timeout <seconds>` ends the whole run after this time, by default 1800 seconds. The proof of the unchanged project counts into it, and a download of the toolchain does not. What is settled by then stands in the result.
- `--max-mutants <count>` tries at most this many changes. It has no default.

Both reach every function where they can: `bell mutate` takes one change of each function first, then a second one of each, and so on.

One try has a limit of its own: five times what the proof of the unchanged project took, and at least 60 seconds. A change whose proof takes longer is undecided.

Ctrl-C ends the run too, and shows what was settled by then.

## Split a run across jobs

Use `--shard 1/3` in the first of three jobs, `--shard 2/3` in the second and `--shard 3/3` in the third. Preview any one of them with `--list`:

```sh
bell mutate --list --shard 1/3
bell mutate --shard 1/3 --fail-on-survivors
```

Give each job its own checkout of the same revision, with the same version of `bell`, pinned compiler, lockfile and selection of functions. Run all the jobs even if one fails. Each job proves the unchanged project before trying its first change, so a small run can take less time in one job.

`bell` divides the changes in source order. The first job above gets changes 1, 4, 7 and so on, even within a long function. Every change goes to one job. Each job then takes its changes in turn by function. The [limits](#bound-a-run), the counts and the exit status apply to that job alone. Leave out `--max-mutants` to cover the full selection across jobs, and allow enough time for each to finish.

A shard can be empty, for example when there are two changes across three jobs. An empty shard runs no proof and exits with 0. Only one job at a time can use the same [work folder](#where-it-keeps-its-files).

## How it proves several changes at once

A caller of a function sees its contract and never its body. So a change in one function touches the proof of no other one, and one proof can judge a change in each of many functions. `bell mutate` puts such changes into one batch, compiles it, proves it, and reads off the open goals which function refuses its change. When the compiler rejects a batch, or the proof names none of its functions, it halves the batch and tries again.

Changes that could disturb each other never share a batch, such as two whose findings could be mistaken for each other, two that could each end the recursion of functions that call each other, and any beside one in a `const fn`, whose value other code may need. Each function has one change in a batch at most, so a project with one long function takes more proofs than one with many short ones.

A change survives only when a whole proof accepts it, together with each other change that was still in its batch.

## Look closer at a survivor

Run [bell strength](/docs/contract-strength) on the public function of a survivor. For example, `bell strength encode` asks whether a caller can rely on a single outcome for given inputs. If the answer is `loose`, it shows two outcomes the contract allows.

A change can survive even with a `fixed` answer. It could give the same result, or the contract could still allow a panic or a run without an end.

## Exit status

| Status | Outcome                                                                                                                                   |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `0`    | The run ended, whatever it found. With `--fail-on-survivors`: no change survived, and none is undecided or was left untried for the time. |
| `1`    | The command ends with an error.                                                                                                           |
| `2`    | With `--fail-on-survivors`: a change survived.                                                                                            |
| `3`    | With `--fail-on-survivors`: none survived, but one is undecided, or the time ended before each was tried.                                 |
| `130`  | Ctrl-C ended the run, which shows what was settled.                                                                                       |

Changes that `--max-mutants` left out change no status, since you chose the bound.

Ctrl-C while the compiler still reads the contracts, before there is any change to show, can end the run with an error and `1`.

## Use in CI

```yaml
- name: Test the contracts
  run: bell mutate --fail-on-survivors --timeout 900 src/codec.rt
```

The job fails when a change survives. An equivalent change survives on every run, and no option leaves out a single change. So name the functions or files whose changes are all caught today, and the job says when a contract there grows weaker. Without `--fail-on-survivors`, the step reports and never fails for what it finds.

On GitHub Actions, each surviving or undecided change gets an annotation at the start of the proposed edit in the original file. A timeout gets one annotation for the step. The annotations are warnings by default and errors with `--fail-on-survivors`. A survivor can still be an [equivalent change](#what-a-survivor-means). The command writes the annotations to stderr with its text output. It writes none with `--json` or `--list`.

Use [bell check](/docs/checking) for a verdict on the project. Keep that step beside it.

## Save a SARIF report

```sh
bell mutate --fail-on-survivors --sarif reports/mutations.sarif
```

This saves a SARIF 2.1.0 report alongside the usual output. Each `survived-mutation` or `undecided-mutation` points to the start of the change in the original file and gives its kind in `properties.kind`. A `mutation-timeout` applies to the whole run and has no location. Findings are warnings by default and errors with `--fail-on-survivors`. A survivor can still be an equivalent change.

An empty list of findings can mean that the run ended early. Read the run's `properties` for the [exit status](#exit-status) in `exitStatus`, the number of `changes` in this shard and how many were left `untried`. If any were left, `stoppedBy` gives the reason. A deliberate limit (`max-mutants`) and an interruption (`interrupt`) add no findings of their own.

The path starts at the folder where you ran `bell`. Missing folders are created once the result is ready. Choose a fresh file for each run or add `--overwrite` to replace an earlier report. An error before there is a result leaves that file alone. A preview with `--list` takes no `--sarif`.

## The JSON result

With `--json --list`, the result holds just the selected changes with their places and no outcomes. With `--json` alone, the result holds every change with its place and its outcome, the functions left out with their reasons, and what stopped the run. [JSON output](/docs/json-output#what-a-mutation-run-finds) lists the fields. `ok` is `true` also when changes survive; it is `false` only for an error of the command.

## Where it keeps its files

`bell mutate` works outside the project, in a [folder it keeps](/docs/building#where-it-keeps-its-files) at `<RATTLEBELL_HOME>/store/.work/<sha256>/mutate/`. It copies the sources there at its start, so an edit you make during a run counts for the next one. The folder also holds what the compiler and the prover left, which makes the next run faster. Only one `bell mutate` at a time works on a project; a second one ends with [project-busy](/docs/errors#work-folder-errors).
