# Proving

This page explains how `bell prove` shows the open goals of your project while you write its contracts and proofs, how to read what it prints, and when a round takes longer.

`bell prove` runs the trial of Rattle: it tries every goal of your own package and prints each one that stays open. It gives no verdict. The verdict comes from [bell check](/docs/checking) alone, which runs the whole verified build. So work with `bell prove`, and run `bell check` before you publish.

## bell prove

```sh
bell prove [--only <prefix>] [--default-tactic]
```

Run it in a project after `bell install`. It needs what `bell check` needs: a [Rattle tree](/docs/checking#the-rattle-tree), from `RATTLE_HOME` or the proof kit of the pinned toolchain, and [Bazel](/docs/checking#bazel), or Docker on macOS and on Linux on a processor other than x86-64. So install the proof kit once:

```sh
bell toolchain install --proof-kit
```

`bell prove` tries the goals of the project alone. It builds the packages the project depends on, with their proofs, when it [prepares](#what-a-round-costs) the trial.

## A first run

Take a package `spikes` without a folder `proofs/`, whose function `max` promises the larger of two numbers in its contract and returns the smaller one. `bell prove --default-tactic` writes `proofs/Lib.antt` with a tactic that tries every goal, and then runs the trial:

```text
error: `max` has goals that its tactic doesn't prove
 --> src/lib.rt:2:1
  |
2 | pub fn max(x: u8, y: u8) -> u8
  | ^
      this-call : ThisCall
      args : { x : ℕ; y : ℕ; }
      [...]
    goal returns, line 5 : ⟦result ≡ specs.larger x y⟧ where x = args.x, y = args.y, result = if-x-y.value
      -- The hypotheses hold, and the goal fails, where it asks for [...]
      -- at [...] `known.if-x-y.value` = `0`, `known.args.y` = `1`, [...] `known.args.x` = `0`
    if a goal is false, fix the code, its contract or an invariant
    otherwise answer each goal in proofs/, like this:
      from RattleGenerated.Prelude use ThisTarget
      mod proofs ⦃this_target : ThisTarget⦄ where
      from Rattle.spikes.crate.needs use max-returns-goal
      pub max-returns {𝓁} : max-returns-goal {𝓁}
      [...]
      max-returns known = grind_qf

1 open goal.
Only `bell check` gives the verdict.
```

Mend the code, run `bell prove` again, and it ends with:

```text
No goal open.
Only `bell check` gives the verdict.
```

## Read the output

`bell prove` prints the text of Rattle for each error, with paths relative to the project, then the counts. Rattle prints at most 100 errors; the last count then says how many more there are. What Bazel prints stays out, unless the preparation fails.

### A goal

`goal returns, line 5 : <statement>` below an error about the function `max` is something the contract, a loop, or an operation of `max` needs and nothing proves yet. The error holds what helps you to answer it:

- above the goal, what is known at that point, such as the arguments and their ranges;
- below it, where the tactic found one, a counterexample: values for which the goal fails. Then the code, its contract, or an invariant is wrong, and no proof helps;
- at the end, the template of an answer, to put in `proofs/`. Its name is that of the function and that of the goal, such as `max-returns`.

### A hole

A hole is a place you left open in `proofs/` or in another `.antt` file, with `?` or with `{! !}` around a term. Rattle answers with the type it needs there, at its line and column, and with what is in scope:

```text
error: this hole needs `known.if-x-y.value ≡ larger known.args.x known.args.y`
 --> proofs/Lib.antt:8:21
  |
8 | max-returns known = ?
  |                     ^
    this_target : ThisTarget
    known : max-known-2 {𝓁}
```

So a hole is a question to Rattle: put one where you do not know how to go on, and run `bell prove`.

### A mistake

Every other error is a mistake: a misspelled name, a syntax error, a type error in `src/`, or a proof that does not fit its goal. Rattle names it with its place:

```text
error: `lbt` is not in scope
 --> specs/Lib.antt:7:20
  |
7 | larger x y = cond (lbt x y) y x
  |                    ^^^
```

Mend a mistake first: it may keep Rattle from reaching the goals behind it.

## --only

```sh
bell prove --only max
```

`--only` tries only the functions whose name starts with the prefix. "No goal open." then speaks of these functions alone. A prefix that no function has is a mistake.

## --default-tactic

A default tactic tries every goal that `proofs/` does not answer, so you write only the proofs it does not find. `--default-tactic` sets one: when the project has no `proofs/Lib.antt`, it writes this file, then proves:

```text
from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where

pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
```

A `proofs/Lib.antt` that exists stays as it is, and a line on stderr says so; add the last line to it yourself. The file is part of your sources, so commit it. Without the flag, `bell prove` names it when Rattle advises that line and the file is missing.

`bell` reads no link. When `proofs/Lib.antt` or the folder `proofs/` is a link, a line on stderr says so, no proof behind it counts, and `--default-tactic` writes nothing. Put the files themselves in its place.

## Exit status

| Status | Outcome                                                                               |
| ------ | ------------------------------------------------------------------------------------- |
| `0`    | No goal is open.                                                                      |
| `1`    | Rattle names a mistake, or the command ends with an error, such as `bazel-not-found`. |
| `2`    | Goals or holes are open, and Rattle names no mistake.                                 |

A run that finds a mistake and open goals prints both, and ends with `1`.

## The JSON result

With `--json`, `bell prove` prints the result as data:

```json
{
  "ok": true,
  "result": {
    "goals": [
      {
        "kind": "goal",
        "function": "max",
        "name": "max-returns",
        "statement": "⟦result ≡ specs.larger x y⟧ where x = args.x, y = args.y, result = if-x-y.value",
        "path": "src/lib.rt",
        "line": 5
      },
      {
        "kind": "hole",
        "statement": "known.args.a / 2 + 1 < 256",
        "path": "proofs/Lib.antt",
        "line": 11,
        "column": 37
      }
    ],
    "mistakes": [
      { "message": "`lbt` is not in scope", "place": { "path": "specs/Lib.antt", "line": 7, "column": 20 } }
    ],
    "unprintedErrorCount": 0,
    "reports": ["error: `max` has goals that its tactic doesn't prove\n --> src/lib.rt:2:1\n[...]"]
  }
}
```

- `goals` holds the open goals and the holes, told apart by `kind`. The `name` of a goal is the one an answer in `proofs/` bears; the `statement` of a hole is the type it needs.
- `mistakes` holds the message of each mistake. Its `place` is `null` where Rattle names none in the project, such as for a prefix of `--only` that no function has.
- `unprintedErrorCount` is how many errors Rattle counted and did not print.
- `reports` holds the text of Rattle for each error, in its order: what is known, the counterexample, and the template of an answer.

`ok` is `true` also when the result holds a mistake, with the exit status `1`; it is `false` only for an error of the command. See [JSON output](/docs/json-output).

## What a round costs

A round has two steps:

1. **Prepare**: Bazel builds what the trial needs, the library of Rattle and the dependencies among it, and writes a script that starts the trial.
2. **Try**: the script runs, without Bazel, and reads your sources as they stand.

`bell prove` keeps a preparation and prepares again only when something Bazel reads has changed: a new, renamed, or removed source file, a changed dependency, another toolchain or proof kit, or a new version of `bell` that writes its workspace in another way. An edit of a file needs no preparation. In two cases every round prepares, since nothing names the exact content Bazel would read: with `RATTLE_HOME`, and with a path dependency.

On an x86-64 Linux machine with 4 CPUs and 15 GB of memory, the first round of a package of three functions took about 20 s, a round after an edit of one function about 2 s, and a round that prepared again 3 to 4 s, or about 20 s once Bazel had ended its server.

When a kept preparation gives no answer, such as after you removed the output of Bazel, `bell prove` says so and prepares anew once. When the trial of a fresh preparation gives none either, it prints what the trial printed and ends with an error, mostly `build-failed`. When the script itself cannot start, such as in a project on a file system mounted `noexec`, the error names the script and what the system or Docker answered.

When the preparation itself fails, such as for a dependency whose proofs fail, `bell prove` prints the lines of Bazel and ends the same way. A first run of Bazel spares downloads, and a second one without that follows when the first fails. When both fail, it prints the lines of both in their order. So on a machine without a network, read the lines of the first run: the second may name only the downloads it lacks.

Ctrl-C stops the preparation or the trial, and nothing runs after it.

## Where it keeps its files

`bell prove` keeps its workspace and its script in `.rattlebell/prove/` of the project. What the script was prepared from, and the SHA-256 of the script, it records under `RATTLEBELL_HOME` in `prove-preparations/`, so a project you cloned brings no preparation along: `bell prove` starts a script only when your own record names its bytes, and prepares anew otherwise. `bell check` has a folder of its own, `.rattlebell/check/`, so you can edit and prove while a check runs, and the check still judges the sources it started with. You can remove `.rattlebell/prove/` at any time; the next round prepares anew.

The output of Bazel lies where Bazel keeps it: in its own cache on x86-64 Linux, and in Docker in [the volume](/docs/checking#the-volume) that `bell check` uses too. It takes about 1.3 GB for each project.
